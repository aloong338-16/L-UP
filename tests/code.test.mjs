import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setup } from './helpers.mjs';
import { client } from './transfer-fixture.mjs';

const [course, reading] = JSON.parse(readFileSync(new URL('./fixtures/code.json', import.meta.url)));
const { version } = course;
const draft = 'drafts/compare';
const partial = '\nint larger(int a, int b) {\n\t// 比较 < > & "</textarea>"\n    if (a > b) {\n        ';

async function library(t) {
  const app = await setup();
  t.after(app.cleanup);
  return { ...client(app.origin), restart: app.restart };
}

test('M09a：同题号不同课程、版本和同课多题各自保存；重启恢复原文，草稿不交卷或推进路线', async t => {
  const { api, save, study, restart } = await library(t);
  const next = { ...course, version: 'c-practice-2' };
  await api('courses/import', [course, reading, next], 201);
  const { published } = await study(version);
  const { id } = await api('routes', { title: '合成路线', steps: [{ version, published, requirement: 'reading' }] }, 201);
  const saved = await save(version, draft, partial);
  await save(version, 'drafts/count', '\t \n');
  await save(version, 'progress', { lesson: 'larger', point: 'exercise', read: [], offset: 24 });
  await save(reading.version, draft, 0);
  await save(next.version, draft, 'int other');
  const conflict = await api(`versions/${version}/${draft}`, { revision: 0, published, value: 'int stale' }, 409, 'PUT');
  assert.deepEqual(conflict.current, saved);
  await api(`versions/${version}/attempts/compare`, { revision: 1, published, choice: partial }, 400);
  await restart();
  const data = await study(version);
  assert.deepEqual(data, await api(`routes/${id}/versions/${version}/study`));
  assert.deepEqual(data.drafts.compare, { revision: 1, value: partial });
  assert.equal(data.drafts.count.value, '\t \n');
  assert.deepEqual(data.progress.value, { lesson: 'larger', point: 'exercise', read: [], offset: 24 });
  assert.deepEqual([data.stages, data.attempts], [[], []]);
  assert.equal((await api('routes')).routes[0].next, 0);
  assert.equal((await study(next.version)).drafts.compare.value, 'int other');
  assert.equal((await study(reading.version)).drafts.compare.value, 0);
  const row = (await api('courses')).find(c => c.id === version);
  assert.deepEqual([row.drafts, row.submissions, row.passed], [2, 0, 0]);
  assert.deepEqual(await save(version, draft, ''), { revision: 2, value: null });
  await restart();
  assert.equal((await study(version)).drafts.compare.value, null);
  assert.equal((await api('courses')).find(c => c.id === version).drafts, 1);
});

test('M09a：编程题仅接受题干与语言，代码和选项不可互换；限制文本长度且失败不覆盖', async t => {
  const { api, save, study } = await library(t);
  const [first] = course.lessons;
  for (const patch of [
    { type: 'other' }, { language: undefined }, { language: 'javascript' }, { language: ['c'] },
    { language: 'constructor' }, { language: '../python' }, { prompt: ' ' }, { answer: 0 },
    { options: ['A', 'B'] }, { explanation: 'x' }, { tests: [] }, { code: 'x' }, { graded: true }
  ]) {
    const lesson = { ...first, exercise: { ...first.exercise, ...patch } };
    await api('courses/import', [reading, { ...course, lessons: [lesson] }], 400);
  }
  assert.deepEqual(await api('courses'), []);
  await api('courses', course, 201);
  await api('courses', reading, 201);
  const { published } = await study(version);
  const full = '汉'.repeat(19999) + '\u{20000}';
  await save(version, draft, full);
  const put = (value, status) => api(`versions/${version}/${draft}`, { revision: 1, published, value }, status, 'PUT');
  for (const value of [0, null, {}, false, ['x'], 'a\0b', '\ud800', full + 'x']) await put(value, 400);
  await put('a'.repeat(128 * 1024), 413);
  await api(`versions/${reading.version}/${draft}`, { revision: 0, value: '0' }, 400, 'PUT');
  assert.deepEqual((await study(version)).drafts.compare, { revision: 1, value: full });
});

test('M09a：混合课未解锁时不能读写代码，解锁后编程题不计入考核', async t => {
  const app = await library(t);
  const { api, study, save } = app;
  const [quiz] = reading.lessons;
  await api('courses', { ...course, lessons: [
    quiz, { ...course.lessons[1], newStage: true },
    { ...quiz, id: 'last', exercise: { ...quiz.exercise, id: 'last' } }
  ] }, 201);
  const locked = await study(version);
  assert.equal(locked.lessons[1].locked, true);
  assert(!Object.hasOwn(locked.drafts, 'count'));
  await api(`versions/${version}/drafts/count`, { revision: 0, value: partial }, 403, 'PUT');
  const unlocked = await app.answer(version, 'compare', 0);
  assert.deepEqual(unlocked.stages[1].questions, ['last']);
  await save(version, 'drafts/count', partial);
  assert.equal((await study(version)).stages[1].passed, null);
  const passed = await app.answer(version, 'last', 0);
  assert(passed.stages[1].passed);
  assert.equal(passed.drafts.count.value, partial);
  assert.equal(passed.attempts.length, 2);
});

test('M09a：仅课程包不含代码草稿；记录包跨库恢复、冲突逐题选择、清空后旧包不复活', async t => {
  const A = await library(t);
  const B = await library(t);
  await A.api('courses/import', course, 201);
  await A.save(version, draft, partial);
  const only = await A.pack(version);
  assert(!JSON.stringify(only).includes('</textarea>'));
  await B.install(only, await B.preview(only));
  assert.equal((await B.study(version)).drafts.compare.value, null);
  const carry = await A.pack(version, true);
  const plan = await B.preview(carry);
  assert.equal(plan.incoming.drafts[0].code, partial);
  await B.install(carry, plan);
  await B.restart();
  assert.equal((await B.study(version)).drafts.compare.value, partial);
  await A.save(version, draft, 'int a');
  await B.save(version, draft, 'int b');
  const back = await B.pack(version, true);
  const merge = await A.preview(back);
  assert.deepEqual(merge.conflicts.map(c => [c.key, c.local, c.incoming]), [[draft, 'int a', 'int b']]);
  await A.install(back, merge, { [draft]: 'incoming' });
  assert.equal((await A.study(version)).drafts.compare.value, 'int b');
  await A.save(version, draft, '');
  const cleared = await A.pack(version, true);
  await B.install(cleared, await B.preview(cleared));
  assert.equal((await B.study(version)).drafts.compare.value, null);
  assert.equal((await B.preview(back)).action, 'keep');
});

test('M09b：语言由题目指定；C、C++、Python 草稿随记录包迁移，无提交或运行入口', async t => {
  const A = await library(t);
  const B = await library(t);
  const [first] = course.lessons;
  const languages = { c: partial, cpp: 'int main() {\n    ', python: 'def larger(a, b):\n    ' };
  const ids = Object.keys(languages);
  const lessons = ids.map(language => ({
    ...first, id: `lesson-${language}`,
    exercise: { ...first.exercise, id: language, language }
  }));
  await A.api('courses/import', { ...course, lessons }, 201);
  const { published } = await A.study(version);
  for (const [language, choice] of Object.entries(languages)) {
    const { revision } = await A.save(version, `drafts/${language}`, choice);
    await A.api(`versions/${version}/attempts/${language}`, { revision, choice, published }, 400);
    await A.api(`versions/${version}/run/${language}`, { revision, published }, 404);
  }
  const pack = await A.pack(version, true);
  await B.install(pack, await B.preview(pack));
  await B.restart();
  const result = await B.study(version);
  assert.deepEqual(result.lessons.map(lesson => lesson.exercise.language), ids);
  assert.deepEqual(ids.map(id => result.drafts[id].value), Object.values(languages));
  assert.deepEqual([result.attempts, result.stages], [[], []]);
});
