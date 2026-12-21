import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setup } from './helpers.mjs';
import { client, exam } from './transfer-fixture.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/code-practice.json', import.meta.url)));
const { version } = fixture;
const route = (mode, q = 'compare') => `versions/${version}/code/${q}/${mode}`;
const output = stdout => ({ status: 'ran', exitCode: 0, stdout, stderr: '' });
const binary = { status: 'compiled', program: 'synthetic-wasm-only' };

test('M09b: sample and verdict are separate; hidden cases do not enter study or results', async t => {
  const calls = [];
  const app = await setup(undefined, undefined, {
    available: () => true,
    async compile(code) {
      calls.push(['compile', code]);
      return code === 'broken' ? { status: 'compile-error', diagnostics: 'synthetic compiler error' } : binary;
    },
    async run(wasm, input) {
      calls.push(['run', input]);
      assert.equal(wasm, binary.program);
      return output(Math.max(...input.trim().split(' ').map(Number)) + '\r\n');
    }
  });
  t.after(app.cleanup);
  const A = client(app.origin);
  await A.api('courses', fixture, 201);
  const initial = await A.study(version);
  const { samples, hidden } = fixture.lessons[0].exercise.cases;
  assert.equal(initial.codeAvailable, true);
  assert.deepEqual(initial.lessons[0].exercise.samples, samples);
  assert.equal(Object.hasOwn(initial.lessons[0].exercise, 'cases'), false);
  const saved = await A.save(version, 'drafts/compare', 'broken');
  const published = initial.published;
  assert.deepEqual(await A.api(route('sample'), { published, revision: saved.revision, sample: 0 }),
    { kind: 'compile-error', diagnostics: 'synthetic compiler error' });
  const { revision } = await A.save(version, 'drafts/compare', 'int main(void) {}');
  const request = { published, revision };
  assert.deepEqual(await A.api(route('sample'), { ...request, sample: 1 }),
    { kind: 'sample', stdout: '7\r\n', stderr: '', exitCode: 0 });
  assert.deepEqual(await A.api(route('judge'), request), { kind: 'judge', passed: true });
  assert.deepEqual(calls, [
    ['compile', 'broken'], ['compile', 'int main(void) {}'], ['run', samples[1].input],
    ['compile', 'int main(void) {}'], ...[...samples, ...hidden].map(item => ['run', item.input])
  ]);
  const final = await A.study(version);
  assert.equal(final.drafts.compare.revision, revision);
  assert.deepEqual([final.stages, final.attempts], [[], []]);
  const pack = await A.pack(version);
  assert.deepEqual(pack.course.lessons[0].exercise.cases, { samples, hidden });
});

test('M09b: invalid cases, stale drafts, locked questions and unsupported/local routes are refused', async t => {
  const runner = { available: () => false, compile: () => assert.fail('unexpected compiler start') };
  const app = await setup(undefined, undefined, runner);
  t.after(app.cleanup);
  const A = client(app.origin);
  for (const mutate of [
    exercise => { exercise.language = 'python'; },
    exercise => { exercise.cases.samples = []; },
    exercise => { exercise.cases.hidden[0].extra = true; },
    exercise => { exercise.cases.hidden[0].input = 'x'.repeat(2049); },
    exercise => { exercise.cases.hidden[0].output = '\0'; }
  ]) {
    const invalid = structuredClone(fixture);
    mutate(invalid.lessons[0].exercise);
    await A.api('courses', invalid, 400);
  }
  await A.api('courses', fixture, 201);
  const initial = await A.study(version);
  assert.equal(initial.codeAvailable, false);
  const { published } = initial;
  const { revision } = await A.save(version, 'drafts/compare', 'int main(void) {}');
  const body = { published, revision };
  await A.api(route('sample'), { ...body, sample: -1 }, 400);
  await A.api(route('judge'), { ...body, input: 'not allowed' }, 400);
  await A.api(route('judge'), { ...body, published: 1 }, 410);
  await A.api(route('judge'), { ...body, revision: 2 }, 409);
  await A.api(route('judge', 'draft'), body, 400);
  await A.api(`demo/${route('judge')}`, body, 404);
  const crossSite = await fetch(`${app.origin}/api/${route('judge')}`, {
    method: 'POST', headers: { Origin: 'http://example.invalid', 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  assert.equal(crossSite.status, 403);

  const locked = structuredClone(exam);
  locked.lessons.push(fixture.lessons[0]);
  await A.api('courses', locked, 201);
  const lockedStudy = await A.study(locked.version);
  assert.equal(lockedStudy.lessons.at(-1).locked, true);
  await A.api(`versions/${locked.version}/code/compare/judge`, { published: lockedStudy.published, revision: 1 }, 403);
});

test('M09b: bounded concurrency, stale result, unavailable backend and hidden failure output', async t => {
  let release;
  let began;
  const started = new Promise(resolve => { began = resolve; });
  let blocked = new Promise(resolve => { release = resolve; });
  let compileResult = binary;
  const runner = {
    available: () => true,
    async compile() {
      began();
      await blocked;
      return compileResult;
    },
    async run(_, input) {
      if (input.startsWith('-')) return { ...output('PRIVATE-MARKER'), stderr: 'PRIVATE-MARKER' };
      return output(Math.max(...input.trim().split(' ').map(Number)) + '\n');
    }
  };
  const app = await setup(undefined, undefined, runner);
  t.after(app.cleanup);
  const A = client(app.origin);
  await A.api('courses', fixture, 201);
  const { published } = await A.study(version);
  const { revision } = await A.save(version, 'drafts/compare', 'int main(void) {}');
  const pending = A.api(route('judge'), { published, revision }, 409);
  try {
    await started;
    await A.api(route('judge'), { published, revision }, 429);
    await A.api('code/playground', { language: 'c', code: 'int main(void) {}', input: '' }, 429);
    await A.save(version, 'drafts/compare', 'int main(void) { return 0; }');
  } finally {
    release();
  }
  await pending;
  blocked = undefined;
  const body = { published, revision: revision + 1 };
  assert.deepEqual(await A.api(route('judge'), body), { kind: 'judge', passed: false });
  compileResult = { status: 'timeout' };
  assert.deepEqual(await A.api(route('judge'), body), { kind: 'compile-limit', reason: 'timeout' });
  compileResult = { status: 'backend-fault' };
  await A.api(route('judge'), body, 503);
});

test('C programs without cases and the playground use the same bounded runner and do not record attempts', async t => {
  const calls = [];
  const app = await setup(undefined, undefined, {
    available: () => true,
    async compile(source) {
      calls.push(source);
      return source === 'broken' ? { status: 'compile-error', diagnostics: 'expected declaration' } : binary;
    },
    async run(_, input) { return { ...output(input), stderr: 'diagnostic\n', exitCode: 2 }; }
  });
  t.after(app.cleanup);
  const A = client(app.origin);
  const course = { ...fixture, lessons: [fixture.lessons[1]] };
  await A.api('courses', course, 201);
  const first = await A.study(version);
  assert.equal(first.codeAvailable, true);
  assert(!first.lessons[0].exercise.samples);
  assert.deepEqual(await A.api('code/status'), { available: true, languages: ['c'] });
  const code = 'int main(void) { return 2; }';
  const { revision } = await A.save(version, 'drafts/draft', code);
  const saved = { published: first.published, revision };
  const result = { kind: 'run', stdout: 'hello\n', stderr: 'diagnostic\n', exitCode: 2 };
  await A.api(route('judge', 'draft'), saved, 400);
  await A.api(route('run', 'draft'), { ...saved, input: '', code }, 400);
  await A.api(route('run', 'draft'), { ...saved, revision: revision + 1, input: '' }, 409);
  assert.deepEqual(await A.api(route('run', 'draft'), { ...saved, input: 'hello\n' }), result);

  const free = { language: 'c', code, input: 'hello\n' };
  await A.api('code/playground', { ...free, language: 'cpp' }, 503);
  for (const patch of [{ language: 'unknown' }, { code: ' ' }, { input: '\0' },
    { input: 'x'.repeat(16385) }, { code: 'x'.repeat(20001) }, { flags: [] }]) {
    await A.api('code/playground', { ...free, ...patch }, 400);
  }
  const external = await fetch(`${app.origin}/api/code/playground`, {
    method: 'POST', headers: { Origin: 'http://example.invalid', 'Content-Type': 'application/json' },
    body: JSON.stringify(free)
  });
  assert.equal(external.status, 403);
  assert.deepEqual(await A.api('code/playground', { ...free, code: 'broken' }),
    { kind: 'compile-error', diagnostics: 'expected declaration' });
  assert.deepEqual(await A.api('code/playground', free), result);
  assert.deepEqual(calls, [code, 'broken', code]);
  assert.deepEqual((await A.study(version)).attempts, []);
});
