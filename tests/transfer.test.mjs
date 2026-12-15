import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setup, simulate } from './helpers.mjs';
import { client, exam, generate, practice, reading, seedAssessment, seedPractice } from './transfer-fixture.mjs';

async function pair(t) {
  const calls = [];
  const mock = (...args) => {
    calls.push(args[0]);
    return simulate(...args);
  };
  const alpha = await setup(mock);
  t.after(alpha.cleanup);
  const beta = await setup(mock);
  t.after(beta.cleanup);
  return { A: client(alpha.origin), B: client(beta.origin), alpha, beta, calls };
}

async function receive(target, pack, expected) {
  const plan = await target.preview(pack);
  assert.equal(plan.action, expected);
  return target.install(pack, plan);
}

test('M05b：AI 课程两种包跨库；白名单、从头学习、断开模拟服务仍可续学，回传须确认', async t => {
  const { A, B, alpha, beta, calls } = await pair(t);
  const version = await generate(alpha.origin);
  const { lessons: [lesson] } = await A.study(version);
  await A.answer(version, 'quiz', 0);
  await A.answer(version, 'quiz', 1);
  await A.save(version, 'progress', { lesson: lesson.id, point: 'exercise', offset: 80, read: [lesson.id], completed: true });
  await A.save(version, 'drafts/quiz', 2);
  await A.api('courses', { ...reading, title: 'SYNTH-OTHER-COURSE', lessons: [reading.lessons[0]] }, 201);
  const unrelated = await A.study(reading.version);
  await A.save(reading.version, 'progress', { lesson: 'intro', point: 'text', offset: 0, read: ['intro'], completed: true });
  const generated = (await A.api('courses')).find(c => c.id === version);
  await A.api('courses', { ...reading, course: generated.course, version: 'synthetic-other-version',
    title: 'SYNTH-OTHER-VERSION' }, 201);
  const route = await A.api('routes', { title: 'SYNTH-PRIVATE-ROUTE',
    steps: [{ version: reading.version, published: unrelated.published, requirement: 'reading' },
      { version, published: generated.published, requirement: 'assessment' }] }, 201);
  await A.api('generations', { topic: 'SYNTH-PRIVATE-TOPIC', depth: '入门' });
  const only = await A.pack(version);
  const carry = await A.pack(version, true);
  assert.deepEqual(Object.keys(only).sort(), ['course', 'fingerprint', 'format', 'generated', 'integrity', 'rule', 'schema']);
  assert.deepEqual(Object.keys(carry.records).sort(), ['attempts', 'clocks', 'drafts', 'passes', 'progress']);
  assert.equal(only.course.lessons[0].exercise.answer, 1);
  assert(only.course.lessons[0].exercise.explanation);
  const serialized = JSON.stringify(carry);
  for (const privateValue of ['SYNTH-', 'demo-generation-token', 'general.example.invalid', 'published', 'revision', 'usage_event']) {
    assert(!serialized.includes(`"${privateValue}`) && !serialized.includes(privateValue));
  }
  assert.deepEqual(await B.api('courses'), []);
  const preview = await B.preview(only);
  assert.equal(preview.incoming, null);
  assert.deepEqual(await B.api('courses'), []);
  await B.install(only, preview);
  const clean = await B.study(version);
  assert.deepEqual([clean.progress.value, clean.drafts.quiz.value, clean.attempts], [null, null, []]);
  assert(!Object.hasOwn(clean.lessons[0].exercise, 'answer'));
  assert(!Object.hasOwn(clean.lessons[0].exercise, 'explanation'));
  const other = await A.study(reading.version);
  const routes = (await A.api('routes')).routes;
  assert.equal(routes[0].id, route.id);
  const old = await A.study(version);
  await receive(B, carry, 'restore');
  const restored = await B.study(version);
  assert.deepEqual(restored.attempts, old.attempts);
  assert.deepEqual(restored.stages, old.stages);
  assert.deepEqual(restored.progress.value, { ...old.progress.value, viewport: null });
  assert.equal(restored.drafts.quiz.value, 2);
  await receive(B, only, 'keep');
  await receive(B, carry, 'keep');
  assert.deepEqual(await B.study(version), restored);
  await beta.restart();
  assert.deepEqual(await B.study(version), restored);
  const { attempts } = await B.api(`versions/${version}/attempts/quiz`, {
    published: restored.published, revision: restored.drafts.quiz.revision, choice: 2
  });
  assert.deepEqual(attempts.map(a => a.correct), [false, true, false]);
  const back = await B.pack(version, true);
  const conflict = await A.preview(back);
  assert.equal(conflict.action, 'merge');
  assert.deepEqual(conflict.differences, ['drafts', 'attempts']);
  assert.deepEqual(conflict.conflicts, []);
  assert.equal(conflict.sharedAttempts, 2);
  assert.deepEqual([conflict.local.submissions, conflict.incoming.submissions], [2, 3]);
  assert.deepEqual(await A.study(version), old);
  const forbidden = await A.api(`versions/${version}/drafts/quiz`, {
    published: old.published, revision: old.drafts.quiz.revision, value: 0
  }, 200, 'PUT');
  await A.install(back, conflict, {}, 409);
  const branch = await A.preview(back);
  assert.deepEqual(branch.conflicts.map(item => item.key), ['drafts/quiz']);
  await A.install(back, branch, { 'drafts/quiz': 'incoming' });
  await A.api(`versions/${version}/drafts/quiz`, { published: old.published, revision: forbidden.revision, value: 0 }, 410, 'PUT');
  await A.api(`versions/${version}/attempts/quiz`, { published: old.published, revision: forbidden.revision, choice: 0 }, 410);
  assert.deepEqual((await A.study(version)).attempts, attempts);
  assert.deepEqual(await A.study(reading.version), other);
  assert.deepEqual((await A.api('routes')).routes, routes);
  assert.equal((await A.api('generations')).length, 2);
  assert.deepEqual(await B.api('generations'), []);
  assert.equal((await A.api('ai')).used, 2);
  assert.equal((await B.api('ai')).used, 0);
  assert.equal(calls.length, 2);
});

test('M05b：分级导入有完整锁定内容；保留手动、普通导入及无考核草稿，不互认新版', async t => {
  const { A, B, calls } = await pair(t);
  await seedAssessment(A);
  const draftCourse = { ...reading, version: 'reading-manual', lessons: [{
    ...reading.lessons[0], exercise: { id: 'meeting', prompt: '哪一句是问候？', options: ['合成甲', '合成乙'] }
  }] };
  await A.api('courses', draftCourse, 201);
  await A.save(draftCourse.version, 'drafts/meeting', 1);
  const only = await A.pack(exam.version);
  assert.equal(only.course.lessons.length, 3);
  assert.equal(only.course.lessons[2].exercise.answer, 2);
  const records = await A.pack(exam.version, true);
  await B.api('courses/import', records, 400);
  await B.api('demo/course-packs/preview', records, 404);
  await receive(B, only, 'install');
  assert.equal((await B.study(exam.version)).lessons[2].locked, true);
  await receive(B, records, 'restore');
  const restored = await B.study(exam.version);
  assert.equal(restored.progress.value.lesson, 'loops');
  assert.equal(restored.progress.value.completed, true);
  assert.deepEqual(restored.stages.map(s => [s.locked, !!s.passed]), [[false, true], [false, false]]);
  assert.deepEqual(restored.attempts.map(a => a.correct), [false, true, true]);
  assert.equal(restored.drafts.repeat.value, 1);
  await B.answer(exam.version, 'repeat', 2);
  assert((await B.study(exam.version)).stages[1].passed);
  for (const version of [reading.version, draftCourse.version]) await receive(B, await A.pack(version, true), 'install');
  const manual = await B.study(draftCourse.version);
  assert.equal(manual.drafts.meeting.value, 1);
  assert.deepEqual(manual.stages, []);
  await B.api('courses/import', { ...exam, version: 'exam-next' }, 201);
  assert.equal((await B.study('exam-next')).progress.value, null);
  assert.equal((await B.study('exam-next')).lessons[2].locked, true);
  assert.deepEqual(calls, []);
});

function resign(pack) {
  function ordered(value) {
    return Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
  }
  delete pack.integrity;
  pack.integrity = createHash('sha256').update(JSON.stringify(ordered(pack))).digest('hex');
  return pack;
}

test('M05b：拒绝坏文件、未授权字段、不可信成绩、同 ID 异内容和跨源请求；目标不变', async t => {
  const { A, B, beta } = await pair(t);
  await seedAssessment(A);
  const pack = await A.pack(exam.version, true);
  await B.api('courses', { ...exam, title: '目标端不同正文' }, 201);
  const before = await B.study(exam.version);
  await B.preview(pack, 409);
  for (const mutate of [
    p => { p.schema++; }, p => { p.rule += '-future'; }, p => { p.course.lessons[2].exercise.answer = 0; },
    p => { p.records.attempts[0].correct = true; }, p => { p.records.attempts[0].choice = 8; },
    p => { p.records.attempts[0].submitted = -5; }, p => { p.records.attempts[0].question = 'repeat'; p.records.attempts[0].stage = 2; },
    p => { p.records.attempts[1].event = p.records.attempts[0].event; },
    p => { p.records.attempts[1].sequence = p.records.attempts.length + 1; },
    p => { delete p.records.clocks.position; }, p => { p.records.clocks.position = { 'host-name': 2 }; },
    p => { p.records.passes[0].passed++; }, p => { p.records.attempts = []; },
    p => { p.records.progress.read.pop(); }, p => { p.records.progress.point = 'missing'; },
    p => { p.records.drafts.push({ question: 'private-other', choice: 1 }); },
    p => { p.records.drafts[0].choice = 80; }, p => { p.records.drafts.push(p.records.drafts[0]); },
    p => { p.records.progress.secret = 'SYNTH-KEY'; }, p => { p.routes = []; }
  ]) {
    const corrupt = structuredClone(pack);
    mutate(corrupt);
    await B.preview(resign(corrupt), 400);
  }
  const changed = structuredClone(pack);
  changed.records.progress.offset++;
  await B.preview(changed, 400);
  const raw = (body, origin = beta.origin) => fetch(`${beta.origin}/api/course-packs/preview`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body
  });
  assert.equal((await raw('{')).status, 400);
  assert.equal((await raw(Uint8Array.of(0xff))).status, 400);
  assert.equal((await raw(' '.repeat(32 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await raw(JSON.stringify(pack), 'https://outside.example.invalid')).status, 403);
  const plan = await A.preview(pack);
  await B.install(pack, plan, {}, 409);
  assert.deepEqual(await B.study(exam.version), before);
});

test('M05b：写入失败回滚新课和合并；预览后更换包、重启、并发修改均须重新确认', async t => {
  const { A, B, beta } = await pair(t);
  await seedAssessment(A);
  const pack = await A.pack(exam.version, true);
  const only = await A.pack(exam.version);
  const emptyPlan = await B.preview(pack);
  await B.install(only, emptyPlan, {}, 409);
  await beta.restart();
  await B.install(pack, emptyPlan, {}, 409);
  const trigger = async (action, work) => {
    using db = new DatabaseSync(join(beta.testDir, 'empty', 'library.sqlite'));
    db.exec(`CREATE TRIGGER blocked BEFORE INSERT ON ${action === 'install' ? 'attempt' : 'pass_record'}
      BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;`);
    try { await work(); } finally { db.exec('DROP TRIGGER blocked'); }
  };
  await trigger('install', async () => B.install(pack, await B.preview(pack), {}, 500));
  assert.deepEqual(await B.api('courses'), []);
  await receive(B, only, 'install');
  const before = await B.answer(exam.version, 'count', 0);
  const merge = await B.preview(pack);
  assert.equal(merge.action, 'merge');
  await trigger('merge', async () => B.install(pack, merge, {}, 500));
  assert.deepEqual(await B.study(exam.version), before);
  await B.save(exam.version, 'progress', { lesson: 'variables', point: 'text', offset: 12, read: [] });
  await B.install(pack, merge, {}, 409);
  const retry = await B.preview(pack);
  const choices = Object.fromEntries(retry.conflicts.map(({ key }) => [key, 'incoming']));
  const results = await Promise.all(Array.from({ length: 2 }, () => fetch(`${beta.origin}/api/course-packs/import`, {
    method: 'POST', headers: { Origin: beta.origin, 'Content-Type': 'application/json', Connection: 'close' },
    body: JSON.stringify({ pack, token: retry.token, choices })
  })));
  assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
  await receive(B, pack, 'keep');
  const joined = (await B.pack(exam.version, true)).records;
  assert.equal(joined.attempts.length, 4);
  assert.deepEqual(joined.progress, pack.records.progress);
});

test('M05b：前三节共同，双方都学第四节，再各学一节；三处冲突分别选本机、包内、本机', async t => {
  const { A, B, calls } = await pair(t);
  const { version } = practice;
  await seedPractice(A);
  const base = await A.pack(version, true);
  await receive(B, base, 'install');
  await A.answer(version, 'q4', 1);
  await B.answer(version, 'q4', 1);
  await A.save(version, 'drafts/q2', 1);
  await B.save(version, 'drafts/q2', 2);
  await A.save(version, 'drafts/q3', 2);
  await B.save(version, 'drafts/q3', 1);
  await A.save(version, 'progress', { lesson: 'l5', point: 'text', offset: 0, read: ['l1', 'l2', 'l3', 'l4', 'l5'] });
  await B.save(version, 'progress', { lesson: 'l6', point: 'text', offset: 0, read: ['l1', 'l2', 'l3', 'l4', 'l6'] });
  const incoming = await B.pack(version, true);
  const preview = await A.preview(incoming);
  assert.equal(preview.action, 'merge');
  assert.deepEqual(new Set(preview.conflicts.map(c => c.key)), new Set(['position', 'drafts/q2', 'drafts/q3']));
  assert.deepEqual([preview.sharedAttempts, preview.newAttempts], [1, 1]);
  const before = await A.study(version);
  await A.install(incoming, preview, {}, 400);
  await A.install(incoming, preview, { position: 'local', arbitrary: 'incoming' }, 400);
  assert.deepEqual(await A.study(version), before);
  await A.install(incoming, preview, { position: 'local', 'drafts/q2': 'incoming', 'drafts/q3': 'local' });
  const joined = await A.study(version);
  assert.deepEqual(joined.progress.value.read, practice.lessons.map(l => l.id));
  assert.equal(joined.progress.value.lesson, 'l5');
  assert(!joined.progress.value.completed);
  assert.deepEqual([joined.drafts.q2.value, joined.drafts.q3.value], [2, 2]);
  assert.deepEqual(joined.attempts.map(item => item.question), ['q1', 'q4', 'q4']);
  await receive(A, incoming, 'keep');
  await receive(A, base, 'keep');
  const joinedPack = await A.pack(version, true);
  await receive(B, joinedPack, 'merge');
  assert.deepEqual(await B.pack(version, true), joinedPack);
  assert.deepEqual(calls, []);
});

test('M05b：提交清除草稿、取消已读不会被旧包复活；不同设备答对的题可共同解锁', async t => {
  const { A, B } = await pair(t);
  const { version } = exam;
  await A.api('courses/import', exam, 201);
  const position = { lesson: 'variables', point: 'text', offset: 0 };
  await A.save(version, 'progress', { ...position, read: ['variables'] });
  await A.save(version, 'drafts/count', 1);
  const base = await A.pack(version, true);
  await receive(B, base, 'install');
  await A.save(version, 'progress', { ...position, read: [] });
  await A.answer(version, 'count', 1);
  await B.answer(version, 'branch', 0);
  assert((await A.study(version)).lessons[2].locked);
  assert((await B.study(version)).lessons[2].locked);
  await receive(B, await A.pack(version, true), 'merge');
  const joined = await B.study(version);
  assert.equal(joined.lessons[2].locked, undefined);
  assert.equal(joined.attempts.length, 2);
  assert.equal(joined.drafts.count.value, null);
  assert.deepEqual(joined.progress.value.read, []);
  await receive(B, base, 'keep');
  assert.deepEqual(await B.study(version), joined);
});

test('M05b：同一节分别撤销和重新标已读，只询问这一节，确认以后旧包不反复提示', async t => {
  const { A, B } = await pair(t);
  const { version } = reading;
  await A.api('courses/import', reading, 201);
  const position = { lesson: 'intro', point: 'text', offset: 0 };
  await A.save(version, 'progress', { ...position, read: ['intro'], completed: true });
  await receive(B, await A.pack(version, true), 'install');
  await A.save(version, 'progress', { ...position, read: [] });
  await A.save(version, 'progress', { ...position, read: ['intro'] });
  await B.save(version, 'progress', { ...position, read: [] });
  const old = await B.pack(version, true);
  const preview = await A.preview(old);
  assert.deepEqual(preview.conflicts.map(c => c.key), ['read/intro']);
  await A.install(old, preview, { 'read/intro': 'incoming' });
  assert.deepEqual((await A.study(version)).progress.value.read, []);
  await receive(A, old, 'keep');
});

test('M05b：v1 文件与升级前 SQLite 中的共有旧提交能去重，新包可继续往返', async t => {
  const { A, B, alpha } = await pair(t);
  await seedAssessment(A);
  const { version } = exam;
  const old = await A.pack(version, true);
  old.schema = 1;
  delete old.records.clocks;
  for (const attempt of old.records.attempts) {
    delete attempt.event;
    delete attempt.sequence;
  }
  resign(old);
  {
    using db = new DatabaseSync(join(alpha.testDir, 'empty', 'library.sqlite'));
    db.exec(`ALTER TABLE attempt DROP COLUMN event; ALTER TABLE attempt DROP COLUMN sequence;
      DROP TABLE record_clock; DROP TABLE record_replica;`);
  }
  await alpha.restart();
  await receive(B, old, 'install');
  assert.deepEqual((await A.pack(version, true)).records, (await B.pack(version, true)).records);
  await B.answer(version, 'repeat', 2);
  const legacyBranch = await B.pack(version, true);
  legacyBranch.schema = 1;
  delete legacyBranch.records.clocks;
  for (const item of legacyBranch.records.attempts) {
    delete item.event;
    delete item.sequence;
  }
  const uncertain = await A.preview(resign(legacyBranch));
  assert(uncertain.legacy);
  assert.deepEqual(uncertain.conflicts.map(c => c.key), ['drafts/repeat']);
  assert.equal(uncertain.sharedAttempts, 3);
  await receive(A, await B.pack(version, true), 'merge');
  assert.equal((await A.study(version)).attempts.length, 4);
  await receive(A, old, 'keep');
});
