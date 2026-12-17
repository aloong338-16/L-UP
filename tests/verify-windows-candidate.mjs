import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server.mjs';
import { profile } from '../runner/c-wasm-bundle.mjs';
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
  console.log('PASS: unpacked app saves a draft and distinguishes C compile error, sample output and judge verdicts');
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
