import {
  fields, findFeedback, prepareFeedback, Problem, saveFeedback, text, transaction
} from './library.mjs';
import { createVault } from './vault.mjs';
import { aiEndpoints } from './public/ai-endpoints.js';
import { finishGeneration, parseGeneration, reserveGeneration } from './generation.mjs';
import { externalAllowed, initExternalPolicy, localDay } from './external-policy.mjs';

const limitMessage = '今日调用已达上限，请调整限额或明天再试';
const conflict = '配置已变更，请刷新并重新确认接收方';
const probe = '仅回复 OK';
const instruction = '请用简短、易懂的中文讲解用户提供的内容。不要联网检索。';
const feedbackInstruction = '请根据题目、学习者作答和本地判定，给出简短、具体、可行动的中文点评。只评价作答，不修改本地判定，不虚构隐藏测试或未提供的事实。';

function address(value, path) {
  const raw = text(value, path, 512).trim();
  const url = URL.parse(raw);
  if (!url || url.username || url.password || /[?#\\\s]/.test(raw) ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Problem(400, '请填写完整 HTTPS 地址，不含账号、查询参数或片段。本机回环地址可用 HTTP');
  }
  return url.href;
}

function modelAddress(endpoint, custom) {
  if (custom) {
    const target = address(custom, '模型列表地址');
    if (new URL(target).origin !== new URL(endpoint).origin) throw new Problem(400, '模型列表地址须与 API 地址同源');
    return target;
  }
  return aiEndpoints(endpoint).models;
}

function settings(body, role, listing = false) {
  fields(body, '服务配置', ['provider', 'endpoint', 'modelsEndpoint', 'key',
    ...(listing ? [] : ['model', 'persist', 'canSearch'])]);
  const provider = text(body.provider, '服务商', 60).trim();
  const model = listing ? '' : text(body.model, '模型', 120).trim();
  const endpoint = address(body.endpoint, 'API 地址');
  const modelsEndpoint = modelAddress(endpoint, body.modelsEndpoint);
  if ((!listing && (typeof body.persist !== 'boolean' || typeof body.canSearch !== 'boolean')) ||
      /[\p{Cc}\p{Cf}]/u.test(provider + model)) throw new Problem(400, '服务配置不合法');
  if (typeof body.key !== 'string' || !/^[!-~]{0,2048}$/.test(body.key) ||
      (body.key && [endpoint, modelsEndpoint, provider, model].some(value => value.includes(body.key)))) {
    throw new Problem(400, '密钥须为可见 ASCII 字符，只能填写在密钥栏');
  }
  return { role, provider, model, endpoint, modelsEndpoint, canSearch: Number(Boolean(body.canSearch)) };
}

function sameRecipient(old, row) {
  return old && old.endpoint === row.endpoint && old.provider === row.provider &&
    (old.modelsEndpoint || modelAddress(old.endpoint)) === row.modelsEndpoint;
}

async function readReply(response, key, listing, generating) {
  if (!response.ok) {
    await response.body?.cancel();
    if ([401, 403].includes(response.status)) throw new Problem(502, '服务认证失败，请核对密钥和权限');
    if (response.status === 429) throw new Problem(502, '服务商限流或额度不足，请核对后再试');
    if (listing) throw new Problem(502, '无法读取模型列表，请核对列表地址或手动填写模型');
    throw new Problem(502, 'AI 服务不可用，请核对地址和模型，未自动重试');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > (listing ? 1024 : 256) * 1024) throw new Problem(502, '服务响应过大');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString().trim();
  if (!raw) throw new Problem(502, '接口返回空响应，请核对接口地址');
  if (raw.startsWith('<')) throw new Problem(502, '接口返回了网页或标记文本，请核对 API 地址和接口路径');
  if (/^(?:event|data):/.test(raw)) throw new Problem(502, '接口返回了流式数据，请使用支持非流式 JSON 的接口');
  let data;
  try { data = JSON.parse(raw); }
  catch { throw new Problem(502, '接口未返回有效 JSON，请核对 API 地址和接口格式'); }
  if (data?.error) throw new Problem(502, '服务返回错误，请核对接口、模型和调用权限');
  if (listing) {
    const entries = data?.data ?? data?.models;
    if (!Array.isArray(entries)) throw new Problem(502, '模型列表格式不兼容，可手动填写模型');
    const models = new Set();
    for (const item of entries) {
      const id = typeof item === 'string' ? item : item?.id ?? item?.name;
      if (typeof id !== 'string' || !id.trim() || id.length > 120 || !id.isWellFormed() ||
          /[\p{Cc}\p{Cf}]/u.test(id) || id.includes(key)) continue;
      models.add(id.trim());
    }
    if (!models.size) throw new Problem(502, '未找到可选模型，请检查权限或手动填写模型');
    return { models: [...models] };
  }
  const tokens = data?.usage?.total_tokens;
  const usage = Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : null;
  const choice = data?.choices?.[0];
  const content = choice?.message?.content;
  const reply = Array.isArray(content) ? content
    .filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text).join('') : content;
  function invalid(message) {
    throw Object.assign(new Problem(502, message), { tokens: usage });
  }
  if (choice?.finish_reason === 'content_filter') invalid('服务商过滤了本次回复');
  if (generating && choice?.finish_reason === 'length') invalid('生成内容被截断，未保存模型回复');
  if (typeof reply !== 'string' || !reply.trim()) {
    if (choice?.finish_reason === 'length') invalid('达到输出上限，模型尚未返回正文');
    if (!choice?.message) invalid('返回格式与 Chat Completions 不匹配，请核对聊天接口和模型');
    invalid('模型未返回可显示的正文，请核对模型是否支持文本对话');
  }
  if (reply.length > 16000) invalid('模型回复过长，未显示');
  if (reply.includes(key)) invalid('回复包含当前凭据，已拦截');
  return { reply, tokens: usage };
}

export function createAI(db, { testing, mock, vault = createVault(!testing && process.platform === 'win32') }) {
  transaction(db, () => {
    initExternalPolicy(db);
    db.exec(`
    CREATE TABLE IF NOT EXISTS ai_policy (
      id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, enabled INTEGER NOT NULL,
      daily INTEGER NOT NULL, review INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS ai_role (
      role TEXT PRIMARY KEY, provider TEXT NOT NULL, model TEXT NOT NULL, endpoint TEXT NOT NULL,
      canSearch INTEGER NOT NULL, reference TEXT NOT NULL, protected BLOB, modelsEndpoint TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS usage_event (
      id TEXT PRIMARY KEY, day TEXT NOT NULL, started INTEGER NOT NULL, role TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT NOT NULL, action TEXT NOT NULL, status TEXT NOT NULL, tokens INTEGER
    );
    CREATE INDEX IF NOT EXISTS usage_day ON usage_event(day);
    CREATE TABLE IF NOT EXISTS ai_feedback (
      version TEXT NOT NULL,
      question TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      kind TEXT NOT NULL,
      opinion TEXT NOT NULL,
      local TEXT NOT NULL,
      created INTEGER NOT NULL,
      PRIMARY KEY (version, question, fingerprint)
    );
    `);
    if (!db.prepare('PRAGMA table_info(ai_policy)').all().some(column => column.name === 'review')) {
      db.exec('ALTER TABLE ai_policy ADD COLUMN review INTEGER NOT NULL DEFAULT 0');
    }
    db.exec('INSERT OR IGNORE INTO ai_policy (id,revision,enabled,daily) VALUES(1,0,0,10)');
    if (!db.prepare('PRAGMA table_info(ai_role)').all().some(column => column.name === 'modelsEndpoint')) {
      db.exec("ALTER TABLE ai_role ADD COLUMN modelsEndpoint TEXT NOT NULL DEFAULT ''");
    }
  });
  const policy = () => db.prepare('SELECT revision,enabled,daily,review FROM ai_policy').get();
  const config = role => db.prepare('SELECT * FROM ai_role WHERE role=?').get(role);
  const count = day => db.prepare('SELECT COUNT(*) AS used FROM usage_event WHERE day=?').get(day).used;
  function check(revision) {
    const current = policy();
    if (current.revision !== revision) throw new Problem(409, conflict);
    return current;
  }
  function snapshot() {
    const { revision, enabled, daily, review } = policy();
    const day = localDay();
    const roles = {};
    for (const row of db.prepare('SELECT * FROM ai_role').all()) {
      const { role, provider, model, endpoint, modelsEndpoint, canSearch } = row;
      roles[role] = { provider, model, endpoint, modelsEndpoint: modelsEndpoint || modelAddress(endpoint),
        canSearch: Boolean(canSearch),
        persist: Boolean(row.protected), ready: vault.available(row) };
    }
    const recent = db.prepare(`SELECT started, role, provider, model, action, status, tokens
      FROM usage_event ORDER BY rowid DESC LIMIT 10`).all();
    return { revision, enabled: Boolean(enabled), external: externalAllowed(db), daily, review: Boolean(review),
      roles, day, used: count(day), recent, windows: vault.windows, simulated: testing, probe, instruction };
  }

  async function update(role, method, body) {
    if (role === 'policy') {
      fields(body, '调用设置', ['revision', 'daily', 'enabled', 'review']);
      if (typeof body.enabled !== 'boolean' || !Number.isInteger(body.daily) || body.daily < 0 || body.daily > 1000 ||
          (body.review !== undefined && typeof body.review !== 'boolean')) {
        throw new Problem(400, '每日上限须为 0 至 1000 的整数，并指定是否允许调用');
      }
      transaction(db, () => {
        check(body.revision);
        const current = policy();
        db.prepare('UPDATE ai_policy SET enabled=?, daily=?, review=?, revision=revision+1')
          .run(Number(body.enabled), body.daily, Number(body.review ?? current.review));
      });
    } else {
      const remove = method === 'DELETE';
      if (remove) fields(body, '移除配置', ['revision']);
      if (!body) throw new Problem(400, '缺少配置');
      const { revision, ...draft } = body;
      const row = remove ? null : settings(draft, role);
      check(revision);
      const old = config(role);
      const fresh = row && body.key;
      if (row && !fresh && (!sameRecipient(old, row) || !vault.available(old) || Boolean(old.protected) !== body.persist)) {
        throw new Problem(400, '首次配置、更换接收方或存储方式时须重新填写密钥');
      }
      const sealed = fresh ? await vault.seal(row, body.key, body.persist) : null;
      transaction(db, () => {
        check(body.revision);
        if (remove) db.prepare('DELETE FROM ai_role WHERE role=?').run(role);
        else db.prepare(`INSERT OR REPLACE INTO ai_role
          (role,provider,model,endpoint,canSearch,reference,protected,modelsEndpoint)
          VALUES(?,?,?,?,?,?,?,?)`)
          .run(role, row.provider, row.model, row.endpoint, row.canSearch,
            sealed?.reference ?? old.reference, sealed ? sealed.encrypted : old.protected, row.modelsEndpoint);
        db.exec('UPDATE ai_policy SET revision=revision+1');
      });
      if (remove || fresh) vault.forget(old?.reference);
      if (sealed && !sealed.encrypted) vault.remember(sealed.reference, body.key);
    }
    return transaction(db, snapshot);
  }

  async function invoke(role, action, body) {
    const explain = action === 'explain';
    const feedback = action === 'feedback';
    const listing = action === 'models';
    const generating = ['diagnosis', 'outline', 'chapter', 'pdf-chapter', 'web-chapter'].includes(action);
    fields(body, '调用', ['revision', 'confirm', 'id',
      ...(generating ? ['job', 'jobRevision'] : explain ? ['input'] :
        feedback ? ['version', 'question', 'published', 'submission', 'local'] : ['draft'])]);
    if (body.confirm !== true || typeof body.id !== 'string' || !/^[a-f0-9-]{36}$/.test(body.id)) {
      throw new Problem(400, '请确认本次发送');
    }
    if (explain && role !== 'general') throw new Problem(400, '仅通用 AI 可讲解');
    if (generating && role !== 'general') throw new Problem(400, '仅通用 AI 可生成课程');
    if (feedback && role !== 'general') throw new Problem(400, '仅通用 AI 可批改');
    const prepared = feedback ? prepareFeedback(db, body) : null;
    if (prepared) check(body.revision);
    const cached = prepared && findFeedback(db, prepared);
    if (cached) return { ...cached, tokens: null };
    const input = explain ? text(body.input, '讲解内容', 2000) : prepared?.input ?? probe;
    function authorize() {
      const current = check(body.revision);
      if (!externalAllowed(db)) throw new Problem(403, '已关闭所有外部调用');
      if (!current.enabled) throw new Problem(403, '已关闭 AI 调用');
      if (count(localDay()) >= current.daily) throw new Problem(429, limitMessage);
    }
    authorize();
    const old = config(role);
    const row = listing || body.draft !== undefined ? settings(body.draft, role, listing) : old;
    if (!row) throw new Problem(409, role === 'general' ? '请先配置通用 AI' : '请先配置搜索 AI');
    if (!body.draft?.key && !sameRecipient(old, row)) throw new Problem(400, '首次配置或更换接收方时须重新填写密钥');
    const key = body.draft?.key || await vault.open(old);
    // Recheck consent after unlocking, then reserve the slot before any network I/O.
    const generation = transaction(db, () => {
      authorize();
      const result = db.prepare(`INSERT OR IGNORE INTO usage_event VALUES(?,?,?,?,?,?,?,'unknown',NULL)`)
        .run(body.id, localDay(), Date.now(), role, row.provider, row.model, action);
      if (!result.changes) throw new Problem(409, '该请求已计次，请核对调用记录');
      if (generating) return reserveGeneration(db, action, body);
    });
    const signal = AbortSignal.timeout(generating ? 75000 : 15000);
    let outcome;
    let failure;
    let result;
    try {
      const messages = explain || generating || feedback ?
        [{ role: 'system', content: generation?.instruction ?? (feedback ? feedbackInstruction : instruction) }] : [];
      messages.push({ role: 'user', content: generation?.input ?? input });
      const send = testing ? mock : fetch;
      const response = listing ? await send(row.modelsEndpoint, {
        method: 'GET', signal, redirect: 'manual',
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }
      }) : await send(aiEndpoints(row.endpoint).chat, {
        method: 'POST', signal, redirect: 'manual',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: row.model, messages,
          max_tokens: generating ? (action.endsWith('chapter') ? 5000 : 1200) :
            feedback ? 1200 : explain ? 800 : 16 })
      });
      outcome = await readReply(response, key, listing, generating);
      if (generating) result = parseGeneration(generation.job, outcome.reply, key);
    } catch (error) {
      failure = error instanceof Problem ? error :
        new Problem(502, signal.aborted || error.name === 'TimeoutError' ?
          '调用超时，结果未知，请先核对服务商用量' : '连接中断，结果未知，请先核对服务商用量');
    }
    const status = !failure ? 'ok' : failure.message.includes('结果未知') ? 'unknown' : 'failed';
    const saved = transaction(db, () => {
      db.prepare('UPDATE usage_event SET status=?, tokens=? WHERE id=?')
        .run(status, outcome?.tokens ?? failure?.tokens ?? null, body.id);
      if (generating) return finishGeneration(db, generation.job, body.id, result, failure);
      if (feedback && !failure) return saveFeedback(db, prepared, outcome.reply);
    });
    if (failure) throw failure;
    if (generating) return saved;
    if (listing) return outcome;
    if (feedback) return { ...saved, tokens: outcome.tokens };
    return { message: explain ? outcome.reply : '连接成功，未验证检索能力', tokens: outcome.tokens };
  }

  return async (role, action, method, body) => {
    if (!role && method === 'GET') return transaction(db, snapshot);
    if (role && !action && (method === 'PUT' || (method === 'DELETE' && role !== 'policy'))) {
      return update(role, method, body);
    }
    if (action && role !== 'policy' && method === 'POST') return invoke(role, action, body);
    throw new Problem(405, '请求方法无效');
  };
}
