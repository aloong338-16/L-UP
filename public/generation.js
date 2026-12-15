import { escape, icon, request } from './shared.js';
import { blocked, modal } from './ai.js';
import { aiEndpoints } from './ai-endpoints.js';

const jobsUrl = '/api/generations';
const path = job => `generate/${job?.id ?? ''}`;
const state = job => job.version ? '已发布' : job.busy ? '生成中' :
  job.outline ? '待生成章节' : '待生成大纲';

function confirmGeneration(job, ai, navigate) {
  const chapter = Boolean(job.outline);
  const row = ai.roles.general;
  const label = chapter ? '生成章节与题目' : '生成大纲';
  modal(`通用 AI · ${label}`, `
    <strong>${escape(row.provider)} · ${escape(row.model)}</strong>
    <small class="recipient">${escape(aiEndpoints(row.endpoint).chat)}</small>
    <p>主题：${escape(job.topic)} · ${job.depth}</p>
    ${chapter ? `<p>课程名：${escape(job.outline.title)}</p>
      <p>仅生成：${escape(job.outline.chapters[job.selected])}</p>` : ''}
    <p class="ai-tip">${ai.simulated ? '仅本机模拟，不向外发送。' : '使用通用 AI 密钥认证，可能产生费用。'}
    发送模型名、以上内容和固定的${label}指令，不发送学习记录，不启用检索。
    本次计 1 次，今日剩余 ${ai.daily - ai.used} 次。${chapter ? '校验通过后发布为独立新版本。' : ''}</p>`,
  '确认发送', async form => {
    const action = chapter ? 'chapter' : 'outline';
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
      item.querySelector('.route-tools').innerHTML =
        control('up', 'arrow-up', '上移', !i) + control('down', 'arrow-down', '下移', i === n - 1) +
        control('remove', 'x', '删除章节', n === 1);
    });
    lucide.createIcons();
  }
  function append(value, selected) {
    const item = document.createElement('li');
    item.innerHTML = `<label><input type="radio" name="selected" ${selected ? 'checked' : ''}><span></span></label>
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

function taskFields(job, reason) {
  const heading = job ? `<h2>${escape(job.topic)} · ${job.depth}</h2>` : '<h2>新建通用课程</h2>';
  if (job?.busy) return `${heading}<p>生成中，请稍后刷新。若服务中断，提交后最多等待 90 秒再核对。</p>
    <button class="secondary" data-go="${path(job)}" type="button">${icon('refresh-cw')}刷新任务</button>`;
  if (job?.version) return `${heading}
    <div class="notice">${icon('circle-check')}已发布到课程库</div>
    <h3>${escape(job.outline.title)}</h3><small>版本 ${job.version}</small>
    <ol class="published">${job.outline.chapters.map((name, i) => `<li>${escape(name)}
      ${i === job.selected ? '<strong>已生成</strong>' : '<small>仅大纲</small>'}</li>`).join('')}</ol>
    <div class="ai-actions">
      <button type="button" class="primary" data-course="${job.version}">${icon('book-open')}打开课程</button>
      <button class="secondary" type="submit">${icon('copy-plus')}复制大纲建新版</button>
    </div>`;
  const fields = !job ? `<div class="pair">
    <label>主题<input name="topic" placeholder="例如：分数入门" required maxlength="100"></label>
    <label>期望深度<select name="depth"><option>入门</option><option>进阶</option><option>深入</option></select></label>
    </div>` : !job.outline ? '' : `
    <label>课程名称<input name="title" required maxlength="100" value="${escape(job.outline.title)}"></label>
    <div class="heading"><h3>课程大纲 · 选择一章生成</h3>
      <button data-add type="button">${icon('plus')}添加章节</button></div><ol class="outline"></ol>`;
  return `${heading}${fields}
    ${reason ? `<p class="ai-tip">${reason}。<button type="button" data-go="ai/">前往 AI 设置 ${icon('arrow-right')}</button></p>` : ''}
    <div class="ai-actions">
      <button class="primary" type="submit" value="generate" ${reason ? 'disabled' : ''}>
        ${icon('sparkles')}${job?.outline ? '生成本章与题目' : '生成大纲'}</button>
      ${!job || job.outline ? `<button class="secondary" type="submit" value="save">${icon('save')}保存${job ? '大纲' : '主题'}</button>` : ''}
      ${job ? `<button type="button" data-discard title="删除任务" aria-label="删除任务">${icon('trash-2')}</button>` : ''}
    </div>`;
}

export function renderGeneration(page, jobs, id, ai, navigate, notice = '') {
  document.title = 'L-UP · AI 建课';
  const job = jobs.find(item => item.id === id);
  const message = typeof notice === 'string' ? notice : notice.revision === job?.revision && notice.message;
  const problem = message || job?.error || (id && !job ? '任务已删除，请重新选择。' : '');
  page.innerHTML = `<div id="generation">
    <div class="heading"><h1>AI 建课</h1>
      <small>${ai.simulated ? '本机模拟' : '通用 AI'} · 今日已用 ${ai.used} / ${ai.daily} 次</small></div>
    <div class="route-layout">
      <div class="route-list">
        <button data-go="generate/" aria-pressed="${!job}">${icon('plus')}新建任务</button>
        ${jobs.map(item => `<button data-go="${path(item)}" aria-pressed="${item === job}">
          <strong>${escape(item.outline?.title ?? item.topic)}</strong>
          <small>${item.depth} · ${state(item)}${item.version ? ` · ${item.version.slice(0, 8)}` : ''}</small>
        </button>`).join('')}
      </div>
      <form class="editor" autocomplete="off">
        <p role="alert" ${problem ? '' : 'hidden'}>${escape(problem)}</p>
        ${taskFields(job, blocked(ai, 'general'))}
        <small role="status">${job && !job.busy && !job.version ? (job.outline ? '大纲已保存' : '主题已保存') : ''}</small>
      </form>
    </div>
  </div>`;
  const root = page.querySelector('#generation');
  const form = root.querySelector('form');
  const error = form.querySelector('[role=alert]');
  const readOutline = form.querySelector('.outline') && outlineEditor(form, job);
  form.oninput = () => {
    root.dataset.dirty = '';
    form.querySelector('[role=status]').textContent = '修改未保存';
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
    update(() => {
      if (!job) return request(jobsUrl, { topic: form.elements.topic.value, depth: form.elements.depth.value }, 'POST');
      if (job.version) return request(jobsUrl, { from: id, revision: job.revision }, 'POST');
      if (!root.hasAttribute('data-dirty')) return job;
      return request(`${jobsUrl}/${id}`, { revision: job.revision, ...readOutline() });
    }, event.submitter?.value === 'generate');
  };
  const discard = form.querySelector('[data-discard]');
  if (discard) discard.onclick = () => {
    if (!window.confirm('永久删除这个未发布的任务和大纲？已发布课程和学习记录不受影响。')) return;
    update(async () => {
      await request(`${jobsUrl}/${id}`, { revision: job.revision }, 'DELETE');
    });
  };
}
