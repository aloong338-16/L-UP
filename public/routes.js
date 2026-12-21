import { escape, icon, request } from './shared.js';
import { exportRoutes, openRouteImport } from './transfer.js';

const dialog = document.querySelector('#route-dialog');
const completed = route => route.next === -1 ? route.steps.length : route.next;

function routeDetail(route, courses) {
  const { id, steps, next, active } = route;
  const status = !active ? '已退出' : next === -1 ? '路线已完成' : `下一步 · ${courses.get(steps[next].version).title}`;
  const rows = steps.map(({ version, met, requirement }, i) => {
    const course = courses.get(version);
    const waiting = next !== -1 && i > next;
    const makeup = !met && requirement === 'assessment' && course.progress?.completed;
    const condition = requirement === 'reading' ? (met ? '阅读已完成' : '需完成阅读') :
      met ? '考核已通过' : `${makeup ? '阅读已完成，需补考' : '需通过全部考核'} · 第 ${course.pendingStage} 阶段待通过`;
    const label = met ? '回顾课程' : makeup ? '前往补考' : course.progress || course.drafts ? '继续学习' : '开始学习';
    return `<li class="${waiting ? 'waiting' : met ? 'done' : 'current'}">
      <span class="milestone">${icon(waiting ? 'lock-keyhole' : met ? 'check' : active ? 'play' : 'pause')}</span>
      <div><strong>${i + 1}. ${escape(course.title)}</strong>
        <small>版本 ${escape(version)} · ${condition}</small>
        ${active && waiting ? `<small>等待第 ${next + 1} 步完成</small>` : ''}
      </div>
      ${!active ? '' : waiting ? `<span class="locked">未解锁</span>` :
        `<button class="${met ? 'review' : 'primary'}" data-go="routes/${id}/${escape(version)}" ${makeup ? 'data-makeup' : ''}>
          ${label}${icon('arrow-right')}</button>`}
    </li>`;
  });
  return `<section class="route-detail">
    <div class="heading"><h2>${escape(route.title)}</h2>
      <div class="route-tools">
        <button data-action="edit">${icon('pencil')}编辑路线</button>
        <button data-action="toggle">${icon(active ? 'log-out' : 'log-in')}${active ? '退出路线' : '重新加入'}</button>
        <button data-action="remove" aria-label="删除路线" title="删除路线">${icon('trash-2')}</button>
      </div>
    </div>
    <p class="route-status">${icon(next === -1 && active ? 'badge-check' : 'signpost')}${escape(status)}</p>
    <ol class="route-steps">${rows.join('')}</ol>
  </section>`;
}

export function renderRoutes(page, catalog, id, notice, navigate) {
  const { routes, courses } = catalog;
  const byId = new Map(courses.map(c => [c.id, c]));
  const selected = routes.find(r => r.id === id);
  document.title = 'L-UP · 学习路线';
  page.innerHTML = `
    <div class="heading"><h1>学习路线</h1>
      <div class="route-tools">
        ${routes.length ? `<button data-route-export>${icon('download')}导出路线</button>` : ''}
        ${courses.length ? `<button data-route-import>${icon('file-up')}导入路线</button>
          <button class="primary" data-action="create">${icon('plus')}新建路线</button>` : ''}
      </div>
    </div>
    ${notice ? `<div class="notice" role="status">${icon('circle-check')}${escape(notice)}</div>` : ''}
    ${!selected ? `<section class="empty route-empty">${icon('route')}
      <h2>${courses.length ? '还没有学习路线' : '课程库还是空的'}</h2>
      <button class="experience" data-go="library">前往课程库 ${icon('arrow-right')}</button></section>` :
      `<div class="route-layout">
        <div class="route-list">${routes.map(r => `
          <button data-go="routes/${r.id}" aria-pressed="${r.id === id}">
            <strong>${escape(r.title)}</strong>
            <small>${r.active ? r.next === -1 ? '已完成' : '进行中' : '已退出'} · ${completed(r)} / ${r.steps.length} 步</small>
          </button>`).join('')}</div>
        ${routeDetail(selected, byId)}
      </div>`}`;
  for (const button of page.querySelectorAll('[data-action]')) {
    button.onclick = () => openDialog(button.dataset.action, selected, byId, navigate);
  }
  page.querySelector('[data-route-export]')?.addEventListener('click', event => exportRoutes(event.currentTarget));
  page.querySelector('[data-route-import]')?.addEventListener('click', () =>
    openRouteImport(notice => navigate(`routes/${routeId ?? ''}`, false, notice)));
}

function editSteps(form, courses, steps) {
  const picker = form.elements.version;
  const list = form.querySelector('ol');
  const add = form.querySelector('[data-add]');
  const control = (action, glyph, label, disabled = false) =>
    `<button type="button" data-move="${action}" title="${label}" aria-label="${label}" ${disabled ? 'disabled' : ''}>${icon(glyph)}</button>`;
  function refresh() {
    picker.length = 1;
    for (const c of courses.values()) {
      if (!steps.some(s => s.version === c.id)) picker.add(new Option(`${c.title} · ${c.id}`, c.id));
    }
    picker.disabled = picker.length === 1 || steps.length >= 100;
    add.disabled = true;
    form.querySelector('[type=submit]').disabled = !steps.length;
    list.innerHTML = steps.map(({ version, requirement }, i) => {
      const c = courses.get(version);
      return `<li>
        <div><strong>${i + 1}. ${escape(c.title)}</strong><small>版本 ${escape(version)}</small>
          ${c.stages ? `<small>通过全部 ${c.stages} 个阶段考核</small>` :
            `<label class="stage-break"><input type="checkbox" required ${requirement === 'reading' ? 'checked' : ''}>无考核，需完成阅读</label>`}
        </div>
        <div class="route-tools">
          ${control('up', 'arrow-up', '上移', !i)}
          ${control('down', 'arrow-down', '下移', i === steps.length - 1)}
          ${control('remove', 'x', '移出路线')}
        </div>
      </li>`;
    }).join('');
    lucide.createIcons();
  }
  picker.onchange = () => { add.disabled = !picker.value; };
  add.onclick = () => {
    const c = courses.get(picker.value);
    steps.push({ version: c.id, published: c.published, requirement: c.stages ? 'assessment' : null });
    refresh();
    list.lastElementChild.scrollIntoView({ block: 'nearest' });
  };
  const indexOf = el => [...list.children].indexOf(el.closest('li'));
  list.onchange = event => {
    steps[indexOf(event.target)].requirement = event.target.checked ? 'reading' : null;
  };
  list.onclick = event => {
    const button = event.target.closest('[data-move]');
    if (!button) return;
    const action = button.dataset.move;
    const i = indexOf(button);
    const [item] = steps.splice(i, 1);
    const destination = action === 'up' ? i - 1 : i + 1;
    if (action !== 'remove') steps.splice(destination, 0, item);
    refresh();
    if (action !== 'remove') list.children[destination].scrollIntoView({ block: 'nearest' });
  };
  refresh();
}

function openDialog(action, selected, courses, navigate) {
  const route = action === 'create' ? null : selected;
  const editing = !route || action === 'edit';
  const removing = action === 'remove';
  const title = editing ? (route ? '编辑路线' : '新建路线') : removing ? '删除路线' : route.active ? '退出路线' : '重新加入';
  const steps = route?.steps.map(({ version, requirement }) =>
    ({ version, requirement, published: courses.get(version).published })) ?? [];
  dialog.innerHTML = `<form>
    <div class="dialog-bar"><h2 id="route-title">${title}</h2></div>
    <div class="editor">
      ${editing ? `<label>路线名称<input name="name" required maxlength="100" value="${escape(route?.title ?? '')}"></label>
        <div class="route-picker">
          <select name="version" aria-label="选择课程版本"><option value="">选择课程版本</option></select>
          <button type="button" class="secondary" data-add>${icon('plus')}添加</button>
        </div>
        <h3>学习顺序与通过条件</h3><ol class="route-order"></ol>` :
        `<strong>${escape(route.title)}</strong>
         <p>${removing ? '将永久删除这条路线。课程、学习进度、草稿和成绩均保留。' :
           route.active ? '保留路线和所有学习记录，可随时重新加入。' : '按各版本已有记录重新确定下一步。'}</p>`}
    </div>
    <div role="alert" hidden></div>
    <div class="dialog-bar">
      <button type="button" data-cancel>取消</button>
      <button type="submit" class="primary ${removing ? 'danger' : ''}">${editing ? '确认并保存' : title}</button>
    </div>
  </form>`;
  const form = dialog.querySelector('form');
  const error = form.querySelector('[role=alert]');
  form.querySelector('[data-cancel]').onclick = () => dialog.close();
  dialog.oncancel = event => { if (form.inert) event.preventDefault(); };
  if (editing) editSteps(form, courses, steps);
  form.onsubmit = async event => {
    event.preventDefault();
    if (form.inert) return;
    form.inert = true;
    error.hidden = true;
    try {
      const body = route ? { revision: route.revision } : {};
      if (!removing) {
        body.title = editing ? form.elements.name.value.trim() : route.title;
        body.steps = steps;
        if (route) body.active = editing ? route.active : !route.active;
      }
      const result = await request(route ? `/api/routes/${route.id}` : '/api/routes', body,
        !route ? 'POST' : removing ? 'DELETE' : 'PUT');
      dialog.close();
      navigate(`routes/${result.id ?? ''}`, false, editing ? '路线已保存' : `已${title}`);
    } catch (reason) {
      error.textContent = reason.status ? reason.message : '无法确认操作结果，请刷新学习路线后核对。';
      error.hidden = false;
      if (!reason.status || [404, 409].includes(reason.status)) {
        form.querySelector('.editor').inert = true;
        form.querySelector('[type=submit]').disabled = true;
        const reload = form.querySelector('[data-cancel]');
        reload.textContent = '刷新路线';
        reload.onclick = () => {
          dialog.close();
          navigate(`routes/${route?.id ?? ''}`);
        };
      }
    } finally {
      form.inert = false;
    }
  };
  dialog.showModal();
}
