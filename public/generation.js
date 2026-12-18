import { escape, icon, request } from './shared.js';
import { blocked, modal } from './ai.js';
import { aiEndpoints } from './ai-endpoints.js';
import { bindPdfPicker, pdfExcerpts, pdfPicker } from './pdf-course.js';
import { renderWeb } from './web.js';
import { savedWebExcerpts } from './web-course.js';

const jobsUrl = '/api/generations';
const path = job => `generate/${job?.id ?? ''}`;
const mode = job => job?.web ? '联网资料课' : job?.pdf ? 'PDF 资料课' : job?.custom ? '定制课程' : '通用课程';
const state = job => job.version ? '已发布' : job.busy ? '生成中' :
  job.web ? '网页资料' : job.outline ? '待生成章节' : job.custom && !job.custom.results ? '待诊断' : '待生成大纲';
const needs = [
  ['goal', '学习目标', '例如：能用分数解决配料换算', 300],
  ['experience', '已有经验', '例如：没学过分数，或已会约分通分', 300],
  ['time', '可投入时间', '例如：每次 20 分钟', 100],
  ['conditions', '学习条件', '例如：只有纸笔，或无特殊条件', 300]
];
const steps = ['先修概念', '基本理解', '简单应用'];
const actionFor = job => job.web ? 'web-chapter' : job.pdf ? 'pdf-chapter' :
  job.outline ? 'chapter' : job.custom && !job.custom.questions ? 'diagnosis' : 'outline';

function savedStatus(job) {
  if (!job || job.busy || job.version) return '';
  if (job.pdf) return '摘录已保存';
  if (job.web) return job.web.excerpts.length ? '摘录已保存' : '待选择摘录';
  if (job.outline) return '大纲已保存';
  if (job.custom?.questions) return job.custom.answers.some(choice => choice !== null) ? '作答已保存' : '诊断题已保存';
  return job.custom ? '需求已保存' : '主题已保存';
}

function needSummary(values, keys) {
  return `<dl class="need-summary">${needs.filter(([key]) => !keys || keys.includes(key))
    .map(([key, label]) => `<dt>${label}</dt><dd>${escape(values[key])}</dd>`).join('')}</dl>`;
}

function resultList(results) {
  return `<ul class="diagnosis-results">${results.map(({ skill, result }) =>
    `<li><span>${escape(skill)}</span><strong>${escape(result)}</strong></li>`).join('')}</ul>`;
}

function confirmGeneration(job, ai, navigate) {
  const action = actionFor(job);
  const chapter = action.endsWith('chapter');
  const row = ai.roles.general;
  const label = job.web ? '联网资料课' : job.pdf ? 'PDF 资料课' :
    chapter ? '生成章节与题目' : action === 'diagnosis' ? '生成诊断题' : '生成大纲';
  const details = !job.custom || action === 'diagnosis' ? '' : chapter ?
    needSummary(job.custom.needs, ['goal', 'time', 'conditions']) :
    `${needSummary(job.custom.needs)}<h3>本次诊断摘要</h3>${resultList(job.custom.results)}`;
  modal(`通用 AI · ${label}`, `
    <strong>${escape(row.provider)} · ${escape(row.model)}</strong>
    <small class="recipient">${escape(aiEndpoints(row.endpoint).chat)}</small>
    <p>主题：${escape(job.topic)} · ${job.depth}</p>
    ${chapter && !job.pdf && !job.web ? `<p>课程名：${escape(job.outline.title)}</p>
      <p>仅生成：${escape(job.outline.chapters[job.selected])}</p>` : ''}
    ${job.web ? `<h3>本次发送的摘录 · ${job.web.excerpts.length} 段</h3>${savedWebExcerpts(job.web, true)}` :
      job.pdf ? `<h3>本次发送的摘录 · ${job.pdf.pages.length} 页</h3>${pdfExcerpts(job.pdf.pages, true)}
        ${job.pdf.figure ? `<h3>本次发送的图解依据 · 第 ${job.pdf.figure.page} 页</h3>
          <pre>${escape(job.pdf.figure.evidence)}</pre>` : ''}` : details}
    <p class="ai-tip">${ai.simulated ? '仅本机模拟，不向外发送。' : '使用通用 AI 密钥认证，可能产生费用。'}
    ${job.web ? '只发送模型名、主题、深度、所列摘录编号和文字，以及固定生成指令。不发送网页地址、标题、读取时间、搜索词、未选文字或学习记录。' :
      job.pdf ? '只发送模型名、主题、深度、所列页号与摘录、摘录编号和截断标记、所列图解文字，以及固定生成指令。不发送原 PDF、图表图片、选框坐标、文件名、未选文字或学习记录。' :
      `发送模型名、以上内容和固定的${label}指令，不发送作答选项或学习记录。`}不启用检索。
    本次计 1 次，今日剩余 ${ai.daily - ai.used} 次。${chapter ? '校验通过后发布为独立新版本。' : ''}</p>`,
  '确认发送', async form => {
    let notice = '';
    try {
      await request(`/api/ai/general/${action}`, {
        confirm: true, id: crypto.randomUUID(), revision: ai.revision, job: job.id, jobRevision: job.revision
      }, 'POST', 85000);
    } catch (error) {
      notice = error.status && error.status !== 500 ? error.message :
        { revision: job.revision, message: '未能确认发送结果，请先核对用量，未自动重试。' };
    }
    form.closest('dialog').close();
    // Re-read the durable step even when the browser missed a successful response.
    await navigate(path(job), false, notice);
  });
}

function outlineEditor(form, job) {
  const list = form.querySelector('ol');
  const add = form.querySelector('[data-add]');
  const control = (op, glyph, title, disabled) =>
    `<button type="button" data-edit="${op}" title="${title}" aria-label="${title}" ${disabled ? 'disabled' : ''}>${icon(glyph)}</button>`;
  function redraw() {
    const n = list.children.length;
    add.disabled = n >= 12;
    [...list.children].forEach((item, i) => {
      const label = `第 ${i + 1} 章`;
      item.querySelector('span').textContent = label;
      item.querySelector('[name=chapter]').setAttribute('aria-label', label);
      if (job.custom) item.querySelector('[name=selected]').setAttribute('aria-label', `从${label}开始`);
      item.querySelector('.route-tools').innerHTML =
        control('up', 'arrow-up', '上移', !i) + control('down', 'arrow-down', '下移', i === n - 1) +
        control('remove', 'x', '删除章节', n === 1);
    });
    lucide.createIcons();
  }
  function append(value, selected) {
    const item = document.createElement('li');
    item.innerHTML = `<label title="${job.custom ? '设为学习起点' : '选择生成章节'}"><input type="radio" name="selected" ${selected ? 'checked' : ''}><span></span></label>
      <input name="chapter" required maxlength="100"><div class="route-tools"></div>`;
    item.querySelector('[name=chapter]').value = value;
    list.append(item);
    return item;
  }
  job.outline.chapters.forEach((name, i) => append(name, i === job.selected));
  redraw();
  add.onclick = () => {
    const item = append('', false);
    redraw();
    item.querySelector('[name=chapter]').focus();
    form.dispatchEvent(new Event('input'));
  };
  list.onclick = event => {
    const button = event.target.closest('[data-edit]');
    if (!button) return;
    const item = button.closest('li');
    const op = button.dataset.edit;
    if (op === 'remove') item.remove();
    else if (op === 'up') item.after(item.previousElementSibling);
    else item.before(item.nextElementSibling);
    if (!list.querySelector(':checked')) list.querySelector('[name=selected]').checked = true;
    redraw();
    form.dispatchEvent(new Event('input'));
  };
  return () => ({
    outline: { title: form.elements.title.value, chapters: [...list.querySelectorAll('[name=chapter]')].map(el => el.value) },
    selected: [...list.children].indexOf(list.querySelector(':checked').closest('li'))
  });
}

function needFields(values = {}) {
  return `<section class="needs"><h3>学习需求</h3>${needs.map(([key, label, hint, limit]) =>
    `<label>${label}<textarea name="${key}" required rows="2" maxlength="${limit}" placeholder="${hint}">${escape(values[key] ?? '')}</textarea></label>`
  ).join('')}</section>`;
}

function diagnosisFields({ questions, answers }) {
  return questions.map(({ prompt, options }, i) => `<fieldset class="diagnosis-question">
    <legend><small>${i + 1} / 3 · ${steps[i]}</small>${escape(prompt)}</legend>
    ${[...options, '不确定'].map((value, index) => {
      const choice = index === options.length ? -1 : index;
      return `<label><input type="radio" name="diagnosis-${i}" value="${choice}"
        ${answers[i] === choice ? 'checked' : ''}>${escape(value)}</label>`;
    }).join('')}
  </fieldset>`).join('');
}

function resultPanel(custom) {
  const review = custom.results.filter(item => item.result !== '答对').length;
  return `<section class="diagnosis-summary" data-result>
    <h3>本次起点评估</h3>
    <p>${review ? `有 ${review} 项待复核或不确定，建议优先补齐相关基础。` : '本次三项均答对，可以从目标应用开始。'} 结果仅作本次选课参考。</p>
    ${resultList(custom.results)}
  </section>`;
}

function taskFields(job, reason, customNew, pdfNew) {
  const heading = job ? `<h2>${escape(job.topic)} · ${job.depth}</h2>` :
    `<h2>${pdfNew ? '新建 PDF 资料课' : `新建${customNew ? '定制' : '通用'}课程`}</h2>`;
  if (job?.busy) return `${heading}<p>生成中，请稍后刷新。若服务中断，提交后最多等待 90 秒再核对。</p>
    <button class="secondary" data-go="${path(job)}" type="button">${icon('refresh-cw')}刷新任务</button>`;
  const custom = job?.custom;
  const summary = custom?.questions ? `<details class="custom-review">
    <summary>已保存的学习需求${custom.results && job.outline ? '与诊断' : ''}</summary>
    ${needSummary(custom.needs)}${custom.results && job.outline ? resultPanel(custom) : ''}
  </details>` : '';
  if (job?.version) return `${heading}
    <div class="notice">${icon('circle-check')}已发布到课程库</div>
    ${summary}
    <h3>${escape(job.outline.title)}</h3><small>版本 ${job.version}</small>
    <ol class="published">${job.outline.chapters.map((name, i) => `<li>${escape(name)}
      ${i === job.selected ? '<strong>已生成</strong>' : '<small>仅大纲</small>'}</li>`).join('')}</ol>
    <div class="ai-actions">
      <button type="button" class="primary" data-course="${job.version}">${icon('book-open')}打开课程</button>
      <button class="secondary" type="submit">${icon('copy-plus')}${job.pdf || job.web ? '复制资料任务建新版' : custom ? '复制定制任务建新版' : '复制大纲建新版'}</button>
    </div>`;
  if (job?.web) return `${heading}
    ${job.web.excerpts.length ? `<h3>已保存的网页摘录</h3>${savedWebExcerpts(job.web)}` : ''}
    ${reason ? `<p class="ai-tip">${reason}。<button type="button" data-go="ai/">前往 AI 设置 ${icon('arrow-right')}</button></p>` : ''}
    <div class="ai-actions">
      <button class="primary" type="submit" value="generate" ${reason || !job.web.excerpts.length ? 'disabled' : ''}>${icon('sparkles')}预览发送并生成</button>
      <button type="button" data-discard title="删除任务" aria-label="删除任务">${icon('trash-2')}</button>
    </div>`;
  const sourceChoice = !job && !customNew && !pdfNew;
  const diagnostic = custom?.questions && !job.outline;
  const fields = !job ? `<div class="pair">
    <label>主题<input name="topic" placeholder="例如：分数入门" required maxlength="100"></label>
    <label>期望深度<select name="depth"><option>入门</option><option>进阶</option><option>深入</option></select></label>
    </div>${customNew ? needFields() : pdfNew ? pdfPicker() : `<fieldset class="generation-source">
      <legend>建课资料</legend>
      <label><input type="radio" name="material" value="none" checked>不查网页</label>
      <label><input type="radio" name="material" value="web">使用网页资料</label>
    </fieldset>`}` : job.pdf ? pdfPicker(job) : diagnostic ? `
    ${summary}
    ${custom.results ? resultPanel(custom) : ''}
    <details class="diagnosis-form" ${custom.results ? '' : 'open'}>
      <summary>${custom.results ? '查看或修改作答' : '诊断题 · 3 道单选'}</summary>
      ${diagnosisFields(custom)}
      <button class="secondary" type="submit" value="save">${icon('save')}保存作答</button>
    </details>` : !job.outline ? (custom ? needFields(custom.needs) : '') : `
    ${summary}
    <label>课程名称<input name="title" required maxlength="100" value="${escape(job.outline.title)}"></label>
    <div class="heading"><h3>${custom ? '学习顺序与起点' : '课程大纲 · 选择一章生成'}</h3>
      <button data-add type="button">${icon('plus')}添加章节</button></div><ol class="outline"></ol>
    ${custom ? '<small class="start-point"></small>' : ''}`;
  const canOffer = !diagnostic || custom.results;
  const label = pdfNew || job?.pdf ? '预览发送并生成' : job?.outline ? (custom ? '生成起点章节与题目' : '生成本章与题目') :
    diagnostic ? '生成定制大纲' : customNew || custom ? '生成诊断题' : '生成大纲';
  const saveLabel = pdfNew || job?.pdf ? '摘录' : job?.outline ? '大纲' : customNew || custom ? '需求' : '主题';
  return `${heading}${fields}
    <div ${sourceChoice ? 'data-local-actions' : ''}>
      ${canOffer && reason ? `<p class="ai-tip">${reason}。<button type="button" data-go="ai/">前往 AI 设置 ${icon('arrow-right')}</button></p>` : ''}
      <div class="ai-actions">
      ${canOffer ? `<button class="primary" type="submit" value="generate" ${reason ? 'disabled' : ''}>
        ${icon('sparkles')}${label}</button>` : ''}
      ${!job || job.outline || (custom && !custom.questions) ?
        `<button class="secondary" type="submit" value="save">${icon('save')}保存${saveLabel}</button>` : ''}
      ${job ? `<button type="button" data-discard title="删除任务" aria-label="删除任务">${icon('trash-2')}</button>` : ''}
      </div>
    </div>
    ${sourceChoice ? `<div class="ai-actions" data-web-actions hidden>
      <button class="primary" type="submit" value="web">${icon('globe')}开始取材</button>
    </div>` : ''}`;
}

export function renderGeneration(page, jobs, id, ai, navigate, notice = '', web) {
  document.title = 'L-UP · AI 建课';
  const customNew = id === 'custom';
  const pdfNew = id === 'pdf';
  const job = jobs.find(item => item.id === id);
  const message = typeof notice === 'string' ? notice : notice.revision === job?.revision && notice.message;
  const problem = message || job?.error || (id && !job && !customNew && !pdfNew ? '任务已删除，请重新选择。' : '');
  const reason = blocked(ai, 'general');
  page.innerHTML = `<div id="generation">
    <div class="heading"><h1>AI 建课</h1>
      <small>${ai.simulated ? '本机模拟' : '通用 AI'} · 今日已用 ${ai.used} / ${ai.daily} 次</small></div>
    <div class="route-layout">
      <div class="generation-sidebar">
        <div class="route-list generation-modes">
          <button data-go="generate/" aria-pressed="${!job && !customNew && !pdfNew}">${icon('book-open')}新建通用课程</button>
          <button data-go="generate/custom" aria-pressed="${customNew}">${icon('list-checks')}新建定制课程</button>
          <button data-go="generate/pdf" aria-pressed="${pdfNew}">${icon('file-text')}新建 PDF 资料课</button>
        </div>
        ${jobs.length ? `<div class="route-list generation-tasks" aria-label="已保存的任务" role="group">
          ${jobs.map(item => `<button data-go="${path(item)}" aria-pressed="${item === job}">
            <strong>${escape(item.outline?.title ?? item.topic)}</strong>
            <small>${mode(item)} · ${item.depth} · ${state(item)}${item.version ? ` · ${item.version.slice(0, 8)}` : ''}</small>
          </button>`).join('')}
        </div>` : ''}
      </div>
      <div class="generation-work">
        <form class="editor" autocomplete="off">
          <p role="alert" ${problem ? '' : 'hidden'}>${escape(problem)}</p>
          ${taskFields(job, reason, customNew, pdfNew)}
          <small role="status">${savedStatus(job)}</small>
        </form>
        ${web ? `<details class="generation-web" ${job.web.excerpts.length ? '' : 'open'}>
          <summary>${job.web.excerpts.length ? '重选网页资料' : '选择网页资料'}</summary><div data-web-picker></div>
        </details>` : ''}
      </div>
    </div>
  </div>`;
  const root = page.querySelector('#generation');
  const form = root.querySelector('form');
  const readPdf = form.elements.pdf && bindPdfPicker(form, job, reason);
  const error = form.querySelector('[role=alert]');
  const material = form.elements.material;
  function showMaterial() {
    if (!material) return;
    const enabled = material.value === 'web';
    form.querySelector('[data-web-actions]').hidden = !enabled;
    form.querySelector('[data-local-actions]').hidden = enabled;
  }
  showMaterial();
  if (web) renderWeb(root.querySelector('[data-web-picker]'), web, false, '', {
    job: id, async selectExcerpts(selection) {
      form.inert = true;
      try {
        await request(`${jobsUrl}/${id}`, { revision: job.revision, web: selection });
        if (root.isConnected) await navigate(path(job));
      } finally { form.inert = false; }
    }
  });
  const readOutline = form.querySelector('.outline') && outlineEditor(form, job);
  const start = form.querySelector('.start-point');
  function showStart() {
    if (!start) return;
    const { outline, selected } = readOutline();
    start.textContent = `学习起点：第 ${selected + 1} 章${outline.chapters[selected] ? ` · ${outline.chapters[selected]}` : ''}`;
  }
  showStart();
  const readNeeds = () => Object.fromEntries(needs.map(([key]) => [key, form.elements[key].value]));
  const diagnostic = form.querySelector('.diagnosis-form');
  form.oninput = () => {
    showMaterial();
    root.dataset.dirty = '';
    form.querySelector('[role=status]').textContent = '修改未保存';
    showStart();
    if (diagnostic) {
      const generate = form.querySelector('[value=generate]');
      if (generate) generate.disabled = true;
      const result = form.querySelector('[data-result]');
      if (result) result.hidden = true;
    }
  };
  async function update(run, generate = false) {
    if (form.inert) return;
    form.inert = true;
    try {
      const saved = await run();
      if (!root.isConnected) return;
      delete root.dataset.dirty;
      const refreshed = await navigate(path(saved));
      if (!generate || !refreshed || blocked(refreshed.ai, 'general')) return;
      const current = refreshed.jobs.find(item => item.id === saved.id);
      if (current?.revision === saved.revision && !current.busy && !current.version) {
        confirmGeneration(current, refreshed.ai, navigate);
      }
    } catch (reason) {
      error.textContent = reason.status ? reason.message : '保存结果未知，请刷新任务核对。';
      error.hidden = false;
      error.scrollIntoView({ block: 'center' });
    } finally {
      form.inert = false;
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    if (job?.busy) return;
    const pdf = readPdf ? readPdf() : null;
    if (readPdf && !pdf) return;
    update(() => {
      if (!job && material?.value === 'web') return request(jobsUrl, {
        topic: form.elements.topic.value, depth: form.elements.depth.value, web: true
      }, 'POST');
      if (!job) return request(jobsUrl, { topic: form.elements.topic.value, depth: form.elements.depth.value,
        ...(customNew && { needs: readNeeds() }), ...(pdf && { pdf }) }, 'POST');
      if (job.version) return request(jobsUrl, { from: id, revision: job.revision }, 'POST');
      if (!root.hasAttribute('data-dirty')) return job;
      const change = pdf ? { pdf } : readOutline ? readOutline() : diagnostic ?
        { answers: steps.map((_, i) => {
          const choice = form.elements[`diagnosis-${i}`].value;
          return choice === '' ? null : Number(choice);
        }) } : { needs: readNeeds() };
      return request(`${jobsUrl}/${id}`, { revision: job.revision, ...change });
    }, event.submitter?.value === 'generate');
  };
  const discard = form.querySelector('[data-discard]');
  if (discard) discard.onclick = () => {
    if (!window.confirm('永久删除这个未发布的任务及其内容？已发布课程和学习记录不受影响。')) return;
    update(async () => {
      await request(`${jobsUrl}/${id}`, { revision: job.revision }, 'DELETE');
    });
  };
}
