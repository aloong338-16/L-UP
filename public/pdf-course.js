import { escape, icon } from './shared.js';
import { pdfLimits, pdfSections } from './pdf-scope.js';

const pageLabel = page => `第 ${page} 页`;
const excerpt = ({ text, truncated }) => `<pre>${escape(text)}</pre>
  ${truncated ? `<small>仅为页首摘录，已截断至 ${pdfLimits.excerpt} 字以内</small>` : ''}`;

export function pdfExcerpts(pages, open = false) {
  return `<div class="pdf-excerpts">${pages.map(item => `<details ${open ? 'open' : ''}>
    <summary>PDF ${pageLabel(item.page)}</summary>${excerpt(item)}</details>`).join('')}</div>`;
}

export function pdfPicker(job) {
  return `<section class="pdf-picker">
    <label>${job ? '重新选择 PDF' : '选择本机 PDF'} · 最大 16 MiB、${pdfLimits.pages} 页
      <input type="file" name="pdf" accept=".pdf,application/pdf">
    </label>
    <small>原件只在此页面提取文字，不上传。本机任务只保存文件名和已选摘录。</small>
    <p data-pdf-status aria-live="polite" hidden></p>
    ${job ? '<button type="button" data-pdf-keep hidden>保留已存摘录</button>' : ''}
    <div data-pdf-pages></div>
  </section>`;
}

export function bindPdfPicker(form, job, blocked) {
  const file = form.elements.pdf;
  const status = form.querySelector('[data-pdf-status]');
  const target = form.querySelector('[data-pdf-pages]');
  const keep = form.querySelector('[data-pdf-keep]');
  let pages;
  let controller;
  let name;
  let selected = new Set();
  function show(text = '') {
    status.textContent = text;
    status.hidden = !text;
  }
  function controls(ready) {
    form.querySelectorAll('[value=save], [value=generate]').forEach(button => {
      button.disabled = !ready || (button.value === 'generate' && Boolean(blocked));
    });
  }
  function restore() {
    target.innerHTML = job ? `<h3>已保存 · ${escape(job.pdf.name)}</h3>${pdfExcerpts(job.pdf.pages)}` : '';
    controls(Boolean(job));
    show();
  }
  function render() {
    const choices = [...target.querySelectorAll('input')];
    for (const choice of choices) choice.disabled = !choice.checked && selected.size >= pdfLimits.selected;
    show(`已选 ${selected.size} / ${pdfLimits.selected} 页 · 页号自文件第一页起计`);
    controls(Boolean(selected.size));
  }
  restore();
  file.onchange = async () => {
    controller?.abort();
    pages = null;
    selected = new Set();
    target.replaceChildren();
    const chosen = file.files[0];
    if (keep) keep.hidden = !chosen;
    if (!chosen) return restore();
    controls(false);
    const run = controller = new AbortController();
    const observer = new MutationObserver(() => { if (!form.isConnected) run.abort(); });
    observer.observe(form.closest('#page'), { childList: true });
    show('正在读取 PDF 的文字层…');
    try {
      const { extractPdf } = await import('./pdf-extract.js');
      const result = await extractPdf(chosen, text => { if (!run.signal.aborted) show(text); }, run.signal);
      if (run.signal.aborted || !form.isConnected) return;
      ({ pages, name } = result);
      if (!pages.some(item => item.text)) {
        return show('没有可提取文字。此 PDF 可能是扫描件或只有图片；不做 OCR，请换用有文字层的 PDF。');
      }
      target.innerHTML = `<h3>${escape(name)}</h3><ul class="pdf-pages">${pages.map(item => `
        <li>${item.text ? `
          <label><input type="checkbox" value="${item.page}">${pageLabel(item.page)}</label>
          <details><summary>查看文字</summary>${excerpt(item)}</details>` :
          `<span>${pageLabel(item.page)}</span><small>${item.failed ? '无法提取文字' : '没有可提取文字 · 不做 OCR'}</small>`}</li>`).join('')}</ul>`;
      render();
    } catch (error) {
      if (!run.signal.aborted && form.isConnected) show(error.name === 'PdfReadError' ? error.message : '暂时无法加载本机 PDF 提取工具');
    } finally {
      observer.disconnect();
    }
  };
  target.onchange = event => {
    const { value, checked } = event.target;
    if (checked) selected.add(Number(value));
    else selected.delete(Number(value));
    render();
  };
  if (keep) keep.onclick = () => {
    controller?.abort();
    file.value = '';
    keep.hidden = true;
    restore();
    delete form.closest('#generation').dataset.dirty;
    form.querySelector('[role=status]').textContent = '摘录已保存';
  };
  return () => !file.files.length ? job?.pdf : selected.size ? {
    name, pages: pages.filter(item => selected.has(item.page))
  } : null;
}

export function renderPdfSources(refs, source) {
  if (!refs) return '';
  const pages = new Set(Object.values(refs).flat());
  return `<section class="pdf-sources" aria-label="PDF 资料与引用">
    <h3>${icon('file-text')}PDF 资料与引用</h3>
    <small>${source ? `${escape(source.name)} · 页号自文件第一页起计` : '离线包保留页号；核对时请打开原 PDF，从文件第一页起计。'}</small>
    <dl>${Object.entries(pdfSections).map(([key, label]) =>
      `<dt>${label}</dt><dd>${refs[key].map(pageLabel).join('、')}</dd>`).join('')}</dl>
    ${source ? pdfExcerpts(source.pages.filter(item => pages.has(item.page))) : ''}
    <small>页号只说明引用位置，内容、答案和解析仍需对照原文核查。</small>
  </section>`;
}
