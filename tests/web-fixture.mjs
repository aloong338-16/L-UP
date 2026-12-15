import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';

export const endpoint = 'http://127.0.0.1:8888';
export const htmlUrl = 'https://fractions.example.invalid/equal-parts';
export const plainUrl = 'https://plain.example.invalid/notes';
export const publicIp = '93.184.216.34';
const html = readFileSync(new URL('./fixtures/m08-fractions.html', import.meta.url));
const zip = gzipSync(Buffer.alloc(2 * 1024 * 1024 + 1, 97));

function reply(content, type = 'text/plain; charset=utf-8', statusCode = 200, headers = {}) {
  return Object.assign(Readable.from([Buffer.from(content)]), {
    statusCode, headers: { 'content-type': type, ...headers }
  });
}

export function webFixture() {
  const calls = [];
  const lookups = [];
  const pins = [];
  return { calls, lookups, pins, transport: {
    async lookup(host, options) {
      lookups.push({ host, options });
      const publicRow = { address: publicIp, family: 4 };
      if (host.startsWith('missing.')) return [];
      if (host.startsWith('mixed.')) return [publicRow, { address: 'fc00::1', family: 6 }];
      return [publicRow];
    },
    async send(url, options) {
      if (url.hostname === '127.0.0.1' || url.hostname === '[::1]') {
        const form = new URLSearchParams(options.body);
        const query = form.get('q');
        calls.push({ kind: 'search', url: url.href, method: options.method, query,
          form: Object.fromEntries(form), headers: options.headers });
        if (query === '超时') throw new DOMException('Mock search timeout', 'TimeoutError');
        if (query === '权限') return reply('synthetic permissions failure', 'text/plain', 403);
        if (query === '限流') return reply('synthetic limit', 'text/plain', 429);
        if (query === '格式') return reply('not JSON', 'application/json');
        if (query === '重定向') return reply('', 'text/plain', 302, { location: 'http://127.0.0.1:1337/' });
        const token = options.headers.Authorization?.slice(7);
        return reply(JSON.stringify({ results: query === '空结果' ? [] : [
          { title: '<b>等份与分数</b>', url: `${htmlUrl}#start`, content: '<b>搜索摘要，不是网页正文</b>' },
          { title: '重复网址', url: `${htmlUrl}#end` },
          { title: '不安全的候选', url: 'https://127.0.0.1/secret' },
          { title: '分数速记', url: plainUrl, content: '&lt;img src=x onerror=alert(1)&gt;' },
          ...(token ? [{ title: `回显 ${token}`, url: 'https://extra.example.invalid/', content: token },
            { title: '不展示此 URL', url: `https://extra.example.invalid/?echo=${encodeURIComponent(token)}` }] : [])
        ] }), 'application/json');
      }
      calls.push({ kind: 'read', url: url.href, method: options.method, headers: options.headers });
      await new Promise((resolve, reject) => options.lookup(url.hostname, { all: true }, (error, address) => {
        if (error) reject(error);
        else { pins.push(address); resolve(); }
      }));
      if (url.pathname === '/redirect') return reply('', 'text/plain', 302, { location: 'https://unapproved.example.invalid/' });
      if (url.pathname === '/timeout') throw new DOMException('Mock page timeout', 'TimeoutError');
      if (url.pathname === '/large') return reply(zip, 'text/plain', 200, { 'content-encoding': 'gzip' });
      if (url.pathname === '/length') return reply('large', 'text/plain', 200, { 'content-length': '2100000' });
      if (url.pathname === '/binary') return reply('not HTML', 'application/pdf');
      if (url.pathname === '/login') return reply('needs login', 'text/plain', 401);
      if (url.pathname === '/signin') return reply('<main><h1>Sign in</h1><form><input type=password></form></main>', 'text/html');
      if (url.pathname === '/dynamic') return reply('<main><script>dynamic only</script></main>', 'text/html');
      if (url.pathname === '/truncated') return reply('等份'.repeat(6500));
      if (url.pathname === '/encoded') return reply(gzipSync(html), 'text/html', 200, { 'content-encoding': 'gzip' });
      if (url.hostname === 'fractions.example.invalid') return reply(html, 'text/html; charset=utf-8');
      return reply('合成纯文本：分母表示平均分成的份数。\n分子表示取用的份数。');
    }
  } };
}
