import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openLibrary, listCourses, routeLibrary } from '../library.mjs';
import { setup } from './helpers.mjs';

async function api(origin, path, method = 'GET', body, status = 200) {
  const response = await fetch(`${origin}/api/${path}`, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', Connection: 'close' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const result = await response.json();
  assert.equal(response.status, status, `${path}: ${result.message}`);
  return result;
}

test('正式个人库自动内置全部嵌入式课程，已有个人库也会补种', () => {
  const directory = mkdtempSync(join(tmpdir(), 'l-up-seed-'));
  try {
    const file = join(directory, 'library.sqlite');
    const db = openLibrary(file, false, { seed: true });
    assert.equal(listCourses(db).length, 21);
    assert(listCourses(db).every(course => course.source === 'builtin'));
    assert.deepEqual(routeLibrary(db).routes.map(route => route.title), [
      '嵌入式软件主线', '嵌入式 Linux 主线', '协议与应用主线', 'C++ 工程分支'
    ]);
    db.close();
    const reopened = openLibrary(file, false, { seed: true });
    assert.equal(listCourses(reopened).length, 21);
    assert.equal(routeLibrary(reopened).routes.length, 4);
    reopened.prepare('DELETE FROM route WHERE id=?').run('00000000-0000-4000-8000-000000000001');
    reopened.close();
    const afterDelete = openLibrary(file, false, { seed: true });
    assert.equal(routeLibrary(afterDelete).routes.length, 3);
    afterDelete.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('路线可导出并导入，重复内容跳过且不复制', async t => {
  const app = await setup();
  t.after(app.cleanup);
  const course = {
    course: 'route-sync', version: 'route-sync-1', title: '路线同步课', category: '测试',
    lessons: [{ id: 'one', title: '第一节', text: '正文' }]
  };
  await api(app.origin, 'courses/import', 'POST', course, 201);
  const [item] = await api(app.origin, 'courses');
  const step = { version: item.id, published: item.published, requirement: 'reading' };
  await api(app.origin, 'routes', 'POST', { title: '同步路线', steps: [step] }, 201);
  const pack = await api(app.origin, 'routes/export');
  assert.equal(pack.format, 'l-up-routes');
  assert.equal(pack.routes.length, 1);
  assert.deepEqual((await api(app.origin, 'routes/import', 'POST', pack)).skipped.length, 1);
  assert.equal((await api(app.origin, 'routes')).routes.length, 1);
});

test('学习记录按课程版本导出、预览和幂等导入', async t => {
  const app = await setup();
  t.after(app.cleanup);
  const course = {
    course: 'record-sync', version: 'record-sync-1', title: '记录同步课', category: '测试',
    lessons: [{ id: 'one', title: '第一节', text: '正文' }]
  };
  await api(app.origin, 'courses/import', 'POST', course, 201);
  await api(app.origin, 'versions/record-sync-1/progress', 'PUT', {
    revision: 0, value: { lesson: 'one', point: 'text', offset: 42, read: ['one'], completed: true }
  });
  const pack = await api(app.origin, 'learning-records/export');
  assert.equal(pack.format, 'l-up-learning-records');
  assert.equal(pack.records.length, 1);
  const plan = await api(app.origin, 'learning-records/preview', 'POST', pack);
  assert.equal(plan.courses.length, 1);
  const result = await api(app.origin, 'learning-records/import', 'POST', {
    pack, token: plan.token, choices: {}
  });
  assert.deepEqual(result.imported, []);
  assert.deepEqual((await api(app.origin, 'versions/record-sync-1/study')).progress.value.read, ['one']);
});
