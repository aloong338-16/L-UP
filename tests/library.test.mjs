import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createApp } from '../server.mjs';
import { setup } from './helpers.mjs';

test('测试服务拒绝缺失、仓库内或共享的测试目录', () => {
  for (const testDir of [undefined, '', '.', import.meta.dirname, tmpdir()]) {
    assert.throws(() => createApp({ testing: true, testDir }));
  }
});

test('重复启动显示占用提示，不影响原服务', async t => {
  const { origin, cleanup } = await setup();
  t.after(cleanup);
  const port = new URL(origin).port;
  await assert.rejects(promisify(execFile)(process.execPath, [join(import.meta.dirname, '../server.mjs')], {
    env: { ...process.env, PORT: port },
    timeout: 5000
  }), error => {
    assert.equal(error.code, 1);
    assert.ok(error.stderr.includes(`端口 ${port} 已被占用`));
    assert.ok(error.stderr.includes(origin));
    assert.match(error.stderr, /Ctrl\+C/);
    assert.doesNotMatch(error.stderr, /Unhandled|throw er/);
    return true;
  });
  assert.equal((await fetch(origin)).status, 200);
});

test('空库与体验库隔离，显式访问体验入口才建库', async t => {
  const { cleanup, origin, testDir } = await setup();
  t.after(cleanup);
  const get = async route => (await fetch(origin + route)).json();
  assert.deepEqual(await get('/api/courses'), []);
  assert.equal(existsSync(join(testDir, 'demo')), false);
  assert.equal((await get('/api/demo/courses')).length, 2);
  assert.deepEqual(await get('/api/courses'), []);
  assert.equal((await fetch(origin + '/api/versions/c-1/study')).status, 404);
  assert.equal((await fetch(origin + '/tests/fixtures/courses.json')).status, 404);
});

test('校验来源、版本、题目、选择与修订号；并发写入只有一个成功，重启可恢复', async t => {
  const { origin, restart, cleanup } = await setup();
  t.after(cleanup);
  const url = origin + '/api/demo/versions/';
  const put = (key, value, revision = 0, source = origin) => fetch(url + key, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: source, Connection: 'close' },
    body: JSON.stringify({ revision, value })
  });
  const question = 'c-1/drafts/branch';
  const progress = { lesson: 'conditions', point: 'exercise', offset: 132, read: ['variables'] };
  for (const source of ['null', 'http://example.invalid', '']) {
    assert.equal((await put(question, 1, 0, source)).status, 403);
  }
  assert.equal((await put('ja-1/drafts/branch', 0)).status, 404);
  assert.equal((await put('unknown/progress', progress)).status, 404);
  assert.equal((await put('ja-1/progress', progress)).status, 400);
  assert.equal((await put('c-1/progress', { ...progress, read: ['intro'] })).status, 400);
  for (const v of [null, -1, 0.5, 3, '1']) assert.equal((await put(question, v)).status, 400);
  assert.equal((await put(question, 0, -1)).status, 400);
  const writes = await Promise.all([put(question, 0), put(question, 1)]);
  assert.deepEqual(writes.map(r => r.status).sort(), [200, 409]);
  const saved = await writes.find(r => r.ok).json();
  assert.equal(saved.revision, 1);
  assert.deepEqual((await writes.find(r => !r.ok).json()).current, saved);
  assert.equal((await put('c-1/progress', progress)).status, 200);
  await restart();
  const data = await (await fetch(url + 'c-1/study')).json();
  assert.deepEqual(data.drafts.branch, saved);
  assert.deepEqual(data.progress, { value: progress, revision: 1 });
  assert.equal(data.drafts.count.revision, 0);
});
