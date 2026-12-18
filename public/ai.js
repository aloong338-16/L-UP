import { escape, icon, request } from './shared.js';
import { aiEndpoints } from './ai-endpoints.js';

const names = { general: '通用 AI', search: '搜索 AI' };
const dialog = document.querySelector('#ai-dialog');
const storage = row => row.persist ? 'Windows 用户加密' : '进程暂存';
export const blocked = (data, role) => !data.roles[role]?.ready ?
  `请先配置${names[role]}${data.roles[role] ? '的密钥' : ''}` :
  !data.external ? '已关闭所有外部调用' :
  !data.enabled ? '已关闭 AI 调用' : data.used >= data.daily ? '今日调用已达上限' : '';

export function modal(title, content, action, run) {
  dialog.innerHTML = `<form autocomplete="off">
    <div class="dialog-bar"><h2 id="ai-title">${title}</h2>
      <button type="button" data-dismiss aria-label="关闭" title="关闭">${icon('x')}</button></div>
    <div class="editor">${content}<p role="alert" hidden></p></div>
    <div class="dialog-bar"><button type="button" data-dismiss>取消</button>
      <button class="primary" type="submit">${action}</button></div>
  </form>`;
  const form = dialog.querySelector('form');
  const submit = form.querySelector('[type=submit]');
  const error = form.querySelector('[role=alert]');
  dialog.oncancel = event => { if (dialog.inert) event.preventDefault(); };
  dialog.onclose = () => { if (!dialog.open) dialog.replaceChildren(); };
  form.querySelectorAll('[data-dismiss]').forEach(button => button.onclick = () => dialog.close());
  form.onsubmit = async event => {
    event.preventDefault();
    if (dialog.inert) return;
    dialog.inert = true;
    error.hidden = true;
    submit.textContent = '处理中…';
    try {
      await run(form);
    } catch (reason) {
      error.textContent = reason.status ? reason.message : '无法确认结果，请先刷新核对，未自动重试。';
      error.hidden = false;
      error.scrollIntoView({ block: 'nearest' });
    } finally {
      dialog.inert = false;
      submit.textContent = action;
    }
  };
  lucide.createIcons();
  if (!dialog.open) dialog.showModal();
  return form;
}

function editRole(data, role, done, refresh) {
  const row = data.roles[role];
  const mock = data.simulated;
  const form = modal(`配置${names[role]}`, `
    ${mock ? '<p class="ai-tip">本机模拟 · 仅填虚构密钥，例如 demo-123。</p>' : ''}
    <label>服务商<input name="provider" maxlength="60" required></label>
    <label>API 地址 · /v1 基础地址或完整 Chat Completions 接口
      <input type="url" name="endpoint" placeholder="https://example.com/v1" required maxlength="512"></label>
    <details><summary>自定义模型列表地址</summary>
      <label>同源地址<input type="url" name="modelsEndpoint" placeholder="自动推导 /models" maxlength="512"></label>
    </details>
    <label>API 密钥<input name="key" type="password" autocomplete="new-password" maxlength="2048"
      ${row?.ready ? 'placeholder="留空沿用，换服务商、地址或存储方式须重填"' : 'required'}></label>
    <div class="model-tools">
      <button type="button" class="secondary" id="load-models">${icon('list-restart')}测试连接并拉取模型</button>
      <button type="button" id="manual-model">手动填写</button>
    </div>
    <label id="model-choice">模型<select name="model" required><option value="">请选择模型</option></select></label>
    <label id="model-custom" hidden>模型 ID<input name="custom" maxlength="120" required disabled></label>
    <div class="model-tools">
      <button type="button" class="secondary" id="test-model">${icon('plug')}测试所选模型</button>
      <small id="model-budget"></small>
    </div>
    <p id="model-status" role="status" hidden></p>
    <label class="stage-break"><input name="canSearch" type="checkbox">模型支持检索（自行声明，连接测试不验证）</label>
    ${data.windows ? `<label class="stage-break"><input type="checkbox" name="persist">使用 Windows 当前用户加密保存密钥</label>` : ''}
    <small>${data.windows ? '未勾选时，' : ''}密钥仅在本次服务进程内有效，重启后需重新填写。</small>`,
  '保存配置', async form => {
    const saved = await request(`/api/ai/${role}`, { ...draft(), revision: data.revision });
    form.elements.key.value = '';
    dialog.close();
    done(saved, `${names[role]}配置已保存`);
  });
  const values = row ?? (mock ? {
    provider: `模拟${names[role]}`,
    endpoint: `https://${role}.example.invalid/v1`
  } : {});
  const el = form.elements;
  const status = form.querySelector('#model-status');
  const budget = form.querySelector('#model-budget');
  const load = form.querySelector('#load-models');
  const test = form.querySelector('#test-model');
  const manual = form.querySelector('#manual-model');
  for (const field of ['provider', 'endpoint']) el[field].value = values[field] ?? '';
  if (row) {
    el.model.add(new Option(row.model, row.model, true, true));
    if (row.modelsEndpoint !== aiEndpoints(row.endpoint).models) {
      el.modelsEndpoint.value = row.modelsEndpoint;
      form.querySelector('details').open = true;
    }
  }
  el.canSearch.checked = Boolean(row?.canSearch);
  if (data.windows) el.persist.checked = row?.persist ?? true;
  function draft(listing = false) {
    return {
      provider: el.provider.value.trim(), endpoint: el.endpoint.value.trim(),
      modelsEndpoint: el.modelsEndpoint.value.trim(), key: el.key.value.trim(),
      ...(!listing && { model: el.model.disabled ? el.custom.value.trim() : el.model.value,
        persist: Boolean(el.persist?.checked), canSearch: el.canSearch.checked })
    };
  }
  function show(message, failed = false) {
    status.hidden = !message;
    status.textContent = message;
    status.classList.toggle('warning', failed);
  }
  function updateBudget(current) {
    load.disabled = test.disabled = !current.external || !current.enabled || current.used >= current.daily || current.revision !== data.revision;
    budget.textContent = current.revision !== data.revision ? '配置已变更，请重新打开' :
      !current.external ? '已关闭所有外部调用' :
      !current.enabled ? '请先在「调用与限额」允许调用' :
      current.used >= current.daily ? '今日调用已达上限' : `各计 1 次，今日剩余 ${current.daily - current.used} 次`;
  }
  updateBudget(data);
  function manualMode(on) {
    form.querySelector('#model-choice').hidden = el.model.disabled = on;
    form.querySelector('#model-custom').hidden = el.custom.disabled = !on;
    manual.textContent = on ? '从列表选择' : '手动填写';
    show('');
  }
  manual.onclick = () => manualMode(!el.model.disabled);
  form.oninput = ({ target }) => {
    if (['provider', 'endpoint', 'modelsEndpoint', 'key'].includes(target.name)) {
      el.model.replaceChildren(new Option('请选择模型', ''));
      el.custom.value = '';
    }
    show('');
    form.querySelector('[role=alert]').hidden = true;
  };
  async function probe(listing) {
    const config = draft(listing);
    for (const field of [el.provider, el.endpoint, el.modelsEndpoint, el.key]) {
      if (!field.reportValidity()) return;
    }
    if (!listing && !form.reportValidity()) return;
    const paths = aiEndpoints(config.endpoint);
    const target = listing ? config.modelsEndpoint || paths.models : paths.chat;
    const scope = listing ? '只使用该角色密钥读取模型列表' : `使用该角色密钥测试 ${config.model}，发送「${data.probe}」`;
    if (!window.confirm(`${config.provider}\n${target}\n${scope}。计 1 次。\n${mock ? '仅本机模拟。' : '可能产生费用。'}确认发送？`)) return;
    dialog.inert = true;
    show(listing ? '正在拉取模型…' : '正在测试模型…');
    try {
      const result = await request(`/api/ai/${role}/${listing ? 'models' : 'test'}`, {
        id: crypto.randomUUID(), revision: data.revision, confirm: true, draft: config
      }, 'POST', 25000);
      if (listing) {
        const previous = draft().model;
        el.model.replaceChildren(new Option('请选择模型', ''), ...result.models.map(id => new Option(id, id)));
        if (result.models.includes(previous)) el.model.value = previous;
        manualMode(false);
        show(`已读取 ${result.models.length} 个模型。请选中模型后测试回复。`);
      } else show(`${config.model} · ${result.message}`);
    } catch (error) {
      show(error.status ? error.message : '结果未知，请核对调用记录。', true);
    } finally {
      try { updateBudget(await request('/api/ai')); }
      catch { budget.textContent = '请刷新核对用量'; }
      dialog.inert = false;
      status.scrollIntoView({ block: 'nearest' });
    }
  }
  load.onclick = () => probe(true);
  test.onclick = () => probe(false);
  dialog.addEventListener('close', refresh, { once: true });
}

function editPolicy(data, done) {
  modal('调用与限额', `
    <label class="stage-break"><input name="enabled" type="checkbox" ${data.enabled ? 'checked' : ''}>允许 AI 调用</label>
    <label class="stage-break"><input name="review" type="checkbox" ${data.review ? 'checked' : ''}>主动开启逐题点评</label>
    <label>每日上限（次）<input name="daily" required type="number" min="0" max="1000" value="${data.daily}"></label>
    <small>开启后，提交客观题或完成本地编程判题会按题请求通用 AI；相同作答指纹会复用已存意见。两个角色合计。拉取列表、测试模型、讲解、批改、生成大纲或章节各计 1 次，失败或超时也计次。设为 0 即暂停。更改设置不清空已用次数。</small>`,
  '保存限额', async form => {
    const saved = await request('/api/ai/policy', { revision: data.revision,
      enabled: form.elements.enabled.checked, review: form.elements.review.checked,
      daily: form.elements.daily.valueAsNumber });
    dialog.close();
    done(saved, '调用设置已保存');
  });
}

function call(data, role, lesson, refresh) {
  const row = data.roles[role];
  const explain = lesson !== undefined;
  const title = explain ? 'AI 讲解' : '测试连接';
  const reason = blocked(data, role);
  if (reason) {
    modal(title, `<p>${reason}，本地学习不受影响。</p>`, '前往 AI 设置', () => {
      dialog.close();
      refresh();
    });
    return;
  }
  const form = modal(`${names[role]} · ${title}`, `
    <strong>${escape(row.provider)} · ${escape(row.model)}</strong>
    <small class="recipient">${escape(aiEndpoints(row.endpoint).chat)}</small>
    ${explain ? `<label>发送片段（最多 2000 字）<textarea rows="5" name="input" required maxlength="2000"></textarea></label>
      <small>讲解指令：${escape(data.instruction)}</small>` : `<p>测试内容：${data.probe}</p>`}
    <p class="ai-tip">${data.simulated ? '仅本机模拟，不向外发送。' : '将以该角色密钥认证，发送模型名及上述内容，可能产生费用。'}
      不发送学习记录，不启用检索。计 1 次，今日剩余 ${data.daily - data.used} 次。</p>
    <div role="status" hidden></div>`, '确认发送', async form => {
    const input = form.elements.input;
    const submit = form.querySelector('[type=submit]');
    const result = form.querySelector('[role=status]');
    submit.disabled = true;
    try {
      const response = await request(`/api/ai/${role}/${explain ? 'explain' : 'test'}`, {
        id: crypto.randomUUID(), revision: data.revision, confirm: true, ...(explain && { input: input.value })
      }, 'POST', 25000);
      result.textContent = `${response.message}\n${response.tokens === null ? '服务未报告用量' : `${response.tokens} tokens`}`;
      result.hidden = false;
      if (input) input.readOnly = true;
      result.scrollIntoView({ block: 'nearest' });
    } finally {
      submit.hidden = true;
      form.querySelector('.dialog-bar:last-child button').textContent = '关闭';
      form.querySelector('.ai-tip').hidden = true;
      if (refresh) await refresh();
    }
  });
  if (explain) form.elements.input.value = [...lesson].slice(0, 2000).join('');
}

export async function explainLesson(text, navigate) {
  modal('AI 讲解', '正在核对调用设置…', '关闭', () => dialog.close()).querySelector('[type=submit]').hidden = true;
  const loading = dialog.firstElementChild;
  try {
    const data = await request('/api/ai');
    if (loading.isConnected && dialog.open) call(data, 'general', text,
      blocked(data, 'general') ? () => navigate('ai/') : null);
  } catch {
    if (loading.isConnected) loading.querySelector('.editor').textContent = '无法读取 AI 设置，请检查本地服务。';
  }
}

function roleSection(data, role) {
  const row = data.roles[role];
  const general = role === 'general';
  const disabled = blocked(data, role) ? 'disabled' : '';
  return `<section class="ai-role" data-role="${role}">
    <div class="heading"><h3>${icon(general ? 'messages-square' : 'search')}${names[role]}
      <small>${general ? '启用必填' : '可选'}</small></h3>
      <div class="route-tools">
        <button data-op="edit">${icon(row ? 'pencil' : 'plus')}${row ? '编辑' : '配置'}</button>
        ${row ? `<button data-op="remove" title="移除配置" aria-label="移除${names[role]}">${icon('trash-2')}</button>` : ''}
      </div>
    </div>
    ${row ? `<strong>${escape(row.provider)} · ${escape(row.model)}</strong>
      <small class="recipient">${escape(row.endpoint)}</small>
      <small>${row.ready ? `密钥已设置 · ${storage(row)}` : '需重新填写密钥'} · ${row.canSearch ? '声明支持检索，未验证' : '未声明检索能力'}</small>
      <div class="ai-actions"><button class="secondary" data-op="test" ${disabled}>${icon('plug')}测试连接</button>
        ${general ? `<button class="primary" data-op="explain" ${disabled}>${icon('message-circle-question')}试用讲解</button>` : ''}</div>`
      : `<small>${general ? '未配置 · 讲解无需检索能力' : '未配置 · 不影响通用 AI 讲解'}</small>`}
  </section>`;
}

function history(events) {
  const status = { ok: '成功', failed: '失败', unknown: '结果未知' };
  const actions = { models: '拉取模型', test: '测试连接', explain: '讲解', feedback: '逐题点评', diagnosis: '生成诊断题',
    outline: '生成大纲', chapter: '生成章节', 'pdf-chapter': '生成 PDF 资料课', 'web-chapter': '生成联网资料课' };
  return events.length ? `<ul>${events.map(event => `<li>
    <time>${new Date(event.started).toLocaleString('zh-CN', { hour12: false })}</time>
    <span>${names[event.role]} · ${actions[event.action]}</span>
    <span>${escape(event.provider)}${event.model ? ` · ${escape(event.model)}` : ''}</span>
    <span>${event.action === 'models' ? '列表查询' : event.tokens === null ? '用量未知' : `${event.tokens} tokens`}</span>
    <strong class="${event.status === 'ok' ? 'review' : 'warning'}">${status[event.status]}</strong>
  </li>`).join('')}</ul>` : '<small>暂无调用记录</small>';
}

export function renderAI(page, data, notice = '') {
  document.title = 'L-UP · AI 设置';
  const missing = !data.roles.general?.ready;
  const state = !data.external ? '已关闭所有外部调用' :
    missing ? '请补充通用 AI 配置' : blocked(data, 'general') || '通用 AI 已就绪';
  page.innerHTML = `<div id="ai">
    <div class="heading"><h1>AI 设置</h1>
      <button class="secondary" data-go="web/settings">${icon('globe')}联网取材设置</button></div>
    <div class="notice" role="status">${icon('shield-check')}${notice ? `${escape(notice)}。` : ''}${state}，本地学习不受影响。</div>
    <div class="ai-layout">
      <div><h2>模型服务</h2>${roleSection(data, 'general')}${roleSection(data, 'search')}</div>
      <section class="quota">
        <div class="heading"><h2>调用与限额</h2><button class="route-tools" data-op="policy">${icon('sliders-horizontal')}调整</button></div>
        <div class="heading"><strong>${!data.external ? '总许可已关闭' : data.enabled ? '已允许调用' : '已关闭调用'}</strong><small>今日已用</small></div>
        <div class="meter"><span>两角色共享</span><b>${data.used} <small>/ ${data.daily} 次</small></b></div>
        <progress aria-label="今日调用" max="${data.daily || 1}" value="${data.used}"></progress>
        <small>本机零点重置。拉取模型、测试连接、讲解、批改、生成大纲或章节各计 1 次；相同作答指纹复用已存意见，不重复计次。这是本地请求上限，不是服务商余额。</small>
      </section>
    </div>
    <section class="ai-history"><div class="heading"><h2>最近调用</h2><small>最多 10 条</small></div>
      ${history(data.recent)}</section>
  </div>`;
  const root = page.querySelector('#ai');
  const done = (saved, message) => {
    if (root.isConnected) renderAI(page, saved, message);
  };
  const refresh = async () => {
    try { done(await request('/api/ai')); }
    catch { root.querySelector('.notice').textContent = '记录刷新失败，请重新打开 AI 设置核对。'; }
  };
  root.onclick = event => {
    const button = event.target.closest('[data-op]');
    if (!button) return;
    const role = button.closest('[data-role]')?.dataset.role;
    switch (button.dataset.op) {
      case 'policy': return editPolicy(data, done);
      case 'edit': return editRole(data, role, done, refresh);
      case 'remove': return modal(`移除${names[role]}`, '将移除此角色的配置与密钥，保留调用记录。', '确认移除', async () => {
        const saved = await request(`/api/ai/${role}`, { revision: data.revision }, 'DELETE');
        dialog.close();
        done(saved, '配置已移除');
      });
      case 'test': return call(data, role, undefined, refresh);
      case 'explain': return call(data, role, '', refresh);
    }
  };
  lucide.createIcons();
}
