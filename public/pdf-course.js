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
    <label>${job ? '重新选择 PDF' : '选择本机 PDF'}
      <input type="file" name="pdf" accept=".pdf,application/pdf">
    </label>
    <p data-pdf-status aria-live="polite" hidden></p>
    ${job ? '<button type="button" data-pdf-keep hidden>保留已存摘录</button>' : ''}
    <div class="pdf-pager" data-pdf-pager hidden>
      <button type="button" data-pdf-jump aria-label="上一组 PDF 页" title="上一组 PDF 页">${icon('chevron-left')}</button>
      <label>页号 <input type="number" inputmode="numeric" min="1" value="1" data-pdf-number></label>
      <button type="button" data-pdf-jump aria-label="下一组 PDF 页" title="下一组 PDF 页">${icon('chevron-right')}</button>
    </div>
    <div data-pdf-pages></div>
    <div data-pdf-crop></div>
    <div data-pdf-figure></div>
  </section>`;
}

export function bindPdfPicker(form, job, blocked) {
  const file = form.elements.pdf;
  const status = form.querySelector('[data-pdf-status]');
  const target = form.querySelector('[data-pdf-pages]');
  const keep = form.querySelector('[data-pdf-keep]');
  const pager = form.querySelector('[data-pdf-pager]');
  const [previous, next] = pager.querySelectorAll('button');
  const number = pager.querySelector('input');
  const crop = form.querySelector('[data-pdf-crop]');
  const figurePanel = form.querySelector('[data-pdf-figure]');
  const selected = new Map();
  let source;
  let pages = [];
  let controller;
  let busy = false;
  let first = 1;
  let figure;
  let figurePage;
  let replacing = false;

  const observer = new MutationObserver(() => {
    if (form.isConnected) return;
    controller?.abort();
    observer.disconnect();
  });
  observer.observe(form.closest('#page'), { childList: true });

  function show(text = '') {
    status.textContent = text;
    status.hidden = !text;
  }
  function controls() {
    const evidence = figurePanel.querySelector('textarea');
    const ready = !busy && (!replacing ? Boolean(job) : selected.size > 0) &&
      (!figure || Boolean(evidence?.value.trim()));
    form.querySelectorAll('[value=save], [value=generate]').forEach(button => {
      button.disabled = !ready || (button.value === 'generate' && Boolean(blocked));
    });
    target.querySelectorAll('input').forEach(choice => {
      choice.disabled = busy || (!choice.checked && selected.size >= pdfLimits.selected);
    });
    target.querySelectorAll('button').forEach(button => {
      button.disabled = busy || (!selected.has(Number(button.dataset.pdfView)) && selected.size >= pdfLimits.selected);
    });
    previous.disabled = busy || first === 1;
    next.disabled = busy || pages.at(-1)?.page >= source?.count;
    number.disabled = busy;
  }
  function dirty() {
    form.dispatchEvent(new Event('input'));
  }
  function clearCrop() {
    crop.replaceChildren();
    figurePage = undefined;
  }
  function showFigure(canvas) {
    figurePanel.replaceChildren();
    if (!figure) return;
    figurePanel.innerHTML = `<div class="pdf-tools">
      <strong>课程原图 · ${pageLabel(figure.page)}</strong>
      <button type="button" aria-label="移除图表" title="移除图表">${icon('trash-2')}</button>
    </div><label>图解依据（会随摘录一同预览，确认后发送）
      <textarea maxlength="${pdfLimits.figureEvidence}" rows="3" required></textarea>
    </label>`;
    if (canvas) {
      canvas.className = 'pdf-crop-sample';
      figurePanel.querySelector('label').before(canvas);
    } else {
      const saved = figure;
      const preview = document.createElement('canvas');
      preview.className = 'pdf-crop-sample';
      createImageBitmap(new Blob([Uint8Array.fromBase64(saved.png)], { type: 'image/png' })).then(bitmap => {
        if (saved === figure && form.isConnected) {
          preview.width = bitmap.width;
          preview.height = bitmap.height;
          preview.getContext('2d').drawImage(bitmap, 0, 0);
          figurePanel.querySelector('label').before(preview);
        }
        bitmap.close();
      }).catch(() => {});
    }
    const input = figurePanel.querySelector('textarea');
    input.value = figure.evidence;
    input.oninput = controls;
    figurePanel.querySelector('button').onclick = () => {
      figure = undefined;
      showFigure();
      controls();
      dirty();
    };
  }
  function restore() {
    replacing = false;
    busy = false;
    source = undefined;
    pager.hidden = true;
    clearCrop();
    figure = job?.pdf.figure;
    showFigure();
    target.innerHTML = job ? `<h3>已保存 · ${escape(job.pdf.name)}</h3>${pdfExcerpts(job.pdf.pages)}` : '';
    show();
    controls();
  }
  function summary() {
    const prefix = pages.every(item => !item.text) ? '此处没有可提取文字。PDF 可能是扫描件或只有图片；不做 OCR。' : '';
    show(`${prefix}已选 ${selected.size} / ${pdfLimits.selected} 页 · 当前 ${first}–${pages.at(-1)?.page} / ${source.count} 页`);
  }
  function errorText(error) {
    return error.name === 'PdfReadError' ? error.message : '暂时无法读取本机 PDF';
  }
  async function changePage(start, run = controller) {
    const last = Math.min(start + pdfLimits.batch - 1, source.count);
    busy = true;
    clearCrop();
    controls();
    show(`本机提取中：${start}–${last} 页`);
    try {
      const batch = await source.excerpts(start, last);
      if (run.signal.aborted) return;
      pages = batch;
      first = start;
      number.value = first;
      target.innerHTML = `<h3>${escape(source.name)}</h3><ul class="pdf-pages">${pages.map(item => `
        <li>${item.text ? `
          <label><input type="checkbox" value="${item.page}" ${selected.has(item.page) ? 'checked' : ''}>${pageLabel(item.page)}</label>
          <div class="pdf-tools"><details><summary>查看文字</summary>${excerpt(item)}</details>
          <button type="button" data-pdf-view="${item.page}" title="框选图表：${pageLabel(item.page)}"
            aria-label="框选图表：${pageLabel(item.page)}">${icon('scan')}</button></div>` :
          `<span>${pageLabel(item.page)}</span><small>${item.failed ? '无法提取文字' : '没有可提取文字 · 不做 OCR'}</small>`}</li>`).join('')}</ul>`;
      summary();
      lucide.createIcons();
    } catch (error) {
      if (!run.signal.aborted) show(errorText(error));
    } finally {
      if (!run.signal.aborted) {
        busy = false;
        controls();
      }
    }
  }
  restore();
  file.onchange = async () => {
    controller?.abort();
    pages = [];
    selected.clear();
    clearCrop();
    figure = undefined;
    showFigure();
    target.replaceChildren();
    const chosen = file.files[0];
    if (keep) keep.hidden = !chosen;
    if (!chosen) return restore();
    replacing = true;
    busy = true;
    pager.hidden = true;
    controls();
    const run = controller = new AbortController();
    show('正在读取 PDF 的文字层…');
    try {
      const { openPdf } = await import('./pdf-extract.js');
      const result = await openPdf(chosen, run.signal);
      if (run.signal.aborted || !form.isConnected) return;
      source = result;
      number.max = source.count;
      pager.hidden = source.count <= pdfLimits.batch;
      await changePage(1, run);
    } catch (error) {
      if (!run.signal.aborted && form.isConnected) show(errorText(error));
    }
  };
  previous.onclick = () => changePage(Math.max(1, first - pdfLimits.batch));
  next.onclick = () => changePage(pages.at(-1).page + 1);
  const jump = () => {
    if (busy || number.valueAsNumber === first) return;
    if (number.checkValidity() && Number.isInteger(number.valueAsNumber)) changePage(number.valueAsNumber);
    else number.value = first;
  };
  number.onchange = jump;
  number.onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      jump();
    }
  };
  target.onchange = event => {
    const { value, checked } = event.target;
    const page = Number(value);
    if (checked) selected.set(page, pages.find(item => item.page === page));
    else if (figure?.page === page) {
      event.target.checked = true;
      return show('请先移除本页图表，再取消选择该页。');
    } else selected.delete(page);
    summary();
    controls();
  };
  target.onclick = async event => {
    const button = event.target.closest('[data-pdf-view]');
    if (!button || busy) return;
    const run = controller;
    const page = Number(button.dataset.pdfView);
    clearCrop();
    figurePage = page;
    busy = true;
    controls();
    show(`本机渲染中：${pageLabel(page)}`);
    const canvas = document.createElement('canvas');
    try {
      await source.render(page, canvas);
      if (run.signal.aborted || figurePage !== page) return;
      crop.replaceChildren(figureChooser(page, canvas, (rectangle, image) => {
        const png = image.toDataURL('image/png').split(',')[1];
        if (!png || png.length > Math.ceil(pdfLimits.figureBytes / 3) * 4) return show('选区图片超过 1 MiB，请缩小选区。');
        selected.set(page, pages.find(item => item.page === page));
        target.querySelector(`input[value="${page}"]`).checked = true;
        const evidence = figure?.page === page ? figurePanel.querySelector('textarea').value : '';
        figure = { page, rectangle, png, evidence };
        showFigure(image);
        lucide.createIcons();
        clearCrop();
        controls();
        summary();
        dirty();
        figurePanel.querySelector('textarea').focus();
      }, () => { clearCrop(); button.focus(); }));
      lucide.createIcons();
      crop.scrollIntoView({ block: 'nearest' });
      summary();
    } catch (error) {
      if (!run.signal.aborted) show(errorText(error));
    } finally {
      if (!run.signal.aborted) {
        busy = false;
        controls();
      }
    }
  };
  if (keep) keep.onclick = () => {
    controller?.abort();
    file.value = '';
    keep.hidden = true;
    restore();
    delete form.closest('#generation').dataset.dirty;
    form.querySelector('[role=status]').textContent = '摘录已保存';
  };
  return () => {
    if (busy || (replacing && (!source || !selected.size)) || (!replacing && !job)) return null;
    const evidence = figurePanel.querySelector('textarea')?.value.trim();
    if (figure && !evidence) return null;
    return { name: replacing ? source.name : job.pdf.name,
      pages: replacing ? [...selected.values()] : job.pdf.pages,
      ...(figure && { figure: { ...figure, evidence } }) };
  };
}

function figureChooser(page, canvas, save, close) {
  const panel = document.createElement('section');
  panel.className = 'pdf-crop';
  panel.innerHTML = `<div class="pdf-tools"><h3>框选图表 · ${pageLabel(page)}</h3>
    <button type="button" data-crop-close aria-label="取消框选" title="取消框选">${icon('x')}</button></div>
    <div class="pdf-canvas"><div class="pdf-rectangle" aria-hidden="true"></div></div>
    <div class="pdf-coordinates">${['左侧', '顶部', '宽度', '高度'].map((label, index) =>
      `<label>${label} % <input type="number" min="0" max="100" step="0.1" value="${index < 2 ? 0 : 100}"></label>`).join('')}</div>
    <button type="button" data-crop-save>${icon('crop')}使用选区</button>`;
  const surface = panel.querySelector('.pdf-canvas');
  const overlay = panel.querySelector('.pdf-rectangle');
  const inputs = [...panel.querySelectorAll('input')];
  const apply = panel.querySelector('[data-crop-save]');
  surface.prepend(canvas);
  function bounds() {
    const [x, y, w, h] = inputs.map(input => input.valueAsNumber);
    return inputs.every(input => input.checkValidity()) && w >= 1 && h >= 1 &&
      Math.round((x + w) * 10) <= 1000 && Math.round((y + h) * 10) <= 1000 ? [x, y, w, h] : null;
  }
  function draw() {
    const selection = bounds();
    apply.disabled = !selection;
    overlay.hidden = !selection;
    if (selection) ['left', 'top', 'width', 'height'].forEach((key, i) => { overlay.style[key] = `${selection[i]}%`; });
  }
  let origin;
  const point = event => {
    const rect = surface.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top].map((value, i) =>
      Math.min(1000, Math.max(0, Math.round(value * 1000 / (i ? rect.height : rect.width)))));
  };
  surface.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    origin = point(event);
    surface.setPointerCapture(event.pointerId);
  };
  surface.onpointermove = event => {
    if (!origin || !surface.hasPointerCapture(event.pointerId)) return;
    const [x, y] = point(event);
    [Math.min(x, origin[0]), Math.min(y, origin[1]), Math.abs(x - origin[0]), Math.abs(y - origin[1])]
      .forEach((value, i) => { inputs[i].value = value / 10; });
    draw();
  };
  surface.onpointerup = event => { surface.onpointermove(event); origin = undefined; };
  surface.onpointercancel = () => { origin = undefined; };
  for (const input of inputs) {
    input.oninput = draw;
    input.onkeydown = event => { if (event.key === 'Enter') event.preventDefault(); };
  }
  panel.querySelector('[data-crop-close]').onclick = close;
  apply.onclick = () => {
    const area = bounds();
    if (!area) return;
    const [x, y, w, h] = area.map((percent, i) => Math.round(percent / 100 * (i % 2 ? canvas.height : canvas.width)));
    const image = document.createElement('canvas');
    image.width = Math.min(w, canvas.width - x);
    image.height = Math.min(h, canvas.height - y);
    image.getContext('2d').drawImage(canvas, x, y, image.width, image.height, 0, 0, image.width, image.height);
    save(area.map(value => Math.round(value * 10)), image);
  };
  draw();
  return panel;
}

export function renderPdfFigure(version, refs, source) {
  const figure = source?.figure;
  if (!figure || !refs?.text.includes(figure.page)) return '';
  return `<figure class="pdf-figure">
    <a href="/api/versions/${encodeURIComponent(version)}/pdf-figure" target="_blank" rel="noopener">
      <img src="/api/versions/${encodeURIComponent(version)}/pdf-figure" width="${figure.width}" height="${figure.height}"
        alt="课程原图 · PDF ${pageLabel(figure.page)}">
    </a>
    <figcaption>PDF ${pageLabel(figure.page)} · ${escape(source.name)}</figcaption>
  </figure>`;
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
