import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { setup } from './helpers.mjs';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/courses.json', import.meta.url)));
const simple = {
  course: 'reading', version: 'reading-1', title: '阅读',
  lessons: [{ id: 'first', title: '第一节', text: '测试正文' }]
};

async function client(t) {
  const app = await setup();
  t.after(app.cleanup);
  const url = app.origin + '/api/';
  const headers = { Origin: app.origin, 'Content-Type': 'application/json', Connection: 'close' };
  const raw = (body, route = 'courses/import', extra) =>
    fetch(url + route, { method: 'POST', headers: { ...headers, ...extra }, body });
  return {
    ...app, raw,
    post: (data, route) => raw(JSON.stringify(data), route),
    get: async (route = 'courses') => (await fetch(url + route, { headers })).json(),
    remove: (course, scope, rows, source = app.origin) => fetch(url + 'courses/' + course, {
      method: 'DELETE', headers: { ...headers, Origin: source },
      body: JSON.stringify({ scope, versions: rows.map(({ id, published, changes }) => ({ id, published, changes })) })
    }),
    put: (key, value, revision = 0, published) => fetch(url + 'versions/' + key, {
      method: 'PUT', headers, body: JSON.stringify({ revision, value, published })
    })
  };
}

test('手动建纯阅读课：只可标记全读版本完成，不产生题目或跨课记录', async t => {
  const { post, get, put, restart } = await client(t);
  assert.equal((await post(simple, 'courses')).status, 201);
  assert.equal((await post(fixtures)).status, 201);
  const [first] = await get();
  assert.equal(first.symbol, '阅');
  assert.equal(first.category, '未分类');
  assert.equal(first.source, 'manual');
  const progress = { lesson: 'first', read: [], point: 'text', offset: 0, completed: true };
  assert.equal((await put('reading-1/progress', progress)).status, 400);
  progress.read = ['first'];
  for (const point of ['example', 'exercise']) {
    assert.equal((await put('reading-1/progress', { ...progress, point })).status, 400);
  }
  assert.equal((await put('reading-1/drafts/undefined', 0)).status, 404);
  assert.equal((await put('reading-1/progress', progress)).status, 200);
  await restart();
  const study = await get('versions/reading-1/study');
  assert.deepEqual(study.drafts, {});
  assert.deepEqual(study.progress.value, progress);
  assert.deepEqual((await get()).slice(1).map(c => c.progress), [null, null]);
  assert.equal((await get('demo/courses')).length, 2);
});

test('无效文件、批次、字段、路径和来源均拒绝，保留旧内容', async t => {
  const { raw, post, get } = await client(t);
  assert.equal((await post(simple)).status, 201);
  const before = await get();
  assert.equal((await raw('{')).status, 400);
  assert.equal((await raw(Buffer.from([34, 255, 34]))).status, 400);
  assert.equal((await raw(' '.repeat(1024 * 1024 + 1))).status, 413);
  assert.equal((await raw('{}', 'courses', { Origin: 'null' })).status, 403);
  assert.equal((await raw('{}', 'courses/import', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post(fixtures, 'demo/courses/import')).status, 404);
  assert.equal((await post(fixtures[0], 'demo/courses')).status, 405);
  assert.equal((await post(fixtures, 'courses')).status, 400);
  const item = fixtures[1];
  const [a, b] = item.lessons;
  const exercise = a.exercise;
  for (const bad of [
    null, [], Array(21).fill(item), [item, item], { ...item, title: ' ' },
    { ...item, course: '../' }, { ...item, progress: {} }, { ...item, version: 'library' },
    { ...item, category: null }, { ...item, symbol: 'abc' }, { ...item, lessons: [] },
    ...[null, { ...b, id: a.id }, { ...b, text: 'x'.repeat(30001) }, { ...b, note: 1 },
      { ...b, exercise }, { ...b, exercise: null }, { ...b, exercise: { ...b.exercise, id: 'a/b' } },
      ...[['a'], ['a', ' a '], ['a', ''], [0, 1]].map(options => ({ ...b, exercise: { ...b.exercise, options } }))
    ].map(lesson => [fixtures[0], { ...item, lessons: [a, lesson] }])
  ]) {
    assert.equal((await post(bad)).status, 400);
  }
  assert.equal((await post([item, simple])).status, 409);
  assert.deepEqual(await get(), before);
  assert.deepEqual((await get('versions/reading-1/study')).lessons, simple.lessons);
});

test('并发发布、版本冲突与重启：同课新旧版本各有自己的正文、进度和草稿', async t => {
  const { post, put, get, restart } = await client(t);
  const [c] = fixtures;
  const writes = await Promise.all([post(fixtures), post(fixtures)]);
  assert.deepEqual(writes.map(r => r.status).sort(), [201, 409]);
  const progress = { lesson: 'conditions', read: ['variables'], point: 'exercise', offset: 82 };
  await put('c-1/progress', progress);
  await put('c-1/drafts/branch', 2);
  const old = await get('versions/c-1/study');
  assert.equal(old.drafts.branch.value, 2);
  assert.deepEqual(old.progress.value, progress);
  const next = JSON.parse(readFileSync(new URL('./fixtures/c-2.json', import.meta.url)));
  assert.equal((await post({ ...next, version: c.version })).status, 409);
  assert.equal((await post(next)).status, 201);
  const fresh = await get('versions/c-2/study');
  assert.deepEqual(fresh.lessons, next.lessons);
  assert.equal(fresh.progress.value, null);
  assert.equal(fresh.drafts.branch.value, null);
  assert.equal((await put('c-2/drafts/branch', 0)).status, 200);
  assert.equal((await post([simple, { ...next, lessons: [] }])).status, 400);
  await restart();
  assert.deepEqual(await get('versions/c-1/study'), old);
  assert.equal((await get('versions/c-2/study')).drafts.branch.value, 0);
  assert.deepEqual((await get()).map(c => c.id), ['c-1', 'ja-1', 'c-2']);
});

test('打开没有发布表的 M01 体验库时，保留原文、进度修订号与草稿', async t => {
  const { get, restart, testDir } = await client(t);
  await get('demo/courses');
  const progress = { lesson: 'conditions', read: ['variables'], point: 'exercise', offset: 120 };
  const url = 'demo/versions/c-1/study';
  const before = await get(url);
  {
    using db = new DatabaseSync(join(testDir, 'demo', 'library.sqlite'));
    db.exec('DROP TABLE publication');
    const write = db.prepare(`INSERT INTO state VALUES ('c-1', ?, ?, ?, 1)`);
    write.run('progress', 3, JSON.stringify(progress));
    write.run('drafts/branch', 2, '1');
  }
  await restart();
  const restored = await get(url);
  assert.deepEqual(restored.lessons, before.lessons);
  assert.deepEqual(restored.progress, { revision: 3, value: progress });
  assert.deepEqual(restored.drafts.branch, { revision: 2, value: 1 });
  assert.equal((await get('demo/courses')).length, 2);
});

test('第二门落盘失败时整批回滚，仍可继续导入', async t => {
  const { post, get, testDir } = await client(t);
  await post(simple);
  using db = new DatabaseSync(join(testDir, 'empty', 'library.sqlite'));
  db.exec(`CREATE TRIGGER fail BEFORE INSERT ON publication WHEN NEW.version='ja-1'
    BEGIN SELECT RAISE(ABORT, 'test'); END`);
  assert.equal((await post(fixtures)).status, 500);
  assert.deepEqual((await get()).map(c => c.id), ['reading-1']);
  assert.equal(db.prepare('SELECT count(*) AS n FROM publication').get().n, 1);
  db.exec('DROP TRIGGER fail');
  assert.equal((await post(fixtures)).status, 201);
});

test('删除指定版本后可重导，拒绝旧页写入；整课删除和重启不影响别的课或体验库', async t => {
  const { post, put, get, remove, restart, origin } = await client(t);
  await post([...fixtures, { ...fixtures[0], version: 'c-2' }]);
  await put('c-1/drafts/branch', 2);
  await put('c-2/drafts/branch', 1);
  await put('ja-1/drafts/morning', 0);
  await put('c-2/progress', { lesson: 'conditions', point: 'exercise', offset: 0, read: ['variables'] });
  const [first, ja, second] = await get();
  const old = await get('versions/c-1/study');
  const language = await get('versions/ja-1/study');
  const demo = await get('demo/courses');
  assert.equal((await remove('c', 'version', [second])).status, 200);
  assert.equal((await fetch(origin + '/api/versions/c-2/study')).status, 404);
  assert.equal((await put('c-2/drafts/branch', 0)).status, 404);
  assert.deepEqual(await get('versions/c-1/study'), old);
  assert.equal((await post({ ...fixtures[0], version: 'c-2' })).status, 201);
  assert.equal((await remove('c', 'version', [second])).status, 409);
  assert.equal((await put('c-2/drafts/branch', 2, 0, second.published)).status, 410);
  const fresh = await get('versions/c-2/study');
  assert.equal(fresh.progress.value, null);
  assert.equal(fresh.drafts.branch.value, null);
  assert.equal((await remove('c', 'course', [first, (await get())[2]])).status, 200);
  await restart();
  assert.deepEqual(await get(), [ja]);
  assert.deepEqual(await get('versions/ja-1/study'), language);
  assert.deepEqual(await get('demo/courses'), demo);
  assert.equal((await remove('ja', 'course', [ja])).status, 200);
  assert.deepEqual(await get(), []);
});

test('拒绝越界、跨源、体验库、过期确认；删除中途失败整批回滚', async t => {
  const { post, put, get, remove, origin, testDir } = await client(t);
  await post(fixtures);
  const [first, ja] = await get();
  assert.equal((await remove('c', 'version', [first], 'null')).status, 403);
  assert.equal((await fetch(origin + '/api/demo/courses/c', { method: 'DELETE', headers: { Origin: origin } })).status, 404);
  assert.equal((await remove('c', 'version', [ja])).status, 409);
  assert.equal((await remove('c', 'course', [])).status, 400);
  assert.equal((await remove('c', 'all', [first])).status, 400);
  await post({ ...fixtures[0], version: 'c-2' });
  assert.equal((await remove('c', 'course', [first])).status, 409);
  await put('c-1/drafts/branch', 0);
  assert.equal((await remove('c', 'version', [first])).status, 409);
  await put('c-1/drafts/branch', 1, 1);
  const before = await get();
  const rows = before.filter(item => item.course === 'c');
  assert.equal((await remove('c', 'version', rows)).status, 400);
  using db = new DatabaseSync(join(testDir, 'empty', 'library.sqlite'));
  db.exec(`CREATE TRIGGER fail BEFORE DELETE ON course_version WHEN OLD.id='c-2'
    BEGIN SELECT RAISE(ABORT, 'test'); END`);
  assert.equal((await remove('c', 'course', rows)).status, 500);
  assert.deepEqual(await get(), before);
  assert.equal((await get('versions/c-1/study')).drafts.branch.value, 1);
});
