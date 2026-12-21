import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setup, simulate } from './helpers.mjs';
import { createAI } from '../ai.mjs';
import { createVault } from '../vault.mjs';

const general = { provider: '合成教学', model: 'tutor', endpoint: 'https://a.invalid/v1/chat/completions',
  canSearch: false, key: 'synthetic-lesson-token', persist: false };
const search = { provider: '合成搜索', model: 'lookup', endpoint: 'https://b.invalid/v1/chat/completions',
  canSearch: true, key: 'synthetic-search-token', persist: false };
const input = '合成讲解片段';
const consent = revision => ({ revision, confirm: true, id: crypto.randomUUID() });
const enable = (revision, daily = 10) => ({ revision, daily, enabled: true });

async function client(t, service = simulate) {
  const sent = [];
  const app = await setup((endpoint, options) => {
    sent.push({ endpoint, ...options, body: options.body && JSON.parse(options.body) });
    return service(endpoint, options);
  });
  t.after(app.cleanup);
  async function call(path = '', data, status = 200, origin = app.origin) {
    const response = await fetch(`${app.origin}/api/ai${path}`, {
      method: !data ? 'GET' : /\/(test|explain|models)$/.test(path) ? 'POST' : data.remove ? 'DELETE' : 'PUT',
      headers: { Origin: origin, 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify(data?.remove ? { revision: data.revision } : data)
    });
    const raw = await response.text();
    assert(!raw.includes(general.key) && !raw.includes(search.key), '响应不得包含凭据');
    const result = JSON.parse(raw);
    assert.equal(response.status, status, `${path}: ${result.message}`);
    return result;
  }
  const file = join(app.testDir, 'empty', 'library.sqlite');
  return { ...app, sent, call, file };
}

test('旧版 AI 策略无 review 列时可升级，保留配置和调用记录', async t => {
  const { call, file, restart, sent } = await client(t);
  await call();
  await call('/general', { revision: 0, ...general });
  await call('/policy', enable(1, 37));
  await call('/general/test', consent(2));
  const before = await call();
  const db = new DatabaseSync(file);
  try {
    db.exec('ALTER TABLE ai_policy DROP COLUMN review');
  } finally {
    db.close();
  }
  await restart();
  const upgraded = await call();
  assert.equal(upgraded.review, false);
  assert.equal(upgraded.enabled, true);
  assert.equal(upgraded.daily, 37);
  assert.equal(upgraded.revision, 2);
  assert.deepEqual(upgraded.roles.general, { ...before.roles.general, ready: false });
  assert.deepEqual(upgraded.recent, before.recent);
  assert.equal(sent.length, 1);
});

test('未授权零调用；只有搜索可单测，不承担讲解；双配置按角色隔离且无检索工具', async t => {
  const { call, sent, file } = await client(t);
  const empty = await call();
  assert.deepEqual(empty.roles, {});
  assert.equal(empty.enabled, false);
  assert.equal(empty.daily, 10);
  await call('/search', { revision: 0, ...search });
  await call('/search/test', consent(1), 403);
  await call('/policy', enable(1));
  await call('/general/explain', { ...consent(2), input }, 409);
  await call('/search/explain', { ...consent(2), input }, 400);
  assert.equal(sent.length, 0);
  await call('/search/test', consent(2));
  await call('/general', { revision: 2, ...general });
  await call('/general/test', { ...consent(3), confirm: false }, 400);
  await call('/general/test', { ...consent(3), input }, 400);
  await call('/general/test', consent(3), 200);
  const result = await call('/general/explain', { ...consent(3), input });
  assert.match(result.message, /模拟讲解/);
  assert.equal(sent.length, 3);
  for (const [i, row] of [search, general, general].entries()) {
    const { endpoint, body, headers, redirect } = sent[i];
    assert.equal(endpoint, row.endpoint);
    assert.equal(redirect, 'manual');
    assert(headers.Authorization === `Bearer ${row.key}`);
    assert.deepEqual(body, { model: row.model, max_tokens: i === 2 ? 800 : 16,
      messages: i === 2 ? [{ role: 'system', content: empty.instruction }, { role: 'user', content: input }] :
        [{ role: 'user', content: empty.probe }] });
  }
  const data = await call();
  assert.equal(data.used, 3);
  assert.deepEqual(data.recent.map(e => [e.provider, e.tokens]), [[general.provider, 24], [general.provider, 24], [search.provider, 24]]);
  for (const value of [general.key, search.key, input, result.message]) assert(!readFileSync(file).includes(value));
});

test('过期确认、跨源、危险地址和未知字段被拒绝，改接收方不能复用密钥；删除与重启', async t => {
  const { call, sent, restart, origin } = await client(t);
  assert.equal((await fetch(`${origin}/api/demo/ai`)).status, 404);
  const row = { ...general, revision: 0 };
  await call('/general', row, 403, 'https://example.invalid');
  for (const endpoint of ['http://example.invalid', 'file:///bad', 'https://a:b@example.invalid', 'https://example.invalid?key=x']) {
    await call('/general', { ...row, endpoint }, 400);
  }
  await call('/general', { ...row, extra: 'bad' }, 400);
  await call('/general', { ...row, persist: true }, 400);
  await call('/general', row);
  await call('/general', { ...row, revision: 1, key: '', endpoint: search.endpoint }, 400);
  await call('/general', { ...row, revision: 1, key: '', provider: '另一家' }, 400);
  await call('/general', { ...row, revision: 1, key: '', model: 'updated' });
  await call('/policy', enable(1), 409);
  await call('/policy', enable(2));
  await call('/general/test', consent(2), 409);
  assert.equal(sent.length, 0);
  await call('/general/test', consent(3));
  assert.equal(sent[0].body.model, 'updated');
  await restart();
  assert.equal((await call()).roles.general.ready, false);
  await call('/general/test', consent(3), 409);
  await call('/general', { ...row, revision: 3 });
  await call('/search', { ...search, revision: 4 });
  const removed = await call('/general', { remove: true, revision: 5 });
  assert.equal(removed.roles.general, undefined);
  assert.equal(removed.roles.search.ready, true);
  assert.equal(removed.used, 1);
  assert.equal(sent.length, 1);
});

test('原子共享日限额、重复请求、跨日和记账失败；暂停不重置，重启不绕过', async t => {
  const { call, sent, file, origin, restart } = await client(t);
  await call('/general', { revision: 0, ...general });
  await call('/search', { revision: 1, ...search });
  for (const daily of [0.5, -1, '2', 1001]) await call('/policy', enable(2, daily), 400);
  await call('/policy', enable(2, 2));
  const first = consent(3);
  await call('/general/test', first);
  await call('/general/test', first, 409);
  const responses = await Promise.all(['general', 'search'].map(role => fetch(`${origin}/api/ai/${role}/test`, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', Connection: 'close' }, body: JSON.stringify(consent(3))
  })));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 429]);
  assert.equal(sent.length, 2);
  await call('/policy', enable(3, 0));
  await call('/general/test', consent(4), 429);
  await restart();
  assert.equal((await call()).used, 2);
  await call('/policy', enable(4, 2));
  await call('/general', { revision: 5, ...general });
  await call('/general/test', consent(6), 429);
  using db = new DatabaseSync(file);
  db.exec(`UPDATE usage_event SET day='2000-1-1';
    CREATE TRIGGER broken BEFORE INSERT ON usage_event BEGIN SELECT RAISE(ABORT,'test'); END`);
  await call('/general/test', consent(6), 500);
  assert.equal(sent.length, 2);
  db.exec('DROP TRIGGER broken');
  await call('/general/test', consent(6));
  assert.equal((await call()).used, 1);
});

test('故障、超时、重定向、畸形及回显响应脱敏计次；不重试、不转发、不编造用量', async t => {
  const reply = content => Response.json({ choices: [{ message: { content } }] });
  const cases = [
    () => Response.json({ error: search.key }, { status: 401 }),
    () => Response.redirect(general.endpoint),
    () => { throw new DOMException(search.key, 'TimeoutError'); },
    () => new Response('malformed'),
    () => reply(search.key),
    () => new Response('x'.repeat(262145)),
    () => new Response('', { status: 429 }),
    () => { throw new Error(search.key); }
  ];
  const { call, sent } = await client(t, () => cases.length ? cases.shift()() : reply('OK'));
  await call('/general', { revision: 0, ...general });
  await call('/search', { revision: 1, ...search });
  await call('/policy', enable(2, 9));
  for (let i = 0; i < 8; i++) await call('/search/test', consent(3), 502);
  assert.equal((await call('/search/test', consent(3))).tokens, null);
  await call('/general/test', consent(3), 429);
  assert.equal(sent.length, 9);
  assert(sent.every(row => row.endpoint === search.endpoint));
  const { recent, used } = await call();
  assert.equal(used, 9);
  assert.equal(recent.filter(row => row.status === 'unknown').length, 2);
  assert(recent.every(row => row.tokens === null));
});

test('保存前拉取和测试模型，接收方绑定、拒发、重放和共享额度', async t => {
  const { call, sent } = await client(t);
  const { provider, endpoint, key } = general;
  const draft = { provider, endpoint, key };
  const path = '/general/models';
  await call(path, { ...consent(0), draft }, 403);
  await call('/policy', enable(0, 3));
  const first = { ...consent(1), draft };
  await call(path, { ...first, confirm: false }, 400);
  await call('/policy/models', first, 405);
  await call(path, { ...first, draft: { ...draft, modelsEndpoint: search.endpoint } }, 400);
  assert.equal(sent.length, 0);
  const { models } = await call(path, first);
  assert(models.includes('tutor-lite'));
  assert.equal(sent[0].endpoint, 'https://a.invalid/v1/models');
  assert.equal(sent[0].method, 'GET');
  assert.equal(sent[0].body, undefined);
  assert.equal(sent[0].redirect, 'manual');
  assert(sent[0].headers.Authorization === `Bearer ${key}`);
  await call(path, first, 409);
  await call('/general/test', { ...consent(1), draft: { ...general, model: 'tutor-lite' } });
  assert.equal(sent[1].body.model, 'tutor-lite');
  assert.deepEqual((await call()).roles, {});
  await call('/general', { ...general, revision: 1 });
  const reuse = { ...draft, key: '' };
  const custom = 'https://a.invalid/custom/models';
  await call(path, { ...consent(2), draft: { ...reuse, modelsEndpoint: custom } }, 400);
  await call('/general', { ...general, revision: 2, key: '', modelsEndpoint: custom }, 400);
  await call(path, { ...consent(2), draft: { ...reuse, key: 'bad key' } }, 400);
  await call(path, { ...consent(2), draft: reuse });
  await call('/general/test', consent(2), 429);
  assert.equal(sent.length, 3);
  assert.deepEqual((await call()).recent.map(e => e.action), ['models', 'test', 'models']);
});

test('自定义列表去重、过滤密钥与畸形数据，失败不覆盖配置', async t => {
  const { provider, endpoint, key } = search;
  const modelsEndpoint = 'https://b.invalid/catalog';
  const draft = { provider, endpoint, key, modelsEndpoint };
  const responses = [
    Response.json({ models: ['one', { name: 'two' }, { id: 'one' }, key, 'a\nb', null] }),
    Response.json({ data: [] }), Response.json({ data: [{ id: key }] }),
    new Response('x'.repeat(1024 * 1024 + 1)), Response.redirect(general.endpoint)
  ];
  const { call, sent } = await client(t, () => responses.shift());
  await call('/policy', enable(0));
  await call('/search', { ...search, modelsEndpoint, revision: 1 });
  const list = status => call('/search/models', { ...consent(2), draft: { ...draft, key: '' } }, status);
  assert.deepEqual((await list(200)).models, ['one', 'two']);
  for (let i = 0; i < 4; i++) await list(502);
  assert.equal(sent.length, 5);
  assert(sent.every(item => item.endpoint === modelsEndpoint && item.headers.Authorization === `Bearer ${key}`));
  assert.equal((await call()).roles.search.model, 'lookup');
});

test('基础地址自动补全聊天路径，保留前缀、完整接口和自定义路径，单次请求不重试', async t => {
  const { call, sent } = await client(t, (endpoint, options) =>
    new URL(endpoint).pathname === '/custom' ? Response.json({ choices: [{ message: { content: 'OK' } }] }) :
      simulate(endpoint, options));
  await call('/policy', enable(0));
  for (const base of ['/v1', '/gateway/v1/', '/gateway/v1/chat/completions']) {
    const prefix = base.startsWith('/gateway') ? '/gateway/v1' : '/v1';
    const endpoint = `https://a.invalid${base}`;
    const { provider, key } = general;
    await call('/general/models', { ...consent(1), draft: { provider, key, endpoint } });
    await call('/general/test', { ...consent(1), draft: { ...general, endpoint } });
    assert.deepEqual(sent.slice(-2).map(r => [r.method, new URL(r.endpoint).pathname]), [
      ['GET', `${prefix}/models`], ['POST', `${prefix}/chat/completions`]
    ]);
  }
  await call('/general/test', { ...consent(1), draft: { ...general, endpoint: 'https://a.invalid/custom' } });
  assert.equal(sent.at(-1).endpoint, 'https://a.invalid/custom');
  const saved = { ...general, endpoint: 'https://a.invalid/v1' };
  await call('/general', { ...saved, revision: 1 });
  await call('/general/test', consent(2));
  await call('/general/explain', { ...consent(2), input });
  assert(sent.slice(-2).every(r => r.endpoint === general.endpoint));
  assert.equal(sent.length, 9);
  assert.equal((await call()).used, 9);
});

test('区分网页、流式、非对话及空回复，保留已报告用量，不展示原始错误或凭据', async t => {
  const { key } = general;
  const responses = [
    new Response(`<html>${key}</html>`), new Response(`data: ${key}`), new Response(key),
    Response.json({ error: { message: key } }), Response.json({ output: key }),
    Response.json({ choices: [{ message: { content: '' } }] }),
    Response.json({ choices: [{ finish_reason: 'length', message: { content: null } }], usage: { total_tokens: 35 } }),
    Response.json({ choices: [{ message: { content: [{ type: 'text', text: key }] } }] }),
    Response.json({ choices: [{ message: { content: [{ type: 'text', text: '正文' }] } }] })
  ];
  const { call } = await client(t, () => responses.shift());
  await call('/policy', enable(0));
  await call('/general', { revision: 1, ...general });
  for (const pattern of [/网页/, /流式/, /有效 JSON/, /服务返回错误/, /Chat Completions/, /正文/, /输出上限/, /凭据/]) {
    assert.match((await call('/general/test', consent(2), 502)).message, pattern);
  }
  assert.equal((await call('/general/explain', { ...consent(2), input })).message, '正文');
  assert.equal((await call()).recent[2].tokens, 35);
});

test('Windows 当前用户加密：合成凭据可跨实例恢复，密文绑定接收方', { skip: process.platform !== 'win32' }, async () => {
  using db = new DatabaseSync(':memory:');
  const options = { testing: true, mock: simulate, vault: createVault(true) };
  const ai = createAI(db, options);
  const saved = await ai('general', null, 'PUT', { ...general, endpoint: 'https://a.invalid/v1', revision: 0, persist: true });
  assert(!JSON.stringify(saved).includes(general.key));
  const row = db.prepare('SELECT * FROM ai_role').get();
  assert(!Buffer.from(row.protected).includes(general.key));
  const restarted = createAI(db, { ...options, vault: createVault(true) });
  await restarted('policy', null, 'PUT', enable(1));
  assert.equal((await restarted('general', 'test', 'POST', consent(2))).tokens, 24);
  await assert.rejects(options.vault.open({ ...row, endpoint: search.endpoint }), { status: 503 });
});
