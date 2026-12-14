import { openPublisher } from './publisher.js';

const bar = document.querySelector('#bar');
const page = document.querySelector('#page');
const alertBox = document.querySelector('#alert');
const icon = name => `<i data-lucide="${name}" aria-hidden="true"></i>`;
const escape = value => String(value).replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const pad = n => String(n).padStart(2, '0');
const base = demo => demo ? '/api/demo' : '/api';
const date = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'long', day: 'numeric', weekday: 'long'
});
let demo = false;
let courses = [];
let view = 'home';
let session;
let switching = false;
let retry;
let dark = localStorage.getItem('theme') === 'dark';
document.documentElement.classList.toggle('dark', dark);
history.scrollRestoration = 'manual';

async function request(url, body, method = 'PUT') {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(10000),
    ...(body && { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.message), { status: response.status, current: data.current });
  return data;
}

function renderHeader() {
  const preview = document.documentElement.hasAttribute('data-preview');
  const mode = demo ? '测试体验' : preview ? '临时验收库' : '本地模式';
  const theme = dark ? '浅色模式' : '深色模式';
  bar.innerHTML = `
    <button class="brand" data-go="home"><span>${icon('book-open')}</span>L-UP</button>
    <nav>
      <button data-go="home" class="${view === 'home' ? 'active' : ''}">${icon('house')}学习首页</button>
      <button data-go="library" class="${view !== 'home' ? 'active' : ''}">${icon('library-big')}课程库</button>
    </nav>
    <div class="tools">
      <span class="mode">${demo || preview ? icon('flask-conical') : '<b></b>'}${mode}</span>
      ${demo ? '<button data-go="exit">退出体验</button>' : ''}
      <button id="theme" title="${theme}" aria-label="${theme}">${icon(dark ? 'sun' : 'moon')}</button>
    </div>`;
}

function publishActions() {
  return `<div class="publish-actions">
    <button class="secondary" data-publish="import">${icon('file-up')}导入 JSON</button>
    <button class="primary" data-publish="manual">${icon('plus')}新建课程</button>
  </div>`;
}

function emptyLibrary() {
  return `<section class="empty">
    <div class="shelf" aria-hidden="true">
      <div class="stack"><i></i><i></i><i></i></div>
      <div class="upright"><i></i><i></i><i></i></div>
      <div class="plant"><i></i><i></i><i></i><b></b></div>
      ${icon('sparkle')}${icon('sparkle')}
    </div>
    <h2>课程库还是空的</h2>
    ${publishActions()}
    <button class="experience" data-go="demo">${icon('flask-conical')}进入测试体验 ${icon('arrow-right')}</button>
    <small>${icon('shield-check')}体验数据与个人学习记录相互独立</small>
  </section>`;
}

function card(course) {
  const { id, progress, total, title, symbol, category, drafts } = course;
  const count = progress?.read.length ?? 0;
  const source = { manual: '手动创建', json: 'JSON 导入' }[course.source] ?? '本地课程';
  const detail = view === 'library' ? `${source} · 课程 ${escape(course.course)} · ` : '';
  const status = progress?.completed ? '阅读已完成' : progress ? `已读 ${count} / ${total} 节` : '未开始';
  const action = progress?.completed ? '回顾课程' : progress ? '继续学习' : '开始学习';
  const open = `<button class="course" data-course="${escape(id)}">
    <span class="cover">${escape(symbol)}</span>
    <span class="course-info"><small>${escape(category)} · ${total} 节</small>
      <strong>${escape(title)}</strong>
      ${demo ? '' : `<small>${detail}版本 ${escape(id)}</small>`}
      <span>${status}${drafts ? ` · ${drafts} 道未提交` : ''}</span>
    </span>
    <span class="action">${action}${icon('arrow-right')}</span>
  </button>`;
  if (demo || view !== 'library') return open;
  return `<div class="course-row">${open}
    <button data-delete="${escape(id)}" title="删除课程" aria-label="删除课程 ${escape(title)}，版本 ${escape(id)}">
      ${icon('trash-2')}
    </button>
  </div>`;
}

function confirmDeletion(id) {
  const selected = courses.find(item => item.id === id);
  const versions = courses.filter(item => item.course === selected.course);
  const dialog = document.querySelector('#deletion');
  const scope = dialog.querySelector('#delete-scope');
  const cancel = dialog.querySelector('#delete-cancel');
  const confirm = dialog.querySelector('#delete-confirm');
  const error = dialog.querySelector('#delete-error');
  dialog.querySelector('#delete-name').textContent = `${selected.title} · 课程 ${selected.course}`;
  scope.hidden = versions.length === 1;
  scope.querySelector('[value=version]').checked = true;
  error.hidden = true;
  cancel.textContent = '取消';
  cancel.onclick = () => dialog.close();
  confirm.disabled = false;
  const all = () => scope.hidden || scope.querySelector('[value=course]').checked;
  const targets = () => all() ? versions : [selected];
  function update() {
    dialog.querySelector('#delete-list').innerHTML = targets().map(item =>
      `<li>版本 ${escape(item.id)} · ${item.total} 节 · ${item.progress ? `已读 ${item.progress.read.length} 节` : '未开始'} · ${item.drafts} 道草稿</li>`
    ).join('');
    confirm.querySelector('span').textContent = all() ? '删除整门课程' : '删除当前版本';
  }
  scope.onchange = update;
  update();
  dialog.oncancel = event => { if (dialog.inert) event.preventDefault(); };
  confirm.onclick = async () => {
    if (dialog.inert) return;
    dialog.inert = true;
    error.hidden = true;
    const whole = all();
    try {
      await request(`/api/courses/${selected.course}`, {
        scope: whole ? 'course' : 'version',
        versions: targets().map(({ id, published, changes }) => ({ id, published, changes }))
      }, 'DELETE');
      dialog.close();
      navigate('library', false, whole ? '已删除整门课程' : `已删除版本 ${id}`);
    } catch (reason) {
      error.textContent = reason.status ? reason.message : '无法确认删除结果，请检查本地服务并刷新课程库。';
      error.hidden = false;
      if (reason.status === 409 || !reason.status) {
        confirm.disabled = true;
        cancel.textContent = '刷新课程库';
        cancel.onclick = () => {
          dialog.close();
          navigate('library');
        };
      }
    } finally {
      dialog.inert = false;
    }
  };
  dialog.showModal();
}

function renderLibrary(notice) {
  const home = view === 'home';
  const title = home ? '学习首页' : '课程库';
  const groups = [...Map.groupBy(courses, c => c.course).values()];
  const recent = groups.map(versions => versions.reduce((a, b) => a.updated > b.updated ? a : b))
    .sort((a, b) => b.updated - a.updated);
  const displayed = home ? recent : groups.flatMap(versions => versions.reverse());
  const stats = [
    ['book-open', '全部课程', groups.length, '门'],
    ['circle-play', '学习中', recent.filter(c => c.progress && !c.progress.completed).length, '门'],
    ['book-open-check', '已读小节', recent.reduce((n, c) => n + (c.progress?.read.length ?? 0), 0), '节']
  ];
  document.title = `L-UP · ${title}`;
  page.innerHTML = `
    <div class="heading"><h1>${title}</h1>${!demo && courses.length ? publishActions() :
      `<time>${icon('calendar-days')}${date.format(new Date())}</time>`}</div>
    ${notice ? `<div class="notice" role="status">${icon('circle-check')}${escape(notice)}</div>` : ''}
    ${home ? `<div class="stats">${stats.map(([glyph, label, value, unit]) => `
      <div><span>${icon(glyph)}</span><div>${label}<strong>${value}<small>${unit}</small></strong></div></div>
    `).join('')}</div>` : ''}
    ${courses.length ? `
      <div class="heading sub"><h2>${home ? '我的课程' : '全部课程'}</h2>
        ${home ? `<button data-go="library">查看全部 ${icon('chevron-right')}</button>` :
          !demo ? `<button data-go="demo">${icon('flask-conical')}进入测试体验</button>` : ''}
      </div>
      <div class="courses ${home ? '' : 'list'}">${displayed.map(card).join('')}</div>
    ` : emptyLibrary()}`;
}

function newSession(id, data) {
  const progress = data.progress;
  progress.value ??= { lesson: data.lessons[0].id, point: 'text', offset: 0, read: [] };
  const resources = new Map([['progress', progress]]);
  for (const [q, draft] of Object.entries(data.drafts)) resources.set(`drafts/${q}`, draft);
  return {
    ...data, id, resources, dirty: new Set(), url: `${base(demo)}/versions/${id}/`,
    get current() { return this.lessons.find(item => item.id === progress.value.lesson); }
  };
}

function renderStudy() {
  const { id, lessons, current, drafts, progress } = session;
  const { read, completed } = progress.value;
  const course = courses.find(c => c.id === id);
  const index = lessons.indexOf(current);
  const { exercise } = current;
  const choice = exercise && drafts[exercise.id].value;
  document.title = `${current.title} · ${course.title} · L-UP`;
  page.innerHTML = `<div class="reader">
    <aside>
      <button class="back" data-go="library">${icon('arrow-left')}返回课程库</button>
      <h2>${escape(course.title)}</h2>
      ${demo ? '' : `<small class="version">版本 ${escape(id)}</small>`}
      <div class="caption">课程目录 <span>已读 ${read.length} / ${lessons.length}</span></div>
      <div class="chapters">${lessons.map((lesson, i) => `
        <button data-index="${i}" class="${i === index ? 'selected' : ''}">
          <span>${pad(i + 1)}</span>${escape(lesson.title)}
          ${icon(read.includes(lesson.id) ? 'circle-check' : i === index ? 'circle-dot' : 'circle')}
        </button>`).join('')}</div>
      ${courses.length > 1 ? `<div class="switch"><div class="caption">切换课程</div>
      ${courses.filter(c => c.id !== id).map(c => `<button data-course="${escape(c.id)}">
        ${icon('book-open')}<span>${escape(c.title)}${demo ? '' : `<small>版本 ${escape(c.id)}</small>`}</span>${icon('chevron-right')}</button>`).join('')}</div>` : ''}
    </aside>
    <article>
      <div class="toolbar"><span>第 ${index + 1} 节 / 共 ${lessons.length} 节</span>
        <span role="status" id="status"></span>
        <button id="save" title="手动保存" aria-label="手动保存">${icon('save')}</button>
      </div>
      <section data-point="text"><h1>${escape(current.title)}</h1><p>${escape(current.text)}</p></section>
      ${current.example ? `<section data-point="example"><h3>示例</h3><pre>${escape(current.example)}</pre>
        ${current.note ? `<p>${escape(current.note)}</p>` : ''}</section>` : ''}
      ${exercise ? `<section data-point="exercise">
        <h3>随堂练习 <small id="draft">${choice === null ? '单选题' : '草稿 · 未提交'}</small></h3>
        <fieldset><legend>${escape(exercise.prompt)}</legend>
          ${exercise.options.map((option, i) => `<label><input type="radio" name="answer" value="${i}" ${choice === i ? 'checked' : ''}>
            <span>${String.fromCharCode(65 + i)}</span>${escape(option)}</label>`).join('')}
        </fieldset>
      </section>` : ''}
      <footer><button data-index="${index - 1}" ${index ? '' : 'disabled'}>${icon('chevron-left')}上一节</button>
        <button id="read" aria-pressed="${read.includes(current.id)}">${icon('circle-check')}${read.includes(current.id) ? '已读' : '标记已读'}</button>
        <button data-index="${index + 1}" ${index + 1 === lessons.length ? 'disabled' : ''}>下一节${icon('chevron-right')}</button>
      </footer>
      ${read.length === lessons.length ? `<div class="finish">
        ${completed ? `<strong>${icon('book-open-check')}阅读已完成</strong>
          <button data-go="library">返回课程库 ${icon('arrow-right')}</button>` :
          `<span>已读完全部 ${lessons.length} 节</span><button class="primary" id="complete">${icon('check')}完成阅读</button>`}
      </div>` : ''}
    </article>
  </div>`;
  const selected = page.querySelector('.chapters .selected');
  const aside = page.querySelector('aside');
  if (aside.scrollHeight > aside.clientHeight) {
    aside.scrollTop = Math.max(0, selected.offsetTop + selected.offsetHeight - aside.clientHeight);
  }
  selected.parentElement.scrollLeft = selected.offsetLeft - aside.offsetLeft - 12;
  updateStatus();
}

function updateStatus() {
  const el = document.querySelector('#status');
  if (!el) return;
  el.textContent = session.error ? '保存失败' : session.writing ? '保存中…' : session.dirty.size ? '待保存' : '已保存';
}

function change(key, value) {
  const s = session;
  s.resources.get(key).value = value;
  s.dirty.add(key);
  clearTimeout(s.timer);
  if (!s.error && !s.writing) s.timer = setTimeout(() => flush(s), 450);
  updateStatus();
}

function position(patch) {
  change('progress', { ...session.progress.value, ...patch });
}

function describe(s, key, value) {
  if (key === 'progress') {
    const lesson = s.lessons.find(item => item.id === value.lesson);
    const read = s.lessons.filter(item => value.read.includes(item.id)).map(item => item.title);
    const point = { text: '讲解', example: '示例', exercise: '练习' }[value.point];
    return `${lesson.title} · ${point}（位置 ${value.offset}），已读：${read.join('、') || '无'}${value.completed ? ' · 阅读已完成' : ''}`;
  }
  const { exercise } = s.lessons.find(item => item.exercise && `drafts/${item.exercise.id}` === key);
  return `${exercise.prompt} ${exercise.options[value]}`;
}

function showFailure(s) {
  const { key, current } = s.error;
  if (s.error.gone) {
    alertBox.innerHTML = '原课程版本已删除，本页修改无法保存。<button data-resolve="discard">放弃本页修改并返回课程库</button>';
    alertBox.hidden = false;
    return;
  }
  const local = s.resources.get(key).value;
  alertBox.innerHTML = current ? `
    <strong>另一窗口已修改此记录</strong>
    <div>本页：${escape(describe(s, key, local))}</div>
    <div>已存：${escape(describe(s, key, current.value))}</div>
    <button data-resolve="local">保留本页并保存</button><button data-resolve="remote">采用已存内容</button>` :
    '保存失败，修改仍保留在本页。<button data-resolve="retry">重试保存</button>';
  alertBox.hidden = false;
}

async function writePending(s) {
  while (s.dirty.size) {
    const key = s.dirty.values().next().value;
    const state = s.resources.get(key);
    const { revision, value } = state;
    try {
      const saved = await request(s.url + key, { revision, value, published: s.published });
      state.revision = saved.revision;
      // An edit made during the PUT must be sent with the newly confirmed revision.
      if (state.value === value) s.dirty.delete(key);
    } catch (error) {
      s.error = { key, current: error.current, gone: error.status === 410 || error.status === 404 };
      showFailure(s);
      return false;
    }
  }
  return true;
}

function flush(s) {
  clearTimeout(s.timer);
  if (s.error) return false;
  if (s.writing) return s.writing;
  if (!s.dirty.size) return true;
  s.writing = writePending(s).finally(() => {
    s.writing = null;
    updateStatus();
  });
  updateStatus();
  return s.writing;
}

function resolveError(action) {
  const s = session;
  if (action === 'discard' && s.error.gone) {
    s.dirty.clear();
    s.error = null;
    return navigate('library');
  }
  const { key, current } = s.error;
  if (current) {
    const state = s.resources.get(key);
    state.revision = current.revision;
    if (action === 'remote') {
      state.value = current.value;
      s.dirty.delete(key);
      renderStudy();
      lucide.createIcons();
      if (key === 'progress') scrollTo(0, current.value.offset);
    }
  }
  s.error = null;
  alertBox.hidden = true;
  updateStatus();
  flush(s);
}

async function navigate(target, nextDemo = demo, notice = '') {
  if (switching) return;
  switching = true;
  page.inert = true;
  try {
    if (session && !(await flush(session))) return;
    const nextCourses = await request(`${base(nextDemo)}/courses`);
    const course = nextCourses.find(c => c.id === target);
    const data = course && await request(`${base(nextDemo)}/versions/${course.id}/study`);
    demo = nextDemo;
    courses = nextCourses;
    view = course ? 'study' : target === 'library' ? 'library' : 'home';
    session = course ? newSession(course.id, data) : null;
    retry = null;
    alertBox.hidden = true;
    renderHeader();
    if (session) {
      renderStudy();
      if (!session.progress.revision || courses.some(c => c.updated > course.updated)) {
        position({});
      }
    } else renderLibrary(notice);
    lucide.createIcons();
    scrollTo(0, session?.progress.value.offset ?? 0);
    history.replaceState(null, '', `#${demo ? 'demo/' : ''}${course?.id ?? view}`);
  } catch {
    retry = () => navigate(target, nextDemo, notice);
    alertBox.innerHTML = '暂时无法打开学习库，请检查本地服务。<button id="retry">重试</button>';
    alertBox.hidden = false;
  } finally {
    switching = false;
    page.inert = false;
    page.setAttribute('aria-busy', 'false');
  }
}

document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || switching) return;
  const { go, course, index, resolve, publish } = button.dataset;
  if (button.id === 'theme') {
    dark = !dark;
    localStorage.setItem('theme', dark ? 'dark' : 'light');
    document.documentElement.classList.toggle('dark', dark);
    renderHeader();
    lucide.createIcons();
  } else if (button.id === 'retry') retry();
  else if (button.dataset.delete) confirmDeletion(button.dataset.delete);
  else if (publish) openPublisher(publish === 'import', notice => navigate('library', false, notice));
  else if (resolve) resolveError(resolve);
  else if (go === 'demo' || go === 'exit') navigate('home', go === 'demo');
  else if (go || course) navigate(go || course);
  else if (button.id === 'save') {
    if (session.error) return showFailure(session);
    if (!session.dirty.size) position({});
    flush(session);
  } else if (index !== undefined || button.id === 'read' || button.id === 'complete') {
    const { lessons, current, progress } = session;
    if (index !== undefined) {
      position({ lesson: lessons[index].id, point: 'text', offset: 0 });
      scrollTo(0, 0);
    } else if (button.id === 'complete') {
      position({ completed: true });
      flush(session);
    } else {
      const read = new Set(progress.value.read);
      if (read.has(current.id)) read.delete(current.id);
      else read.add(current.id);
      position({ read: [...read], completed: false });
    }
    renderStudy();
    lucide.createIcons();
    if (session.error) showFailure(session);
  }
});

page.addEventListener('change', event => {
  if (event.target.name !== 'answer' || switching) return;
  change(`drafts/${session.current.exercise.id}`, Number(event.target.value));
  if (session.progress.value.point !== 'exercise') position({ point: 'exercise' });
  document.querySelector('#draft').textContent = '草稿 · 未提交';
  if (session.error) showFailure(session);
});

window.addEventListener('scroll', () => {
  if (!session || switching) return;
  const offset = Math.max(0, Math.round(scrollY));
  if (offset === session.progress.value.offset) return;
  const sections = [...page.querySelectorAll('[data-point]')];
  const point = sections.findLast(el => el.getBoundingClientRect().top < innerHeight / 2)?.dataset.point;
  position({ offset, point: point ?? 'text' });
});
window.addEventListener('beforeunload', event => {
  if (session?.dirty.size) {
    event.preventDefault();
    event.returnValue = true;
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && session) flush(session);
});
const hash = location.hash.slice(1);
navigate(hash.replace(/^demo\//, ''), hash.startsWith('demo/'));
