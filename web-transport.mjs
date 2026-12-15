import { lookup } from 'node:dns/promises';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { Problem, text } from './library.mjs';

const maxBytes = 2 * 1024 * 1024;
const blocked = new BlockList();
// Conservatively exclude special-purpose blocks, including translation and transition ranges.
for (const range of ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
  '2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20']) {
  const [address, prefix] = range.split('/');
  blocked.addSubnet(address, Number(prefix), address.includes(':') ? 'ipv6' : 'ipv4');
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const hostname = url => url.hostname.replace(/^\[|\]$/g, '');
const notPublic = () => new Problem(400, '只允许公开网页，不读取本机、内网或保留地址');

function publicAddress(address, family) {
  const type = family === 4 ? 'ipv4' : 'ipv6';
  if (![4, 6].includes(family) || isIP(address) !== family ||
      (family === 6 && !globalV6.check(address, type)) || blocked.check(address, type)) return false;
  const local = new BlockList();
  for (const entries of Object.values(networkInterfaces())) {
    for (const item of entries ?? []) {
      if (item.family.toLowerCase() === type) local.addAddress(item.address.split('%')[0], type);
    }
  }
  return !local.check(address, type);
}

export function pageUrl(value) {
  const raw = text(value, '网页地址', 2048).trim();
  const authority = /^https:\/\/([^/?#]+)/i.exec(raw)?.[1];
  const url = URL.parse(raw);
  if (!authority || !url || url.protocol !== 'https:' || /[@%]/.test(authority) ||
      /[\\\s\p{Cc}\p{Cf}]/u.test(raw) || url.port || url.username || url.password) {
    throw new Problem(400, '请输入公开 HTTPS 网址，不含账号、密码或非标准端口');
  }
  const name = hostname(url).replace(/\.$/, '');
  const family = isIP(name);
  if (family ? !publicAddress(name, family) :
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name) ||
    /\.(?:localhost|local|internal|lan|onion|arpa)$/.test(name)) throw notPublic();
  if (!family) url.hostname = name;
  url.hash = '';
  if (url.href.length > 4096) throw new Problem(400, '网页地址过长');
  return url;
}

export function searchEndpoint(value) {
  const raw = text(value, 'SearXNG 实例地址', 160).trim();
  const url = URL.parse(raw);
  if (!/^https?:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d{1,5})?\/?$/.test(raw) || !url || url.port === '0') {
    throw new Problem(400, '搜索后端须为本机 127.0.0.1 或 [::1] 的 HTTP(S) 实例根地址');
  }
  return new URL('/search', url).href;
}

async function within(signal, action) {
  signal.throwIfAborted();
  let abort;
  try {
    return await Promise.race([action(), new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    })]);
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
  }
}

export async function pinPage(url, signal, resolve = lookup) {
  const name = hostname(url);
  const family = isIP(name);
  const addresses = family ? [{ address: name, family }] :
    await within(signal, () => resolve(`${name}.`, { all: true, order: 'verbatim' }));
  if (!addresses.length) throw new Problem(502, '找不到网页域名，未读取');
  if (!addresses.every(row => publicAddress(row.address, row.family))) throw notPublic();
  const pinned = addresses[0];
  return (host, options, done) => {
    // Keep the URL hostname for Host, SNI and certificate verification. Never resolve again.
    if (host !== name) return done(new Error('Unexpected host'));
    if (options.all) return done(null, [pinned]);
    done(null, pinned.address, pinned.family);
  };
}

export function openResponse(url, options) {
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? https : http;
    const req = send(url, {
      agent: false, rejectUnauthorized: true, maxHeaderSize: 16 * 1024, ...options
    }, resolve);
    req.once('error', reject);
    req.end(options.body);
  });
}

function sizeCheck() {
  let length = 0;
  return new Transform({
    transform(chunk, _, callback) {
      length += chunk.length;
      if (length > maxBytes) return callback(new Problem(502, '响应超过 2 MiB，未显示'));
      callback(null, chunk);
    }
  });
}

export async function readResponse(url, options, types, send = openResponse) {
  const response = await send(url, options);
  try {
    const { statusCode: status, headers } = response;
    if (status >= 300 && status < 400) throw new Problem(502, '服务要求重定向，未跟随');
    if (status === 401 || status === 403) throw new Problem(502, '访问被拒绝，可能需要认证或权限');
    if (status === 429) throw new Problem(502, '服务限流，请稍后手动重试');
    if (status !== 200) throw new Problem(502, '目标未返回可用内容');
    const contentType = headers['content-type'] ?? '';
    const type = contentType.split(';')[0].trim().toLowerCase();
    if (!types.includes(type)) throw new Problem(502, '响应类型不支持，未显示内容');
    if (Number(headers['content-length']) > maxBytes) throw new Problem(502, '响应超过 2 MiB，未显示');
    const encoding = (headers['content-encoding'] ?? 'identity').trim().toLowerCase();
    const decompress = { gzip: createGunzip, deflate: createInflate, br: createBrotliDecompress };
    if (encoding !== 'identity' && !Object.hasOwn(decompress, encoding)) {
      throw new Problem(502, '响应压缩格式不支持');
    }
    const chunks = [];
    await pipeline(response, sizeCheck(), ...(encoding === 'identity' ? [] : [decompress[encoding](), sizeCheck()]),
      new Writable({ write(chunk, _, callback) { chunks.push(chunk); callback(); } }), { signal: options.signal });
    return { bytes: Buffer.concat(chunks), type, contentType };
  } finally {
    response.destroy();
  }
}
