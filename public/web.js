import { escape, icon, request } from './shared.js';
import { webExcerpt, webLimits } from './web-scope.js';

const dialog = document.querySelector('#web-dialog');
const post = (path, body) => request(`/api/web/${path}`, body, 'POST', 18000);
const time = value => new Date(value).toLocaleString('zh-CN', { hour12: false });
const disabled = value => value ? 'disabled' : '';

function confirmScope(preview, proceed) {
  const search = preview.kind === 'search';
  const title = search ? '确认搜索' : '确认读取';
  dialog.innerHTML = `<form>
    <div class="dialog-bar"><h2 id="web-title">${title}</h2>
      <button type="button" data-dismiss aria-label="关闭" title="关闭">${icon('x')}</button></div>
    <div class="editor">
      <h3>接收方与发送范围</h3>
      ${search ? `<dl class="web-scope">
        <dt>搜索后端</dt><dd>${escape(preview.endpoint)}</dd>
        <dt>关键词</dt><dd>${escape(preview.query)}</dd>
        <dt>语言</dt><dd>${escape(preview.language)}</dd>
        <dt>最多展示</dt><dd>${preview.limit} 条</dd>
      </dl><p>关键词可能由 SearXNG 转交上游引擎。${preview.auth ? '令牌仅随本机后端请求用于认证。' : ''}</p>` :
        `<ol class="web-targets">${preview.urls.map(url => `<li>${escape(url)}</li>`).join('')}</ol>
          <p>请求包含上方网址的路径及查询参数；域名需解析。不会发送 Cookie、令牌或学习记录，也不会跟随重定向。</p>`}
      <p class="ai-tip">本次最多计 ${preview.count} ${search ? '次搜索' : '页读取'}，今日剩余 ${preview.remaining}。已发请求即使失败也计次；不调用 AI。</p>
    </div>
    <div class="dialog-bar"><button type="button" data-dismiss autofocus>取消</button>
      <button class="primary" type="submit">${icon(search ? 'search' : 'file-text')}${title}</button></div>
  </form>`;
  dialog.querySelectorAll('[data-dismiss]').forEach(button => { button.onclick = () => dialog.close(); });
  dialog.querySelector('form').onsubmit = event => {
    event.preventDefault();
    if (!dialog.open) return;
    dialog.close();
    proceed();
  };
  dialog.onclose = () => { if (!dialog.open) dialog.replaceChildren(); };
  lucide.createIcons();
  dialog.showModal();
}

function activity(data) {
  const status = { ok: '成功', failed: '失败', unknown: '结果未知' };
  return `<dl class="web-usage">
    <div><dt>今日搜索</dt><dd>${data.searched} <small>/ ${data.dailySearch} 次</small></dd></div>
    <div><dt>今日读取</dt><dd>${data.read} <small>/ ${data.dailyRead} 页</small></dd></div>
    <div><dt>本工具模型调用</dt><dd>0 <small>次</small></dd></div>
  </dl>
  ${data.recent.length ? `<details class="web-activity"><summary>最近用量</summary><ul>${data.recent.map(event =>
    `<li><time>${time(event.started)}</time><span>${event.kind === 'search' ? '搜索' : '读取'}</span>
      <strong>${status[event.status]}</strong></li>`).join('')}</ul></details>` : ''}`;
}

function results(data) {
  return `<div class="heading"><h2>搜索结果</h2><small>检索于 ${time(data.searchedAt)}</small></div>
    ${data.results.length ? `<form id="web-selection">
      <ul class="web-results">${data.results.map((entry, i) =>
        `<li><label><input name="result" type="checkbox" value="${i}">
          <span><strong>${escape(entry.title)}</strong><small>${escape(entry.domain)}</small></span></label>
          <p class="web-address">${escape(entry.url)}</p>
          <p class="web-summary">${escape(entry.summary || '无搜索摘要')}</p></li>`).join('')}</ul>
      <div class="web-actions"><button class="primary" type="submit" disabled>${icon('file-text')}预览读取</button>
        <small id="web-selected" aria-live="polite">已选 0 / 3 页</small></div></form>` :
    '<p class="notice">没有可用结果。可更换关键词或指定网址。</p>'}`;
}

function previews(data) {
  return `<h2>网页正文预览</h2><ul class="web-results web-pages">${data.pages.map(page =>
    `<li>${page.error ? `<strong>读取失败</strong><p class="web-address">${escape(page.url)}</p>
      <p class="web-error">${escape(page.error)}</p>` :
    `<article><h3>${escape(page.title)}</h3><p class="web-address">${escape(page.url)}</p>
      <small>读取于 ${time(page.readAt)}${page.truncated ? ' · 正文已截断（最多 12,000 字）' : ''}</small>
      <div class="web-paragraphs">${page.paragraphs.map((line, i) => {
        if (!page.sourceId) return `<p>${escape(line)}</p>`;
        const excerpt = webExcerpt(line, page.truncated && i === page.paragraphs.length - 1);
        return `<label class="web-excerpt-choice">
          <input type="checkbox" data-source="${page.sourceId}" value="${i + 1}" aria-label="${escape(page.title)} · 第 ${i + 1} 段">
          <span><small>第 ${i + 1} 段${excerpt.truncated ? ' · 摘录已截断' : ''}</small>${escape(excerpt.text)}</span>
        </label>`;
      }).join('')}</div>
    </article>`}</li>`).join('')}</ul>`;
}

export function renderWeb(page, initial, settings, notice = '', { job, selectExcerpts } = {}) {
  let data = initial;
  let busy = false;
  const title = settings ? '联网取材设置' : '联网取材';
  if (!selectExcerpts) document.title = `L-UP · ${title}`;
  page.innerHTML = `<div id="web" ${selectExcerpts ? 'class="web-embedded"' : ''}>
    <div class="heading web-heading">${selectExcerpts ? '<h3>网页取材</h3>' : `<h1>${title}</h1>`}<div class="web-actions">
      ${settings ? `<button class="secondary" data-go="ai/">${icon('arrow-left')}AI 设置</button>
        <button class="secondary" data-go="web/">${icon('globe')}联网取材</button>` :
        `<button class="secondary" data-go="web/settings">${icon('settings-2')}取材设置</button>`}
    </div></div>
    ${data.simulated ? `<p class="notice">${icon('flask-conical')}隔离验收库 · 搜索与网页均为模拟</p>` : ''}
    <p id="web-status" role="status" hidden></p><p id="web-error" class="web-error" role="alert" hidden></p>
    <div class="web-layout"><div class="web-main"></div>
      ${selectExcerpts ? '<small class="web-job-usage"></small>' : `<aside class="web-meter" aria-label="本机用量">${activity(data)}</aside>`}</div></div>`;
  const root = page.querySelector('#web');
  const find = selector => root.querySelector(selector);
  const announce = (selector, message) => {
    const output = find(selector);
    output.textContent = message;
    output.hidden = !message;
  };
  const main = find('.web-main');
  const permit = () => !data.external ? '已关闭所有外部调用' : !data.enabled ? '已关闭联网取材' : '';
  const updateUsage = () => {
    const meter = find('.web-meter');
    if (meter) meter.innerHTML = activity(data);
    const jobUsage = find('.web-job-usage');
    if (jobUsage) jobUsage.textContent = `今日搜索 ${data.searched} / ${data.dailySearch} 次 · 读取 ${data.read} / ${data.dailyRead} 页`;
  };
  updateUsage();
  const refresh = async () => {
    const next = await request('/api/web');
    if (data.revision !== next.revision) {
      announce('#web-error', '联网配置已变更，请重新打开联网取材页面');
      // Keep the old revision so the user cannot act on the stale form.
      return;
    }
    data = next;
    updateUsage();
  };
  const setBusy = value => {
    busy = value;
    main.inert = value;
    main.setAttribute('aria-busy', String(value));
  };
  const send = async (body, show) => {
    if (busy) return;
    setBusy(true);
    announce('#web-error', '');
    try {
      const preview = await post('preview', { revision: data.revision, ...body,
        ...(selectExcerpts && body.kind === 'read' && { capture: job }) });
      if (!root.isConnected) return;
      confirmScope(preview, async () => {
        setBusy(true);
        announce('#web-status', preview.kind === 'search' ? '正在搜索…' : '正在读取…');
        try {
          const result = await post(preview.kind, { id: preview.id, confirm: true });
          if (root.isConnected) show(result);
          announce('#web-status', preview.kind === 'search' ? '搜索已结束' : '读取已结束');
        } catch (error) {
          announce('#web-status', '');
          announce('#web-error', error.message);
        } finally {
          try { await refresh(); }
          catch { announce('#web-status', '本机用量刷新失败，请重新打开页面核对。'); }
          setBusy(false);
        }
      });
    } catch (error) {
      announce('#web-error', error.message);
    } finally {
      setBusy(false);
    }
  };
  announce('#web-status', notice);

  if (settings) {
    main.innerHTML = `<form id="web-settings" class="web-settings" autocomplete="off">
      <fieldset><legend>许可与限额</legend>
        <div class="web-fields">
          <div class="web-permissions">
            <label class="web-check"><input type="checkbox" name="external" ${data.external ? 'checked' : ''}>允许外部调用（含 AI）</label>
            <label class="web-check"><input type="checkbox" name="enabled" ${data.enabled ? 'checked' : ''}>允许联网取材</label>
          </div>
          <div class="web-limits">
            <label class="web-field">每日搜索（次）<input name="dailySearch" required type="number" min="0" max="1000" value="${data.dailySearch}"></label>
            <label class="web-field">每日读取（页）<input name="dailyRead" required type="number" min="0" max="1000" value="${data.dailyRead}"></label>
          </div>
          <small>每日按本机时间重置。测试搜索也计次，保存设置不发送请求。</small>
        </div>
      </fieldset>
      <fieldset><legend>搜索工具 · SearXNG</legend>
        <div class="web-fields">
          <label class="web-field">本机实例地址<input name="endpoint" value="${escape(data.endpoint)}" placeholder="http://127.0.0.1:8888"></label>
          <div class="web-field-group">
            <label class="web-field">访问令牌（可选）<input name="token" type="password" maxlength="2048" autocomplete="new-password" aria-describedby="web-token-status"></label>
            <small id="web-token-status">${data.hasToken ? (data.ready ? '已配置令牌。更换接收方不会沿用。' : '令牌已失效，请重新填写或移除。') : '未配置令牌'}</small>
          </div>
          <label class="web-check" ${data.windows ? '' : 'hidden'}><input name="persist" type="checkbox" ${data.persist ? 'checked' : ''}>用 Windows 凭据保护保存</label>
          ${data.hasToken ? '<label class="web-check"><input name="clearToken" type="checkbox">移除已配置令牌</label>' : ''}
        </div>
      </fieldset>
      <div class="web-actions"><button class="primary" type="submit">${icon('save')}保存设置</button></div>
    </form>
    <form id="web-test" class="web-test"><h2>测试搜索</h2>
      <div class="web-test-fields">
        <label class="web-field">示例关键词<input name="query" required maxlength="160" value="${escape(data.probe)}"></label>
        <button class="secondary" type="submit" ${disabled(permit() || !data.ready)}>${icon('plug')}预览测试搜索</button>
      </div>
    </form><section id="web-results" class="web-output" hidden></section>`;
    find('#web-settings').onsubmit = async event => {
      event.preventDefault();
      if (busy) return;
      const form = event.currentTarget.elements;
      setBusy(true);
      announce('#web-error', '');
      try {
        const updated = await request('/api/web', { revision: data.revision, external: form.external.checked,
          enabled: form.enabled.checked, dailySearch: form.dailySearch.valueAsNumber, dailyRead: form.dailyRead.valueAsNumber,
          endpoint: form.endpoint.value.trim(), token: form.token.value, persist: form.persist.checked,
          clearToken: Boolean(form.clearToken?.checked) });
        if (root.isConnected) renderWeb(page, updated, true, '联网取材设置已保存');
      } catch (error) {
        announce('#web-error', error.message);
      } finally { setBusy(false); }
    };
    find('#web-test').onsubmit = event => {
      event.preventDefault();
      send({ kind: 'search', query: event.currentTarget.elements.query.value, limit: 6 }, result => showResults(result, false));
    };
  } else {
    main.innerHTML = `<div class="web-modes" role="group" aria-label="取材方式">
      <button type="button" data-mode="search">${icon('search')}关键词搜索</button>
      <button type="button" data-mode="url">${icon('link')}指定网址</button>
    </div>
    <form id="web-search" class="web-search">
      <div class="web-inputs"><label class="web-field">关键词<input name="query" required maxlength="160"></label>
      <label class="web-field">预览条数<input name="limit" type="number" required min="1" max="10" value="6"></label></div>
      <div class="web-actions">
        <button class="primary" type="submit" ${disabled(permit() || !data.ready)}>${icon('search')}预览搜索</button>
        ${!data.ready ? '<small>未配置搜索后端</small>' : ''}
      </div>
    </form>
    <form id="web-url" class="web-search">
      <label class="web-field">公开 HTTPS 网址<input name="url" type="url" required maxlength="2048" placeholder="https://…"></label>
      <div class="web-actions"><button class="primary" type="submit" ${disabled(permit())}>${icon('file-text')}预览读取</button></div>
    </form>
    <section id="web-results" class="web-output" hidden></section>
    <section id="web-pages" class="web-output" hidden></section>`;
    const mode = name => {
      find('#web-search').hidden = name !== 'search';
      find('#web-url').hidden = name !== 'url';
      find('#web-results').hidden = name !== 'search' || !find('#web-results').firstElementChild;
      find('#web-pages').hidden = true;
      announce('#web-error', '');
      announce('#web-status', permit() || '');
      root.querySelectorAll('[data-mode]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.mode === name)));
    };
    root.querySelectorAll('[data-mode]').forEach(button => { button.onclick = () => mode(button.dataset.mode); });
    mode(data.ready ? 'search' : 'url');
    find('#web-search').onsubmit = event => {
      event.preventDefault();
      const { query, limit } = event.currentTarget.elements;
      send({ kind: 'search', query: query.value, limit: limit.valueAsNumber }, result => showResults(result, true));
    };
    find('#web-url').onsubmit = event => {
      event.preventDefault();
      send({ kind: 'read', url: event.currentTarget.elements.url.value }, showPages);
    };
  }
  function showResults(result, selectable) {
    const output = find('#web-results');
    output.innerHTML = results(result);
    output.hidden = false;
    if (find('#web-pages')) find('#web-pages').hidden = true;
    const form = find('#web-selection');
    if (form && !selectable) {
      form.querySelector('.web-actions').remove();
      for (const checkbox of form.querySelectorAll('input')) checkbox.remove();
    } else if (form) {
      const picked = () => new FormData(form).getAll('result').map(Number);
      form.onchange = () => {
        const count = picked().length;
        form.querySelector('button').disabled = !count;
        for (const choice of form.querySelectorAll('input')) choice.disabled = count >= 3 && !choice.checked;
        form.querySelector('#web-selected').textContent = `已选 ${count} / 3 页`;
      };
      form.onsubmit = event => {
        event.preventDefault();
        send({ kind: 'read', batch: result.batch, indices: picked() }, showPages);
      };
    }
    lucide.createIcons();
  }
  function showPages(result) {
    const output = find('#web-pages');
    const content = previews(result);
    output.innerHTML = selectExcerpts && result.reading ? `<form class="web-excerpt-form">${content}
      <div class="web-actions"><button type="submit" class="primary" disabled>${icon('save')}保存所选摘录</button>
        <small aria-live="polite">已选 0 / ${webLimits.selected} 段</small></div></form>` : content;
    const form = output.querySelector('form');
    if (form) {
      const choices = [...form.querySelectorAll('[data-source]')];
      const picked = () => choices.filter(choice => choice.checked);
      form.onchange = () => {
        const count = picked().length;
        form.querySelector('button').disabled = !count;
        form.querySelector('[aria-live]').textContent = `已选 ${count} / ${webLimits.selected} 段`;
        for (const choice of choices) choice.disabled = count >= webLimits.selected && !choice.checked;
      };
      form.onsubmit = async event => {
        event.preventDefault();
        if (busy || !picked().length) return;
        setBusy(true);
        announce('#web-error', '');
        try {
          await selectExcerpts({ reading: result.reading, selections: picked().map(choice => ({
            sourceId: choice.dataset.source, paragraph: Number(choice.value)
          })) });
        } catch (error) {
          announce('#web-error', error.status ? error.message : '保存结果未知，请刷新任务核对。');
          find('#web-error').scrollIntoView({ block: 'nearest' });
        } finally { setBusy(false); }
      };
    }
    output.hidden = false;
    lucide.createIcons();
    output.scrollIntoView({ block: 'nearest' });
  }
  lucide.createIcons();
}
