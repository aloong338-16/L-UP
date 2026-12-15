import { randomUUID } from 'node:crypto';
import { externalAllowed, initExternalPolicy, localDay, setExternalAllowed } from './external-policy.mjs';
import { fields, Problem, text, transaction } from './library.mjs';
import { createVault } from './vault.mjs';
import { pageText, snippet } from './web-text.mjs';
import { pageUrl, pinPage, readResponse, searchEndpoint } from './web-transport.mjs';
import { excerptId, webExcerpt, webLimits } from './public/web-scope.js';

const timeout = 10000;
const ttl = 10 * 60 * 1000;
const changed = '联网配置已变更，请重新预览并确认';
const probe = '分数 等份';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function remember(map, value) {
  const now = Date.now();
  for (const [id, entry] of map) if (entry.expires <= now) map.delete(id);
  if (map.size >= 32) map.delete(map.keys().next().value);
  const id = randomUUID();
  map.set(id, { ...value, expires: now + ttl });
  return id;
}

function failure(error, signal) {
  if (error instanceof Problem) return error;
  if (signal.aborted || error.name === 'TimeoutError') return new Problem(504, '请求超时，未自动重试');
  if (['ENOTFOUND', 'EAI_AGAIN', 'ENODATA'].includes(error.code)) return new Problem(502, '找不到网页域名，未读取');
  return new Problem(502, '连接失败或响应无法解码，未自动重试');
}

function candidates(bytes, key, limit) {
  let data;
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new Problem(502, '搜索后端未返回有效 JSON'); }
  if (!Array.isArray(data?.results)) throw new Problem(502, '搜索结果格式不兼容');
  const results = [];
  const seen = new Set();
  const secrets = key ? [...new Set([key, encodeURIComponent(key)])] : [];
  const redact = value => secrets.reduce((safe, secret) => safe.replaceAll(secret, '［已隐藏］'), value);
  for (const row of data.results) {
    let url;
    try { url = pageUrl(row?.url); } catch (error) {
      if (error instanceof Problem) continue;
      throw error;
    }
    if (seen.has(url.href) || secrets.some(secret => url.href.includes(secret))) continue;
    seen.add(url.href);
    results.push({ title: redact(snippet(row.title, 160)) || url.hostname, domain: url.hostname,
      url: url.href, summary: redact(snippet(row.content, 420)) });
    if (results.length === limit) break;
  }
  return results;
}

export function createWeb(db, { testing, mock, vault = createVault(!testing && process.platform === 'win32') }) {
  transaction(db, () => {
    initExternalPolicy(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS web_policy (
        id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, enabled INTEGER NOT NULL,
        dailySearch INTEGER NOT NULL, dailyRead INTEGER NOT NULL, endpoint TEXT NOT NULL, reference TEXT, protected BLOB
      );
      INSERT OR IGNORE INTO web_policy VALUES(1,0,0,10,20,'',NULL,NULL);
      CREATE TABLE IF NOT EXISTS web_usage (
        request TEXT NOT NULL, slot INTEGER NOT NULL, kind TEXT NOT NULL, day TEXT NOT NULL,
        started INTEGER NOT NULL, status TEXT NOT NULL, PRIMARY KEY(request,slot)
      );
      CREATE INDEX IF NOT EXISTS web_usage_day ON web_usage(day,kind);
    `);
  });
  const tickets = new Map();
  const batches = new Map();
  const readings = new Map();
  const policy = () => db.prepare('SELECT * FROM web_policy WHERE id=1').get();
  const usage = kind => db.prepare('SELECT COUNT(*) AS used FROM web_usage WHERE day=? AND kind=?')
    .get(localDay(), kind).used;
  const ready = row => Boolean(row.endpoint && (!row.reference || vault.available(row)));
  const send = mock?.send;
  const resolve = mock?.lookup;

  function snapshot() {
    const row = policy();
    const recent = db.prepare('SELECT kind, started, status FROM web_usage ORDER BY rowid DESC LIMIT 10').all();
    return {
      revision: row.revision, external: externalAllowed(db), enabled: Boolean(row.enabled),
      dailySearch: row.dailySearch, dailyRead: row.dailyRead, searched: usage('search'), read: usage('read'),
      endpoint: row.endpoint ? new URL(row.endpoint).origin : '', ready: ready(row),
      hasToken: Boolean(row.reference), persist: Boolean(row.protected), windows: vault.windows,
      simulated: testing, probe, recent
    };
  }

  function check(revision) {
    const row = policy();
    if (row.revision !== revision) throw new Problem(409, changed);
    return row;
  }

  async function settings(body) {
    fields(body, '联网设置', ['revision', 'external', 'enabled', 'dailySearch', 'dailyRead', 'endpoint', 'token', 'persist', 'clearToken']);
    const { external, enabled, dailySearch, dailyRead, token, persist, clearToken } = body;
    if (![external, enabled, persist, clearToken].every(value => typeof value === 'boolean') ||
        ![dailySearch, dailyRead].every(value => Number.isInteger(value) && value >= 0 && value <= 1000) ||
        typeof token !== 'string' || !/^[!-~]{0,2048}$/.test(token) || (token && clearToken)) {
      throw new Problem(400, '请核对许可、每日上限（0 至 1000）及可选令牌');
    }
    const endpoint = body.endpoint === '' ? '' : searchEndpoint(body.endpoint);
    if ((!endpoint && token) || (token && endpoint.includes(token))) {
      throw new Problem(400, '请仅在令牌栏填写令牌，并指定搜索后端');
    }
    const old = check(body.revision);
    const keep = endpoint && endpoint === old.endpoint && !clearToken && !token;
    if (keep && old.reference && Boolean(old.protected) !== persist) {
      throw new Problem(400, '更换令牌保存方式时，请重新填写令牌');
    }
    const seal = token ? await vault.seal({ role: 'webSearch', provider: 'SearXNG', endpoint }, token, persist) : null;
    transaction(db, () => {
      check(body.revision);
      db.prepare(`UPDATE web_policy SET revision=revision+1, enabled=?, dailySearch=?, dailyRead=?,
        endpoint=?, reference=?, protected=? WHERE id=1`).run(Number(enabled), dailySearch, dailyRead,
        endpoint, seal?.reference ?? (keep ? old.reference : null), seal?.encrypted ?? (keep ? old.protected : null));
      setExternalAllowed(db, external);
    });
    if (!keep) vault.forget(old.reference);
    if (seal && !seal.encrypted) vault.remember(seal.reference, token);
    tickets.clear();
    batches.clear();
    readings.clear();
    return snapshot();
  }

  function authorize(revision, kind, count) {
    const row = check(revision);
    if (testing && (!send || !resolve)) throw new Problem(503, '此验收库未启用联网模拟');
    if (!externalAllowed(db)) throw new Problem(403, '已关闭所有外部调用');
    if (!row.enabled) throw new Problem(403, '已关闭联网取材');
    if (kind === 'search' && !ready(row)) throw new Problem(409, '搜索后端未就绪；可先保存配置，或改用指定网址');
    if (usage(kind) + count > (kind === 'search' ? row.dailySearch : row.dailyRead)) {
      throw new Problem(429, kind === 'search' ? '今日搜索余量不足' : '今日读取余量不足');
    }
    return row;
  }

  function preview(body) {
    fields(body, '发送预览', ['revision', 'kind', ...(body?.kind === 'search' ? ['query', 'limit'] : ['url', 'batch', 'indices', 'capture'])]);
    let scope;
    let kind;
    let count;
    if (body.kind === 'search') {
      kind = body.kind;
      count = 1;
      const query = text(body.query, '关键词', 160).trim();
      if (/[\p{Cc}\p{Cf}]/u.test(query) || !Number.isInteger(body.limit) || body.limit < 1 || body.limit > 10) {
        throw new Problem(400, '关键词须为单行文本，结果数须为 1 至 10');
      }
      scope = { query, limit: body.limit };
    } else if (body.kind === 'read') {
      kind = body.kind;
      if (body.capture !== undefined && (typeof body.capture !== 'string' || !uuid.test(body.capture))) {
        throw new Problem(400, '取材任务无效');
      }
      if (body.url !== undefined) {
        if (body.batch !== undefined || body.indices !== undefined) throw new Problem(400, '请只选择一种读取方式');
        scope = { urls: [pageUrl(body.url).href] };
      } else {
        if (typeof body.batch !== 'string' || !Array.isArray(body.indices) || !body.indices.length ||
          body.indices.length > 3 || new Set(body.indices).size !== body.indices.length) {
          throw new Problem(400, '请从一次搜索中选择 1 至 3 页');
        }
        const batch = batches.get(body.batch);
        if (!batch || batch.expires <= Date.now() || batch.revision !== body.revision) {
          throw new Problem(409, '搜索结果已过期，请重新搜索或单独指定网址');
        }
        if (!body.indices.every(i => Number.isInteger(i) && i >= 0 && i < batch.results.length)) {
          throw new Problem(400, '所选网页不在本次结果中');
        }
        scope = { urls: body.indices.map(i => batch.results[i].url) };
      }
      count = scope.urls.length;
    } else throw new Problem(400, '不支持的联网操作');
    const revision = body.revision;
    const row = authorize(revision, kind, count);
    const id = remember(tickets, { revision, kind, scope, count, capture: body.capture });
    return { id, kind, ...scope, count, remaining: (kind === 'search' ? row.dailySearch : row.dailyRead) - usage(kind),
      ...(kind === 'search' && { endpoint: row.endpoint, language: 'zh-CN', auth: Boolean(row.reference) }) };
  }

  async function invoke(kind, body) {
    fields(body, '确认联网', ['id', 'confirm']);
    if (body.confirm !== true || typeof body.id !== 'string' || !uuid.test(body.id)) {
      throw new Problem(400, '请确认本次发送');
    }
    const ticket = tickets.get(body.id);
    if (ticket?.kind !== kind || ticket.expires <= Date.now()) {
      throw new Problem(409, '确认已过期、已使用或配置已变更，请重新预览');
    }
    tickets.delete(body.id);
    const { revision, scope, count } = ticket;
    const row = authorize(revision, kind, count);
    const signal = AbortSignal.timeout(timeout);
    const provider = new URL(row.endpoint || 'http://127.0.0.1');
    const urls = kind === 'read' ? scope.urls.map(value => pageUrl(value)) : [];
    let pins;
    let key;
    try {
      if (kind === 'read') pins = await Promise.all(urls.map(url => pinPage(url, signal, resolve)));
      else if (row.reference) key = await vault.open(row);
      signal.throwIfAborted();
    } catch (error) {
      throw failure(error, signal);
    }
    const started = Date.now();
    transaction(db, () => {
      authorize(revision, kind, count);
      const insert = db.prepare(`INSERT INTO web_usage VALUES(?,?,?,?,?,'unknown')`);
      for (let i = 0; i < count; i++) insert.run(body.id, i, kind, localDay(), started);
    });
    const save = (slot, status) => db.prepare('UPDATE web_usage SET status=? WHERE request=? AND slot=?')
      .run(status, body.id, slot);
    const run = async (slot, work) => {
      try {
        const result = await work();
        save(slot, 'ok');
        return result;
      } catch (error) {
        const problem = failure(error, signal);
        save(slot, problem.status === 504 ? 'unknown' : 'failed');
        throw problem;
      }
    };
    if (kind === 'search') return run(0, async () => {
      const body = new URLSearchParams({ q: scope.query, format: 'json', language: 'zh-CN' }).toString();
      const data = await readResponse(provider, {
        method: 'POST', signal, body,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body),
          Accept: 'application/json', ...(key && { Authorization: `Bearer ${key}` }) }
      }, ['application/json'], send);
      const results = candidates(data.bytes, key, scope.limit);
      return { batch: remember(batches, { results, revision }), searchedAt: Date.now(), results };
    });
    const pages = await Promise.all(urls.map(async (url, i) => {
      try {
        return await run(i, async () => {
          const data = await readResponse(url, {
            method: 'GET', signal, lookup: pins[i],
            headers: { Accept: 'text/html, text/plain', 'User-Agent': 'L-UP/1.0' }
          }, ['text/html', 'text/plain'], send);
          return { url: url.href, ...pageText(data.bytes, data.type, data.contentType, url.hostname), readAt: Date.now() };
        });
      } catch (error) {
        return { url: url.href, error: error.message };
      }
    }));
    const capture = ticket.capture && policy().revision === revision && externalAllowed(db) && pages.some(page => !page.error);
    if (!capture) return { pages };
    const sources = pages.map(page => page.error ? page : { ...page, sourceId: randomUUID() });
    return { pages: sources, reading: remember(readings, { pages: sources, revision, job: ticket.capture }) };
  }

  function selectExcerpts(job, reading, selections) {
    const batch = typeof reading === 'string' && readings.get(reading);
    if (!batch || batch.job !== job || batch.expires <= Date.now() || batch.revision !== policy().revision) {
      throw new Problem(409, '网页正文预览已过期，请重新确认读取');
    }
    if (!Array.isArray(selections) || !selections.length || selections.length > webLimits.selected) {
      throw new Problem(400, `请选择 1 至 ${webLimits.selected} 个网页段落`);
    }
    const sources = new Map();
    const used = new Set();
    const excerpts = selections.map(selection => {
      fields(selection, '网页摘录选择', ['sourceId', 'paragraph']);
      const { sourceId, paragraph } = selection;
      const page = batch.pages.find(page => page.sourceId && page.sourceId === sourceId);
      if (!page || !Number.isInteger(paragraph) || !page.paragraphs[paragraph - 1]) throw new Problem(400, '所选段落不在本次读取中');
      const id = excerptId(sourceId, paragraph);
      if (used.has(id)) throw new Problem(400, '所选段落重复');
      used.add(id);
      sources.set(sourceId, { id: sourceId, title: page.title, url: page.url, readAt: page.readAt });
      return { id, sourceId, paragraph, ...webExcerpt(page.paragraphs[paragraph - 1],
        page.truncated && paragraph === page.paragraphs.length) };
    });
    return { sources: [...sources.values()], excerpts };
  }

  async function handle(action, method, body) {
    if (!action && method === 'GET') return snapshot();
    if (!action && method === 'PUT') return settings(body);
    if (action === 'preview' && method === 'POST') return preview(body);
    if (['search', 'read'].includes(action) && method === 'POST') return invoke(action, body);
    throw new Problem(405, '请求方法无效');
  }
  return { handle, selectExcerpts };
}
