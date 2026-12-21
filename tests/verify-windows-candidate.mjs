import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server.mjs';
import { profile, pythonFile } from '../runner/c-wasm-bundle.mjs';
import { openCWasmCandidate } from '../runner/c-wasm-runner.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { platform, arch, node } = profile.target;
assert.deepEqual([process.platform, process.arch, process.versions.node], [platform, arch, node]);
const base = realpathSync(tmpdir());
const testDir = mkdtempSync(join(base, 'l-up-candidate-app-'));
let app;

try {
  app = createApp({ testing: true, testDir, codeRunner: openCWasmCandidate(root) });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const origin = `http://127.0.0.1:${app.address().port}`;
  async function request(path, { method = 'GET', body, status = 200, timeout = 5000 } = {}) {
    const res = await fetch(`${origin}${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(timeout)
    });
    const content = await res.text();
    assert.equal(res.status, status, path);
    return content;
  }

  assert.match(await request('/'), /<html data-preview /);
  for (const path of ['/app.js', '/lucide.js', '/pdfjs/pdf.mjs', '/pdfjs/pdf.worker.mjs']) {
    assert.ok((await request(path)).length > 100, path);
  }
  assert.deepEqual(JSON.parse(await request('/api/courses')), []);
  const fixture = JSON.parse(readFileSync(join(root, 'tests', 'fixtures', 'code-practice.json'), 'utf8'));
  await request('/api/courses/import', { method: 'POST', body: fixture, status: 201 });
  const version = `/api/versions/${fixture.version}`;
  const first = JSON.parse(await request(`${version}/study`));
  const { exercise } = first.lessons[0];
  assert.equal(first.codeAvailable, true);
  assert.deepEqual(exercise.samples, fixture.lessons[0].exercise.cases.samples);
  assert.equal(Object.hasOwn(exercise, 'cases'), false);
  const save = async (revision, value) => JSON.parse(await request(`${version}/drafts/compare`, {
    method: 'PUT', body: { published: first.published, revision, value }
  })).revision;
  const run = async (command, revision, sample) => JSON.parse(await request(`${version}/code/compare/${command}`, {
    method: 'POST', timeout: 35000, body: { published: first.published, revision, ...(sample !== undefined && { sample }) }
  }));
  const broken = await save(0, 'int main(void) { return missing; }');
  const failure = await run('sample', broken, 0);
  assert.equal(failure.kind, 'compile-error');
  assert.match(failure.diagnostics, /undeclared identifier 'missing'/);
  assert.doesNotMatch(failure.diagnostics, /\x1b|Fetching and compiling|Untarring|clang -cc1|process exited with code/);
  const positives = await save(broken, '#include <stdio.h>\nint main(void){int a,b;scanf("%d%d",&a,&b);printf("%d\\n", a<0?0:a>b?a:b);return 0;}');
  assert.deepEqual(await run('sample', positives, 1), {
    kind: 'sample', stdout: '7\n', stderr: '', exitCode: 0
  });
  assert.deepEqual(await run('judge', positives), { kind: 'judge', passed: false });
  const source = '#include <stdio.h>\nint main(void){int a,b;if(scanf("%d%d",&a,&b)!=2)return 1;printf("%d\\n",a>b?a:b);return 0;}';
  const revision = await save(positives, source);
  assert.deepEqual(await run('judge', revision), { kind: 'judge', passed: true });
  const study = JSON.parse(await request(`${version}/study`));
  assert.deepEqual(study.drafts.compare, { revision, value: source });
  assert.deepEqual(study.attempts, []);
  const draft = JSON.parse(await request(`${version}/drafts/draft`, {
    method: 'PUT', body: { published: first.published, revision: 0, value: source }
  }));
  assert.deepEqual(JSON.parse(await request(`${version}/code/draft/run`, {
    method: 'POST', timeout: 35000, body: { published: first.published, revision: draft.revision, input: '2 12\n' }
  })), { kind: 'run', stdout: '12\n', stderr: '', exitCode: 0 });
  const playground = async code => JSON.parse(await request('/api/code/playground', {
    method: 'POST', timeout: 35000, body: { language: 'c', code, input: '' }
  }));
  const withHeader = '#include <stdio.h>\nint main(void){puts("hello");return 0;}';
  const missingHeader = await playground(withHeader.split('\n')[1]);
  assert.equal(missingHeader.kind, 'compile-error');
  assert.match(missingHeader.diagnostics, /main\.c:1:\d+: error: call to undeclared function 'puts'/);
  assert.match(missingHeader.diagnostics, /\^/);
  assert.doesNotMatch(missingHeader.diagnostics, /\x1b|Fetching and compiling|Untarring|clang -cc1|process exited with code/);
  assert.deepEqual(await playground('int main(void){return 0;}'),
    { kind: 'run', stdout: '', stderr: '', exitCode: 0 });
  assert.deepEqual(await playground(withHeader),
    { kind: 'run', stdout: 'hello\n', stderr: '', exitCode: 0 });
  const manual = {
    course: 'manual-c', version: 'manual-c-1', title: 'Manual C',
    lessons: [{ id: 'one', title: 'Exercise', text: 'Compile and run.',
      exercise: { id: 'program', type: 'code', language: 'c', prompt: '1' } }]
  };
  await request('/api/courses', { method: 'POST', body: manual, status: 201 });
  const manualPath = `/api/versions/${manual.version}`;
  const manualStudy = JSON.parse(await request(`${manualPath}/study`));
  assert.deepEqual(manualStudy.lessons[0].exercise, manual.lessons[0].exercise);
  const manualDraft = JSON.parse(await request(`${manualPath}/drafts/program`, {
    method: 'PUT', body: { published: manualStudy.published, revision: 0, value: withHeader }
  }));
  assert.deepEqual(JSON.parse(await request(`${manualPath}/code/program/run`, {
    method: 'POST', timeout: 35000, body: { published: manualStudy.published, revision: manualDraft.revision, input: '' }
  })), { kind: 'run', stdout: 'hello\n', stderr: '', exitCode: 0 });

  const free = (language, code, input = '', status = 200) => request('/api/code/playground', {
    method: 'POST', timeout: 35000, body: { language, code, input }, status
  }).then(JSON.parse);
  const cpp = `#include <iostream>
#include <vector>
#include <string>
#include <algorithm>
int main() {
    std::vector<int> values(2);
    std::string label;
    std::cin >> label >> values[0] >> values[1];
    std::sort(values.begin(), values.end());
    std::cout << label << ' ' << values.back() << '\\n';
}`;
  const executed = stdout => ({ kind: 'run', stdout, stderr: '', exitCode: 0 });
  assert.deepEqual(await free('cpp', cpp, 'max 7 3\n'), executed('max 7\n'));
  const cppError = await free('cpp', 'int main() { return absent; }');
  assert.equal(cppError.kind, 'compile-error');
  assert.match(cppError.diagnostics, /main\.cpp:1:\d+: error:.*absent/);
  assert.doesNotMatch(cppError.diagnostics, /\x1b|clang -cc1/);
  assert.deepEqual(await free('python', 'print(sum(int(x) for x in input().split()))', '7 3\n'), executed('10\n'));
  const pythonError = await free('python', 'raise ValueError("sample")');
  assert.equal(pythonError.exitCode, 1);
  assert.match(pythonError.stderr, /ValueError: sample/);
  assert.deepEqual(await free('python', 'while True:\n    pass'), { kind: 'run', reason: 'timeout' });
  assert.deepEqual(await free('python', 'print("x" * 20000)'), { kind: 'run', reason: 'output-limit' });
  assert.deepEqual(await free('python', `try:\n    open(${JSON.stringify(join(root, 'server.mjs'))})\nexcept OSError:\n    print("denied")`),
    executed('denied\n'));
  const pythonAsset = join(root, 'runner', pythonFile);
  renameSync(pythonAsset, pythonAsset + '.probe');
  try {
    assert.deepEqual(JSON.parse(await request('/api/code/status')).languages, ['c', 'cpp']);
    await free('python', 'print(1)', '', 503);
  } finally {
    renameSync(pythonAsset + '.probe', pythonAsset);
  }
  assert.deepEqual(JSON.parse(await request('/api/code/status')).languages, ['c', 'cpp', 'python']);
  console.log('PASS: unpacked app runs C samples and judge, C++17 and MicroPython offline with bounded output and clean diagnostics');
} finally {
  if (app?.listening) await new Promise((resolve, reject) => app.close(error => error ? reject(error) : resolve()));
  assert.match(relative(base, realpathSync(testDir)), /^l-up-candidate-app-[^\\/]+$/);
  rmSync(testDir, { recursive: true });
}

for (const file of ['windows-job-launcher-probe.mjs', 'offline-candidate-probe.mjs']) {
  const result = spawnSync(process.execPath, [join(root, 'tests', file), '--packaged'], {
    cwd: root, timeout: 90000, windowsHide: true, stdio: 'inherit'
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, file);
}
