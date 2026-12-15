import { escape, icon } from './shared.js';
import { webParagraphs } from './web-scope.js';

const readTime = value => new Date(value).toLocaleString('zh-CN', { hour12: false });

export function savedWebExcerpts(web, outbound = false) {
  return `<div class="web-excerpts">${web.excerpts.map(item => {
    const source = web.sources.find(source => source.id === item.sourceId);
    return `<details ${outbound ? 'open' : ''}>
      <summary>${outbound ? `摘录 ${escape(item.id)}` : `${escape(source.title)} · 第 ${item.paragraph} 段`}</summary>
      ${!outbound ? `<small>${escape(source.url)} · 读取于 ${readTime(source.readAt)}</small>` : ''}
      <p>${escape(item.text)}</p>${item.truncated ? '<small>摘录已截断</small>' : ''}
    </details>`;
  }).join('')}</div>`;
}

export function webCitations(ids, refs) {
  return `<span class="web-citations">${ids.map(id => {
    const number = refs.excerpts.findIndex(item => item.id === id) + 1;
    return `<button type="button" data-web-cite="${number}" aria-label="查看网页引用 ${number}" title="查看网页引用 ${number}">[${number}]</button>`;
  }).join('')}</span>`;
}

export function webCitedText(value, groups, refs, tag = 'p') {
  if (!refs) return `<${tag}>${escape(value)}</${tag}>`;
  return webParagraphs(value).map((paragraph, i) =>
    `<div class="web-cited"><${tag}>${escape(paragraph)}</${tag}>${webCitations(groups[i], refs)}</div>`
  ).join('');
}

export function renderWebSources(refs, excerpts = []) {
  if (!refs) return '';
  return `<section class="web-sources" aria-label="网页资料与引用">
    <h3>${icon('link')}网页资料与引用</h3>
    <p>编号只表示引用范围，不能证明讲解或答案正确。</p>
    ${refs.excerpts.map(({ id, sourceId, paragraph }, i) => {
      const source = refs.sources.find(item => item.id === sourceId);
      const excerpt = excerpts.find(item => item.id === id);
      return `<details id="web-citation-${i + 1}">
        <summary>[${i + 1}] ${escape(source.title)} · 第 ${paragraph} 段</summary>
        <div><small>读取于 ${readTime(source.readAt)}</small>
        <a href="${escape(source.url)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${icon('external-link')}<span>${escape(source.url)}</span></a>
        ${excerpt ? `<p>${escape(excerpt.text)}</p>${excerpt.truncated ? '<small>摘录已截断</small>' : ''}` :
          '<small>此库无摘录快照，可从原网页核对。</small>'}</div>
      </details>`;
    }).join('')}
  </section>`;
}
