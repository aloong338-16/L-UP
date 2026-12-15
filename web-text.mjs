import { parse, parseFragment } from 'parse5';
import { Problem } from './library.mjs';

const ignored = new Set(['aside', 'audio', 'button', 'canvas', 'dialog', 'footer', 'form', 'head',
  'iframe', 'img', 'nav', 'noscript', 'object', 'script', 'select', 'style', 'svg', 'template', 'video']);
const blocks = new Set(['address', 'article', 'blockquote', 'br', 'dd', 'div', 'dl', 'dt', 'h1', 'h2', 'h3',
  'h4', 'h5', 'h6', 'hr', 'li', 'main', 'ol', 'p', 'pre', 'section', 'table', 'td', 'th', 'tr', 'ul']);
const attr = (node, name) => node.attrs?.find(item => item.name === name)?.value;
const hidden = node => ignored.has(node.tagName) || attr(node, 'hidden') !== undefined ||
  attr(node, 'aria-hidden') === 'true' ||
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(attr(node, 'style') ?? '');

function clean(value) {
  return value.replace(/[\p{Cf}\x00-\x08\x0e-\x1f\x7f-\x9f]/gu, '').replace(/\s+/gu, ' ').trim();
}

function first(root, match, skip = hidden) {
  const pending = [root];
  while (pending.length) {
    const node = pending.pop();
    if (skip(node)) continue;
    if (match(node)) return node;
    const children = node.childNodes ?? [];
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
  }
}

function collect(lines, max) {
  const paragraphs = [];
  let used = 0;
  for (const candidate of lines) {
    const line = clean(candidate);
    if (!line) continue;
    let clipped = '';
    for (const char of line) {
      if (used === max) {
        if (clipped) paragraphs.push(clipped);
        return { paragraphs, truncated: true };
      }
      clipped += char;
      used++;
    }
    paragraphs.push(clipped);
  }
  return { paragraphs, truncated: false };
}

function* htmlLines(root) {
  const pending = [root];
  let parts = [];
  function flush() {
    const line = parts.join('');
    parts = [];
    return line;
  }
  while (pending.length) {
    const node = pending.pop();
    if (node === null) { if (parts.length) yield flush(); continue; }
    if (hidden(node)) continue;
    if (node.nodeName === '#text') parts.push(node.value);
    if (blocks.has(node.tagName)) {
      if (parts.length) yield flush();
      pending.push(null);
    }
    const children = node.childNodes ?? [];
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
  }
  if (parts.length) yield flush();
}

export function snippet(value, max) {
  if (typeof value !== 'string') return '';
  return collect(htmlLines(parseFragment(value.slice(0, 8192))), max).paragraphs.join(' ');
}

export function pageText(bytes, type, contentType, fallbackTitle) {
  const charset = /;\s*charset\s*=\s*["']?([a-z0-9_-]+)/i.exec(contentType)?.[1] ??
    (type === 'text/html' ? /<meta\b[^>]*\bcharset\s*=\s*["']?([a-z0-9_-]+)/i.exec(bytes.subarray(0, 1024).toString('latin1'))?.[1] : null);
  let decoded;
  try {
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' :
      bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' :
      bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 'utf-8' : charset || 'utf-8';
    decoded = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new Problem(502, '网页文字编码无法识别，未显示正文');
  }
  const max = 12000;
  let title = fallbackTitle;
  let result;
  if (type === 'text/html') {
    const doc = parse(decoded);
    const body = first(doc, node => node.tagName === 'body', () => false);
    const section = first(body, node => ['main', 'article'].includes(node.tagName)) ?? body;
    if (first(section, node => node.tagName === 'input' && attr(node, 'type')?.toLowerCase() === 'password',
      node => node.tagName !== 'form' && hidden(node))) {
      throw new Problem(502, '网页包含登录表单，未读取登录内容');
    }
    const heading = first(section, node => node.tagName === 'h1');
    const field = heading ?? first(doc, node => node.tagName === 'title', () => false);
    if (field) title = collect(htmlLines(field), 200).paragraphs.join(' ') || title;
    result = collect(htmlLines(section), max);
    if (heading && result.paragraphs[0] === title) result.paragraphs.shift();
  } else {
    const lines = (function* () {
      for (const match of decoded.matchAll(/[^\r\n]+/g)) yield match[0];
    })();
    result = collect(lines, max);
  }
  if (!result.paragraphs.length) throw new Problem(502, '没有可提取的静态正文；网页可能需要登录或动态加载');
  return { title, ...result };
}
