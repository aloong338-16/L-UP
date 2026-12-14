import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setup } from './helpers.mjs';

const courses = JSON.parse(readFileSync(new URL('./fixtures/routes.json', import.meta.url)));
const [exam] = JSON.parse(readFileSync(new URL('./fixtures/assessment.json', import.meta.url)));

async function client(t) {
  const app = await setup();
  t.after(app.cleanup);
  async function call(path, method = 'GET', data, status = 200, origin = app.origin) {
    const response = await fetch(`${app.origin}/api/${path}`, {
      method, headers: { Origin: origin, 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify(data)
    });
    const result = await response.json();
    assert.equal(response.status, status, `${path}: ${result.message}`);
    return result;
  }
  await call('courses/import', 'POST', [...courses, exam], 201);
  const versions = new Map((await call('courses')).map(c => [c.id, c]));
  const step = version => ({
    version, published: versions.get(version).published,
    requirement: versions.get(version).stages ? 'assessment' : 'reading'
  });
  const create = async (...ids) => {
    const steps = ids.map(step);
    const { id } = await call('routes', 'POST', { title: '自选', steps }, 201);
    return { path: `routes/${id}`, body: { title: '自选', steps, active: true, revision: 1 } };
  };
  const study = v => call(`versions/${v}/study`);
  async function pass(v, q = 'q') {
    const { lessons, published, drafts } = await study(v);
    const question = lessons.find(l => l.exercise?.id === q);
    assert(question);
    const choice = [...courses, exam].find(c => c.version === v).lessons.find(l => l.id === question.id).exercise.answer;
    const { revision } = await call(`versions/${v}/drafts/${q}`, 'PUT', { revision: drafts[q].revision, value: choice });
    await call(`versions/${v}/attempts/${q}`, 'POST', { published, revision, choice });
  }
  return { ...app, call, step, create, study, pass, routes: async () => (await call('routes')).routes };
}

test('升级 M03a 库保留原通过记录与草稿，不创建默认路线', async t => {
  const { pass, study, call, testDir, restart, routes, create } = await client(t);
  await pass('c-route');
  await call('versions/mcu-1/drafts/q', 'PUT', { revision: 0, value: 0 });
  const before = await study('c-route');
  {
    using db = new DatabaseSync(join(testDir, 'empty', 'library.sqlite'));
    db.exec('DROP TABLE route_step; DROP TABLE route');
  }
  await restart();
  assert.deepEqual(await routes(), []);
  await create('c-route', 'mcu-1');
  assert.equal((await routes())[0].next, 1);
  assert.deepEqual(await study('c-route'), before);
  assert.deepEqual((await study('mcu-1')).drafts.q, { revision: 1, value: 0 });
});

test('已有同版通过直接继续 MCU；越级独立通过等待前序，重启后跳过，异版不认', async t => {
  const { call, create, routes, pass, restart } = await client(t);
  assert.deepEqual(await routes(), []);
  await pass('c-route');
  const { path } = await create('c-route', 'mcu-1', 'linux-1', 'driver-1');
  await create('c-alt', 'mcu-1');
  assert.deepEqual((await routes()).map(r => r.next), [1, 0]);
  const access = (v, status) => call(`${path}/versions/${v}/study`, 'GET', undefined, status);
  await access('c-route', 200);
  await access('c-alt', 403);
  await access('linux-1', 403);
  await pass('linux-1');
  await restart();
  const [route] = await routes();
  assert.equal(route.next, 1);
  assert.deepEqual(route.steps.map(s => s.met), [true, false, true, false]);
  await access('linux-1', 403);
  await pass('mcu-1');
  assert.equal((await routes())[0].next, 3);
  await access('driver-1', 200);
  await pass('driver-1');
  assert.equal((await routes())[0].next, -1);
  assert.equal((await routes())[1].next, 0);
});

test('全读、草稿与部分阶段均不能替代考核；无考核课只看主动完成，不生成成绩', async t => {
  const { call, create, routes, pass, study, testDir } = await client(t);
  await create('c-assess', 'ja-reading');
  const next = async () => (await routes())[0].next;
  await pass('c-assess', 'count');
  await pass('c-assess', 'branch');
  await call('versions/c-assess/progress', 'PUT', { revision: 0, value: {
    lesson: 'loops', point: 'text', offset: 0, read: exam.lessons.map(l => l.id), completed: true
  } });
  await call('versions/c-assess/drafts/repeat', 'PUT', { revision: 0, value: 2 });
  assert.equal(await next(), 0);
  assert.equal((await call('courses')).find(c => c.id === 'c-assess').pendingStage, 2);
  await pass('c-assess', 'repeat');
  assert.equal(await next(), 1);
  const value = { lesson: 'first', point: 'text', offset: 0, read: ['first'] };
  await call('versions/ja-reading/progress', 'PUT', { revision: 0, value });
  assert.equal(await next(), 1);
  await call('versions/ja-reading/progress', 'PUT', { revision: 1, value: { ...value, completed: true } });
  assert.equal(await next(), -1);
  assert.deepEqual((await study('ja-reading')).stages, []);
  using db = new DatabaseSync(join(testDir, 'empty', 'library.sqlite'));
  db.exec("UPDATE pass_record SET rule='other' WHERE stage=1");
  assert.equal(await next(), 0);
});

test('调整、退出、重新加入、删除只改路线；并发修订冲突与步骤写入失败回滚', async t => {
  const { call, create, routes, pass, study, restart, testDir } = await client(t);
  await pass('c-route');
  await call('versions/mcu-1/drafts/q', 'PUT', { revision: 0, value: 1 });
  const snapshot = () => Promise.all(['c-route', 'mcu-1'].map(study));
  const original = await snapshot();
  const { path, body } = await create('c-route', 'mcu-1');
  await create('mcu-1', 'c-route');
  const before = await routes();
  body.steps.reverse();
  {
    using db = new DatabaseSync(join(testDir, 'empty', 'library.sqlite'));
    db.exec("CREATE TRIGGER fail BEFORE INSERT ON route_step WHEN NEW.position=1 BEGIN SELECT RAISE(ABORT, 'fail'); END");
    await call(path, 'PUT', body, 500);
    assert.deepEqual(await routes(), before);
    db.exec('DROP TRIGGER fail');
  }
  await call(path, 'PUT', body);
  assert.equal((await routes())[0].next, 0);
  await call(path, 'PUT', body, 409);
  await call(path, 'DELETE', { revision: 1 }, 409);
  await call(path, 'PUT', { ...body, revision: 2, active: false });
  await restart();
  assert.equal((await routes())[0].active, false);
  await call(`${path}/versions/mcu-1/study`, 'GET', undefined, 409);
  assert.deepEqual(await snapshot(), original);
  await call(path, 'PUT', { ...body, revision: 3 });
  await call(path, 'DELETE', { revision: 4 });
  assert.deepEqual(await routes(), [before[1]]);
  assert.deepEqual(await snapshot(), original);
});

test('拒绝重复、伪造、过期、跨源和体验库写入；保护整课及退出路线引用，可删未选版本', async t => {
  const { call, create, step, routes } = await client(t);
  const c = step('c-route');
  const valid = { title: '路线', steps: [c] };
  for (const changes of [
    { title: ' ' }, { next: 1 }, { steps: [] }, { steps: [c, c] }, { steps: [{ ...c, met: true }] },
    { steps: [{ ...c, requirement: 'reading' }] }, { steps: [{ ...step('ja-reading'), requirement: 'assessment' }] }
  ]) await call('routes', 'POST', { ...valid, ...changes }, 400);
  await call('routes', 'POST', valid, 403, 'null');
  await call('demo/routes', 'POST', valid, 404);
  await call('routes', 'POST', { title: '不存在', steps: [{ ...c, version: 'missing' }] }, 404);
  assert.deepEqual(await routes(), []);
  const [other, selected, , , , , examRow] = await call('courses');
  const { path, body } = await create('c-route');
  await call(path, 'PUT', { ...body, active: false });
  await call('courses/c', 'DELETE', { scope: 'course', versions: [other, selected, examRow] }, 409);
  await call('courses/c', 'DELETE', { scope: 'version', versions: [selected] }, 409);
  await call('courses/c', 'DELETE', { scope: 'version', versions: [other] });
  await call(path, 'DELETE', { revision: 2 });
  await call('courses/c', 'DELETE', { scope: 'version', versions: [selected] });
  await call('courses/import', 'POST', courses[1], 201);
  await call('routes', 'POST', valid, 409);
  assert.deepEqual(await routes(), []);
});
