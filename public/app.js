import { openPublisher } from './publisher.js';
import { escape, icon, request } from './shared.js';
import { codeDraftError, codeLanguages, codeLimit } from './code-draft.js';
import { renderRoutes } from './routes.js';
import { blocked, renderAI, explainLesson } from './ai.js';
import { renderGeneration } from './generation.js';
import {
  exportLearningRecords, openLearningRecordsImport, openPackExport, openPackImport
} from './transfer.js';
import { renderPdfFigure, renderPdfSources } from './pdf-course.js';
import { renderWeb } from './web.js';
import { renderWebSources, webCitations, webCitedText } from './web-course.js';

const bar = document.querySelector('#bar');
const page = document.querySelector('#page');
const alertBox = document.querySelector('#alert');
const pad = n => String(n).padStart(2, '0');
const base = demo => demo ? '/api/demo' : '/api';
const date = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'long', day: 'numeric', weekday: 'long'
});
let demo = false;
let courses = [];
let view = 'home';
let routeId;
let session;
let playgroundState;
let organizeData;
let reviewData;
let switching = false;
let retry;
let dark = localStorage.getItem('theme') === 'dark';
document.documentElement.classList.toggle('dark', dark);
history.scrollRestoration = 'manual';

function renderHeader() {
  const preview = document.documentElement.hasAttribute('data-preview');
  const mode = demo ? '测试体验' : preview ? '临时验收库' : '本地模式';
  const theme = dark ? '浅色模式' : '深色模式';
  bar.innerHTML = `
    <button class="brand" data-go="home"><span>${icon('book-open')}</span>L-UP</button>
    <nav>
      <button data-go="home" class="${view === 'home' ? 'active' : ''}">${icon('house')}学习首页</button>
      <button data-go="library" class="${view === 'library' || view === 'generate' || (session && !routeId) ? 'active' : ''}">${icon('library-big')}课程库</button>
      ${demo ? '' : `<button data-go="routes/${routeId ?? ''}" class="${view === 'routes' || routeId ? 'active' : ''}">${icon('route')}学习路线</button>`}
      ${demo ? '' : `<button data-go="practice/" class="${view === 'practice' ? 'active' : ''}">${icon('terminal')}自由练习</button>`}
      ${demo ? '' : `<button data-go="organize" class="${view === 'organize' ? 'active' : ''}">${icon('notebook-tabs')}学习整理</button>`}
      ${demo ? '' : `<button data-go="review" class="${view === 'review' ? 'active' : ''}">${icon('rotate-ccw')}复习</button>`}
      ${demo ? '' : `<button data-go="ai/" class="${view === 'ai' || view === 'web-settings' ? 'active' : ''}">${icon('settings-2')}AI 设置</button>`}
    </nav>
    <div class="tools">
      <span class="mode">${demo || preview ? icon('flask-conical') : '<b></b>'}${mode}</span>
      ${demo ? '<button data-go="exit">退出体验</button>' : ''}
      <button id="theme" title="${theme}" aria-label="${theme}">${icon(dark ? 'sun' : 'moon')}</button>
    </div>`;
}

function publishActions() {
  return `<div class="publish-actions">
    <button class="secondary" data-go="web/">${icon('globe')}联网取材</button>
    <button class="secondary" data-go="generate/">${icon('sparkles')}AI 建课</button>
    <button class="secondary" data-publish="import">${icon('file-up')}导入 JSON</button>
    <button class="secondary" data-pack-import>${icon('package-open')}导入离线包</button>
    <button class="secondary" data-records-import>${icon('file-up')}导入学习记录</button>
    <button class="secondary" data-records-export>${icon('download')}导出学习记录</button>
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
  const source = { manual: '手动创建', json: 'JSON 导入', ai: 'AI 生成', builtin: '内置课程',
    pack: '离线包导入', 'pack-ai': '离线包导入 · AI 生成' }[course.source] ?? '本地课程';
  const detail = view === 'library' ? `${source} · 课程 ${escape(course.course)} · ` : '';
  const status = progress?.completed ? '阅读已完成' : progress ? `已读 ${count} / ${total} 节` : '未开始';
  const assessed = course.stages > 0;
  const passed = assessed && course.passed === course.stages;
  const assessment = passed ? '考核已通过' : `考核通过 ${course.passed} / ${course.stages} 阶段`;
  const action = progress?.completed && (!assessed || passed) ? '回顾课程' : progress ? '继续学习' : '开始学习';
  const open = `<button class="course" data-course="${escape(id)}">
    <span class="cover">${escape(symbol)}</span>
    <span class="course-info"><small>${escape(category)} · ${total} 节</small>
      <strong>${escape(title)}</strong>
      ${demo ? '' : `<small>${detail}版本 ${escape(id)}</small>`}
      <span>${status}${drafts ? ` · ${drafts} 道未提交` : ''}</span>
      ${assessed ? `<span class="grade">${icon(passed ? 'badge-check' : 'list-checks')}${assessment}</span>` : ''}
    </span>
    <span class="action">${action}${icon('arrow-right')}</span>
  </button>`;
  if (demo || view !== 'library') return open;
  return `<div class="course-row">${open}
    <button data-pack-export="${escape(id)}" title="导出课程" aria-label="导出课程 ${escape(title)}，版本 ${escape(id)}">
      ${icon('download')}
    </button>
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
    const linked = new Set(targets().flatMap(item => item.routes));
    error.hidden = !linked.size;
    error.textContent = `请先从以下路线移除所选版本：${[...linked].join('、')}`;
    confirm.disabled = linked.size > 0;
    dialog.querySelector('#delete-list').innerHTML = targets().map(item =>
      `<li>版本 ${escape(item.id)} · ${item.total} 节 · ${item.progress ? `已读 ${item.progress.read.length} 节` : '未开始'} · ${item.drafts} 道草稿${item.stages ? ` · ${item.submissions} 次提交 · ${item.passed} 个阶段已通过` : ''}</li>`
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
    ['circle-play', '学习中', recent.filter(c => c.progress && (!c.progress.completed || c.passed < c.stages)).length, '门'],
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
  for (const [q, state] of Object.entries(data.selfAssessments ?? {})) resources.set(`self/${q}`, state);
  return {
    ...data, id, selfAssessments: data.selfAssessments ?? {}, aiFeedback: data.aiFeedback ?? [],
    notes: data.notes ?? [], bookmarks: data.bookmarks ?? [], mistakes: data.mistakes ?? [],
    resources, dirty: new Set(), url: `${base(demo)}/versions/${id}/`,
    get current() { return this.lessons.find(item => item.id === progress.value.lesson); }
  };
}

function chapter(lesson, i, index, read) {
  const stage = session.stages.find(s => s.lessons[0] === lesson.id);
  const marker = lesson.locked ? 'lock-keyhole' : read.includes(lesson.id) ? 'circle-check' : i === index ? 'circle-dot' : 'circle';
  return `${stage ? `<div class="stage-heading">
    <strong>第 ${stage.number} 阶段</strong>
    ${stage.locked ? `通过第 ${stage.number - 1} 阶段解锁` :
      stage.passed ? '已通过' : `答对 ${stage.correct.length} / ${stage.questions.length} 题`}
  </div>` : ''}
  <button data-index="${i}" class="${i === index ? 'selected' : ''}" ${lesson.locked ? 'disabled' : ''}>
    <span>${pad(i + 1)}</span>${escape(lesson.title)}${icon(marker)}
  </button>`;
}

function stageStatus(stage) {
  if (!stage) return '';
  const { stages, lessons, current } = session;
  const remaining = stage.questions.filter(q => !stage.correct.includes(q));
  const next = stages[stage.number];
  const target = stage.passed ? next?.lessons[0] :
    lessons.find(l => remaining.includes(l.exercise?.id))?.id;
  const index = lessons.findIndex(l => l.id === target);
  const label = stage.passed ? `进入第 ${stage.number + 1} 阶段` : `前往第 ${index + 1} 节`;
  const started = session.attempts.some(a => a.stage === stage.number);
  const status = stage.passed ? `第 ${stage.number} 阶段已通过${next && !next.passed ? '，下一阶段已解锁' : ''}` :
    started ? `第 ${stage.number} 阶段未通过，还需答对 ${remaining.length} 道考核题` :
    `第 ${stage.number} 阶段待考核，答对全部 ${remaining.length} 题后通过`;
  return `<div class="assessment ${stage.passed ? 'passed' : ''}">
    <strong>${icon(stage.passed ? 'badge-check' : 'list-checks')}${status}</strong>
    ${index >= 0 && target !== current.id ? `<button data-index="${index}">${label}${icon('arrow-right')}</button>` : ''}
    ${stage.passed && !next ? `<strong>课程考核已通过</strong>` : ''}
  </div>`;
}

const letter = choice => String.fromCharCode(65 + choice);

function latestFeedback(question, kind) {
  return session.aiFeedback.filter(item => item.question === question && (!kind || item.kind === kind))
    .at(-1);
}

function feedbackAction(exercise, kind, state = null) {
  if (demo) return '';
  if (kind === 'code' && (!state?.result ||
      !['judge', 'compile-error', 'compile-limit'].includes(state.result.kind))) return '';
  const feedback = state?.feedback ?? latestFeedback(exercise.id, kind);
  if (feedback) return `<div class="ai-opinion" role="status"><strong>${icon('message-circle-heart')}AI 意见</strong>
    <div>${escape(feedback.opinion)}</div>${feedback.cached ? '<small>已复用相同作答的意见，未新增模型调用</small>' : ''}</div>`;
  const busy = session.feedbackPending === exercise.id;
  return `<button class="secondary ai-feedback" data-feedback="${escape(exercise.id)}" ${busy ? 'disabled' : ''}>
    ${icon(busy ? 'loader-circle' : 'message-circle-heart')}${busy ? '点评中…' : '请求 AI 点评'}</button>`;
}

async function requestFeedback(exercise, submission, local, auto = false) {
  if (demo || !exercise) return null;
  const owner = session;
  if (!session.ai) session.ai = await request('/api/ai');
  const reason = blocked(session.ai, 'general');
  if (reason) {
    if (!auto) {
      alertBox.textContent = `${reason}，本地判定不受影响。`;
      alertBox.hidden = false;
    }
    return null;
  }
  if (!auto && !window.confirm(`将向 ${session.ai.roles.general.provider} · ${session.ai.roles.general.model} 发送本题必要内容，计 1 次，可能产生费用。确认请求 AI 点评？`)) {
    return null;
  }
  session.feedbackPending = exercise.id;
  if (exercise.type !== 'code') {
    renderStudy();
    lucide.createIcons();
  }
  try {
    const response = await request('/api/ai/general/feedback', {
      revision: session.ai.revision, confirm: true, id: crypto.randomUUID(),
      version: session.id, question: exercise.id, published: session.published,
      submission, local
    }, 'POST', 25000);
    if (owner !== session) return response;
    if (exercise.type === 'code' && session.codeAction?.question === exercise.id) {
      session.codeAction.feedback = response;
    } else {
      session.aiFeedback = [...session.aiFeedback.filter(item =>
        !(item.question === exercise.id && item.fingerprint === response.fingerprint)), response];
    }
    session.ai = await request('/api/ai');
    return response;
  } catch (error) {
    if (!auto) {
      alertBox.textContent = error.status ? error.message : '无法确认 AI 点评结果，请刷新核对用量。';
      alertBox.hidden = false;
    }
    return null;
  } finally {
    owner.feedbackPending = null;
    if (owner === session) {
      renderStudy();
      lucide.createIcons();
    }
  }
}

async function askFeedback() {
  const exercise = session.current.exercise;
  if (!exercise) return;
  if (exercise.type === 'code') {
    const state = session.codeAction;
    if (!state?.result || state.result.kind === 'pending') return;
    return requestFeedback(exercise, { revision: session.drafts[exercise.id].revision },
      state.result.kind === 'judge' ? { kind: 'judge', passed: state.result.passed } :
        { kind: state.result.kind, reason: state.result.reason ?? state.result.diagnostics?.slice(0, 80) ?? '' });
  }
  if (exercise.type === 'open') {
    const draft = session.drafts[exercise.id];
    if (typeof draft.value !== 'string' || !draft.value.trim()) return;
    return requestFeedback(exercise, { revision: draft.revision },
      { kind: 'self', assessed: Boolean(session.selfAssessments[exercise.id]?.value) });
  }
  const last = session.attempts.filter(a => a.question === exercise.id).at(-1);
  if (!last) return;
  return requestFeedback(exercise, { attempt: last.revision, choice: last.choice },
    { kind: 'objective', correct: Boolean(last.correct) });
}

function grading(exercise, choice, history) {
  const last = history.at(-1);
  return `<div class="submit-row">
    <button class="primary" id="submit-answer" ${choice === null ? 'disabled' : ''}>
      ${icon(last ? 'rotate-ccw' : 'send')}${last ? '重新提交' : '提交答案'}
    </button>
    ${last ? `<details class="history"><summary>提交记录（${history.length}）</summary>
      ${history.map((a, i) => `<div>第 ${i + 1} 次 · ${letter(a.choice)} · ${a.correct ? '正确' : '错误'}
        <time>${new Date(a.submitted).toLocaleString('zh-CN', { hour12: false })}</time></div>`).join('')}
    </details>` : ''}
  </div>
  ${last ? `<div class="feedback ${last.correct ? 'right' : ''}" role="status">
    <strong>${icon(last.correct ? 'circle-check' : 'circle-x')}第 ${history.length} 次提交 · ${letter(last.choice)} · ${last.correct ? '回答正确' : '回答错误'}</strong>
    ${last.correct ? '' : `<div>“${escape(exercise.options[last.choice])}”不正确，可重新选择后提交。</div>`}
    ${exercise.explanation ? `<div>解析：${escape(exercise.explanation)}</div>` :
      !last.correct ? `<div>复习要点：${escape(session.current.title)}</div>` : ''}
    <div class="ai-feedback-row">${feedbackAction(exercise, 'objective')}</div>
  </div>` : ''}`;
}

function renderCodeEditor(label, description = '') {
  return `<div class="code-editor">
        <div class="caption code-toolbar">
          <label for="code">${icon('code-xml')}${label} 代码</label>
          <div class="code-tools">
            <button type="button" id="code-search" title="查找（Ctrl/Cmd+F）" aria-label="查找代码">${icon('search')}</button>
            <button type="button" id="code-replace" title="查找并替换（Ctrl/Cmd+H）" aria-label="查找并替换代码">${icon('replace')}</button>
            <select id="code-font-size" title="代码字号" aria-label="代码字号">
              ${[13, 14, 16, 18, 20].map(size => `<option value="${size}">${size}px</option>`).join('')}
            </select>
            <button type="button" id="code-fullscreen" title="全屏编辑" aria-label="全屏编辑">${icon('maximize-2')}</button>
            <span id="code-size"></span>
          </div>
        </div>
        <div id="code-search-panel" class="code-search-panel" hidden>
          <input id="code-search-input" type="search" placeholder="查找" aria-label="查找内容" autocomplete="off">
          <input id="code-replace-input" type="text" placeholder="替换为" aria-label="替换内容" autocomplete="off" hidden>
          <button type="button" id="code-search-next" title="查找下一个" aria-label="查找下一个">${icon('arrow-down')}</button>
          <button type="button" id="code-replace-one" title="替换当前匹配" aria-label="替换当前匹配" hidden>${icon('replace')}</button>
          <button type="button" id="code-replace-all" title="全部替换" aria-label="全部替换" hidden>${icon('replace-all')}</button>
          <button type="button" id="code-search-close" title="关闭查找" aria-label="关闭查找">${icon('x')}</button>
        </div>
        <div class="code-surface">
          <div id="code-lines" class="code-lines" aria-hidden="true"></div>
          <textarea id="code" rows="10" wrap="off" spellcheck="false" autocomplete="off"
            autocorrect="off" autocapitalize="off" ${description}></textarea>
        </div>
      </div>`;
}

function renderCodeInput() {
  return `<div class="code-input">
    <label for="code-input">标准输入（可选）</label>
    <textarea id="code-input" rows="3" spellcheck="false" autocapitalize="off"></textarea>
  </div>`;
}

function renderExercise(exercise, refs) {
  if (!exercise) return '';
  const value = session.drafts[exercise.id].value;
  if (exercise.type === 'open') {
    const self = Boolean(session.selfAssessments[exercise.id]?.value);
    const hasAnswer = typeof value === 'string' && value.trim();
    return `<section data-point="exercise">
      <h3>开放题 <small id="draft">${hasAnswer ? '草稿 · 未提交' : '仅保存草稿'}</small></h3>
      ${anchorTools('exercise')}
      <p id="open-prompt">${escape(exercise.prompt)}</p>
      <label class="open-answer"><span>我的回答</span><textarea id="open-answer" rows="8" maxlength="12000"
        aria-describedby="open-prompt"></textarea></label>
      <div class="self-assess">
        <strong>自评要点</strong><p>${escape(exercise.rubric)}</p>
        <button class="secondary" id="self-assess" aria-pressed="${self}">${icon(self ? 'circle-check' : 'check')}${self ? '已完成自评' : '完成自评'}</button>
      </div>
      ${hasAnswer ? `<div class="ai-feedback-row">${feedbackAction(exercise, 'open')}</div>` : ''}
      ${refs ? webCitations(refs.exercise, refs) : ''}
    </section>`;
  }
  if (exercise.type === 'code') {
    const { label, filename } = codeLanguages[exercise.language];
    const runnable = session.codeLanguages?.includes(exercise.language);
    const samples = runnable && exercise.samples?.length;
    return `<section data-point="exercise">
      <h3>编程练习 <small id="draft">${value ? '草稿 · 未提交' : '仅保存草稿'}</small></h3>
      ${anchorTools('exercise')}
      <p id="code-prompt">${escape(exercise.prompt)}</p>
      ${renderCodeEditor(label, 'aria-describedby="code-prompt"')}
      ${runnable ? `${exercise.language === 'python' ? '<small>MicroPython</small>' : ''}${renderCodeInput()}
      <div class="code-actions">
        <button class="${samples ? 'secondary' : 'primary'}" id="code-custom-run">${icon('play')}${exercise.language === 'python' ? '运行' : '编译运行'}</button>
        ${samples ? `<select id="code-sample" aria-label="公开样例">
          ${exercise.samples.map((_, i) => `<option value="${i}">公开样例 ${i + 1}</option>`).join('')}
        </select>
        <button class="code-sample-run" id="code-run">${icon('play')}运行样例</button>
        <button class="primary" id="code-judge">${icon('list-checks')}判题</button>` : ''}
      </div>
      ${samples ? '<div id="sample-spec" class="code-sample-spec"></div>' : ''}
      <div id="code-result" aria-live="polite"></div>` : `<div class="code-environment">
        <small>${demo || exercise.language !== 'c' ? '隔离运行未启用' : 'C 隔离运行器不可用'}</small>
        <details>
          <summary>环境安装指南</summary>
          <p><strong>编辑器</strong>：已有编辑器无需再装。也可按系统下载并安装
            <a href="https://code.visualstudio.com/download" target="_blank" rel="noreferrer">VS Code</a>、
            <a href="https://www.trae.cn/" target="_blank" rel="noreferrer">Trae</a> 或
            <a href="https://cursor.com/download" target="_blank" rel="noreferrer">Cursor</a>${exercise.language === 'python' ? '。' : `；
            Windows 的 C/C++ 练习也可用 <a href="https://github.com/Embarcadero/Dev-Cpp/releases" target="_blank" rel="noreferrer">Dev-C++</a>。`}
            可将草稿复制到 <code>${filename}</code> 编辑，再粘贴回来。</p>
          <p><strong>网页运行</strong>：${!demo && exercise.language !== 'python' ?
            '需要包含隔离运行器的 Windows x64 便携版。' : '此练习仅保存草稿，安装编辑器或编译器不会开启运行。'}</p>
        </details>
      </div>`}
    </section>`;
  }
  const history = session.attempts.filter(a => a.question === exercise.id);
  const hint = value !== null ? '草稿 · 未提交' : history.length ? '已提交' : '单选题';
  return `<section data-point="exercise">
    <h3>${exercise.graded ? '阶段考核' : '随堂练习'} <small id="draft">${hint}</small></h3>
    ${anchorTools('exercise')}
    <fieldset><legend>${escape(exercise.prompt)}</legend>
      ${exercise.options.map((option, i) => `<label><input type="radio" name="answer" value="${i}" ${value === i ? 'checked' : ''}>
        <span>${letter(i)}</span>${escape(option)}</label>`).join('')}
    </fieldset>
    ${exercise.graded ? grading(exercise, value, history) : '<small>本题未设标准答案，仅保存草稿</small>'}
    ${refs ? webCitations(refs.exercise, refs) : ''}
  </section>`;
}

const codeLimits = {
  timeout: '超出时间上限', 'output-limit': '超出输出上限', 'artifact-limit': '编译产物过大',
  'program-fault': '程序异常结束', 'capability-denied': '程序请求了不允许的能力'
};
const codeText = value => value === '' ? '<span class="code-empty">（空）</span>' : escape(value);

function updateCodeControls() {
  const box = page.querySelector('#code-result');
  if (!box || !session) return;
  const select = page.querySelector('#code-sample');
  const input = page.querySelector('#code-input').value;
  const s = session;
  const q = s.current.exercise;
  const state = s.codeAction;
  const here = state?.question === q.id;
  const blocked = Boolean(state?.pending || !s.drafts[q.id].value?.trim());
  page.querySelector('#code-custom-run').disabled = blocked;
  if (select) {
    select.disabled = Boolean(here && state.pending);
    page.querySelector('#code-run').disabled = blocked;
    page.querySelector('#code-judge').disabled = blocked;
    const sample = q.samples[Number(select.value)];
    page.querySelector('#sample-spec').innerHTML = `<div><small>样例输入</small><pre>${codeText(sample.input)}</pre></div>
      <div><small>预期输出</small><pre>${codeText(sample.output)}</pre></div>`;
  }
  const result = here && (state.pending || state.value === s.drafts[q.id].value) &&
    (state.mode === 'sample' ? state.sample === Number(select?.value) :
      state.mode !== 'run' || state.input === input) ? state.result : null;
  box.innerHTML = renderCodeResult(result);
  if (result && state.mode !== 'run') {
    const feedback = feedbackAction(q, 'code', state);
    if (feedback) box.insertAdjacentHTML('beforeend', `<div class="ai-feedback-row">${feedback}</div>`);
  }
}

function renderCodeResult(result) {
  if (!result) return '';
  const label = result.kind === 'sample' ? '样例输出' : '标准输出';
  return (
    result.kind === 'pending' ? '<strong>正在运行…</strong>' :
    result.kind === 'error' ? `<strong>${escape(result.message)}</strong>` :
    result.kind === 'compile-error' ? `<strong>编译错误</strong><pre>${codeText(result.diagnostics)}</pre>` :
    result.kind === 'compile-limit' ? `<strong>编译未完成：${escape(codeLimits[result.reason])}</strong>` :
    result.kind === 'judge' ? `<strong>判题结果：${result.passed ? '通过' : '未通过'}</strong>` :
    result.reason ? `<strong>${result.kind === 'sample' ? '样例运行失败' : '运行失败'}：${escape(codeLimits[result.reason])}</strong>` :
    `<strong>${label}${result.kind === 'run' || result.exitCode !== 0 ? `（退出码 ${escape(result.exitCode)}）` : ''}</strong>
      <pre>${codeText(result.stdout)}</pre>${result.stderr ? `<small>标准错误</small><pre>${codeText(result.stderr)}</pre>` : ''}`
  );
}

async function runCode(mode) {
  const s = session;
  const question = s.current.exercise;
  const draft = s.drafts[question.id];
  if (!s.codeLanguages?.includes(question.language) || (mode !== 'run' && !question.samples) ||
      s.codeAction?.pending || !draft.value?.trim()) return;
  const sample = Number(page.querySelector('#code-sample')?.value);
  const input = page.querySelector('#code-input').value;
  const state = { question: question.id, mode, sample, input, pending: true, result: { kind: 'pending' } };
  s.codeAction = state;
  updateCodeControls();
  try {
    if (!(await flush(s)) || session !== s || s.current.exercise !== question || !draft.value?.trim()) {
      state.result = null;
      return;
    }
    state.value = draft.value;
    const body = { published: s.published, revision: draft.revision,
      ...(mode === 'sample' && { sample }), ...(mode === 'run' && { input }) };
    state.result = await request(`${s.url}code/${question.id}/${mode}`, body, 'POST', 35000);
    if (mode === 'judge' && s.ai?.review && session === s) {
      await requestFeedback(question, { revision: draft.revision },
        state.result.kind === 'judge' ? { kind: 'judge', passed: state.result.passed } :
          { kind: state.result.kind, reason: state.result.reason ?? state.result.diagnostics?.slice(0, 80) ?? '' }, true);
    }
  } catch (error) {
    state.result = { kind: 'error', message: error.status ? error.message : '无法取得运行结果，请重试' };
  } finally {
    state.pending = false;
    if (session === s) updateCodeControls();
  }
}

const playgroundExamples = {
  c: '#include <stdio.h>\n\nint main(void) {\n    puts("Hello, C!");\n    return 0;\n}\n',
  cpp: '#include <iostream>\n\nint main() {\n    std::cout << "Hello, C++!\\n";\n}\n',
  python: 'print("Hello, Python!")\n'
};

function renderPlayground({ languages }, language = 'c') {
  document.title = 'L-UP · 自由练习';
  const available = languages.includes(language);
  playgroundState = { available, languages, language, pending: false, result: null };
  page.innerHTML = `<section class="playground">
    <div class="heading"><h1>自由练习</h1><button class="secondary" id="playground-save" title="保存到此浏览器">${icon('save')}保存草稿</button></div>
    <div class="code-actions"><label>编程语言 <select id="playground-language">
      ${Object.keys(playgroundExamples).map(id => `<option value="${id}" ${id === language ? 'selected' : ''}>${id === 'python' ? 'Python (MicroPython)' : codeLanguages[id].label}</option>`).join('')}
    </select></label></div>
    ${available ? '' : '<div class="notice" role="status">隔离运行器不可用。请使用包含运行器的 Windows x64 便携版。</div>'}
    ${renderCodeEditor(codeLanguages[language].label)}
    ${renderCodeInput()}
    <div class="code-actions">
      <button class="primary" id="playground-run">${icon('play')}${language === 'python' ? '运行' : '编译运行'}</button>
      <small id="playground-save-status" role="status"></small>
    </div>
    <div id="code-result" aria-live="polite"></div>
  </section>`;
  prepareCodeEditor(localStorage.getItem(`lup-playground-${language}`) ?? playgroundExamples[language]);
  lucide.createIcons();
  updatePlayground();
}

function savePlayground(notify = false) {
  const status = page.querySelector('#playground-save-status');
  const value = codeEditor().value;
  const error = codeDraftError(value);
  if (error) {
    status.textContent = error;
    return;
  }
  try {
    localStorage.setItem(`lup-playground-${playgroundState.language}`, value);
    status.textContent = notify ? '草稿已保存到此浏览器' : '';
  } catch {
    status.textContent = '未能保存到此浏览器';
  }
}

function updatePlayground() {
  const { available, pending, result } = playgroundState;
  page.querySelector('#playground-run').disabled = !available || pending || !codeEditor().value.trim();
  page.querySelector('#playground-language').disabled = pending;
  page.querySelector('#code-result').innerHTML = renderCodeResult(result);
}

async function runPlayground() {
  const state = playgroundState;
  const source = codeEditor().value;
  const input = page.querySelector('#code-input').value;
  if (!state.available || state.pending || !source.trim()) return;
  state.pending = true;
  state.result = { kind: 'pending' };
  updatePlayground();
  let result;
  try {
    result = await request('/api/code/playground', { language: state.language, code: source, input }, 'POST', 35000);
  } catch (error) {
    result = { kind: 'error', message: error.status ? error.message : '无法取得运行结果，请重试' };
  } finally {
    state.pending = false;
    if (view === 'practice' && playgroundState === state) {
      state.result = codeEditor().value === source && page.querySelector('#code-input').value === input ? result : null;
      updatePlayground();
    }
  }
}

function prepareCodeEditor(value) {
  // Set the value as plain text, preserving leading newlines and literal closing tags.
  codeEditor().value = value;
  updateCodeSize(value);
  updateCodeLines(value);
  applyCodeFontSize(localStorage.getItem('code-font-size') ?? 16);
}

function updateCodeSize(value) {
  const size = page.querySelector('#code-size');
  if (!size) return;
  const length = [...value].length;
  size.textContent = `${length} / ${codeLimit}`;
  size.classList.toggle('over-limit', length > codeLimit);
}

function codeEditor() {
  return page.querySelector('#code');
}

function updateCodeLines(value = codeEditor()?.value ?? '') {
  const editor = codeEditor();
  const gutter = page.querySelector('#code-lines');
  if (!editor || !gutter) return;
  const count = Math.max(1, value.split('\n').length);
  gutter.innerHTML = Array.from({ length: count }, (_, index) =>
    `<span data-line="${index + 1}">${index + 1}</span>`).join('');
  const line = value.slice(0, editor.selectionStart).split('\n').length;
  gutter.querySelector(`[data-line="${line}"]`)?.classList.add('active');
  gutter.scrollTop = editor.scrollTop;
}

function syncCodeEditorView() {
  const editor = codeEditor();
  const gutter = page.querySelector('#code-lines');
  if (!editor || !gutter) return;
  gutter.scrollTop = editor.scrollTop;
  updateCodeLines(editor.value);
}

function applyCodeFontSize(value) {
  const editor = page.querySelector('.code-editor');
  if (!editor) return;
  const size = Math.min(20, Math.max(13, Number(value) || 16));
  editor.style.setProperty('--code-font-size', `${size}px`);
  const select = page.querySelector('#code-font-size');
  if (select) select.value = String(size);
  localStorage.setItem('code-font-size', String(size));
}

function updateCodeSearchMode(replace = false) {
  const panel = page.querySelector('#code-search-panel');
  if (!panel) return;
  panel.hidden = false;
  const replaceInput = page.querySelector('#code-replace-input');
  const one = page.querySelector('#code-replace-one');
  const all = page.querySelector('#code-replace-all');
  if (replaceInput) replaceInput.hidden = !replace;
  if (one) one.hidden = !replace;
  if (all) all.hidden = !replace;
  page.querySelector('#code-search-input')?.focus();
}

function closeCodeSearch() {
  const panel = page.querySelector('#code-search-panel');
  if (panel) panel.hidden = true;
  codeEditor()?.focus();
}

function findCodeMatch() {
  const editor = codeEditor();
  const input = page.querySelector('#code-search-input');
  if (!editor || !input || !input.value) return false;
  const term = input.value;
  const start = editor.selectionEnd;
  let index = editor.value.indexOf(term, start);
  if (index < 0) index = editor.value.indexOf(term, 0);
  if (index < 0) return false;
  editor.focus();
  editor.setSelectionRange(index, index + term.length);
  updateCodeLines(editor.value);
  return true;
}

function replaceCodeMatch(all = false) {
  const editor = codeEditor();
  const search = page.querySelector('#code-search-input')?.value ?? '';
  const replacement = page.querySelector('#code-replace-input')?.value ?? '';
  if (!editor || !search) return;
  if (all) {
    if (!editor.value.includes(search)) return;
    editor.value = editor.value.split(search).join(replacement);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  const selected = editor.value.slice(editor.selectionStart, editor.selectionEnd);
  if (selected !== search) {
    findCodeMatch();
    return;
  }
  const start = editor.selectionStart;
  editor.setRangeText(replacement, start, editor.selectionEnd, 'end');
  editor.dispatchEvent(new Event('input', { bubbles: true }));
}

async function toggleCodeFullscreen() {
  const editor = page.querySelector('.code-editor');
  if (!editor) return;
  try {
    if (document.fullscreenElement === editor) await document.exitFullscreen();
    else if (editor.requestFullscreen) await editor.requestFullscreen();
    else editor.classList.toggle('is-fullscreen');
  } catch {
    editor.classList.toggle('is-fullscreen');
  }
  updateCodeFullscreenButton();
}

function updateCodeFullscreenButton() {
  const button = page.querySelector('#code-fullscreen');
  if (!button) return;
  const active = document.fullscreenElement === page.querySelector('.code-editor') ||
    page.querySelector('.code-editor')?.classList.contains('is-fullscreen');
  button.title = active ? '退出全屏' : '全屏编辑';
  button.setAttribute('aria-label', button.title);
  button.innerHTML = icon(active ? 'minimize-2' : 'maximize-2');
  lucide.createIcons({ attrs: { 'aria-hidden': 'true' } });
}

function codeShortcut(event) {
  const editor = event.target?.id === 'code' ? event.target : null;
  const command = event.ctrlKey || event.metaKey;
  if (!command) return false;
  const key = event.key.toLowerCase();
  if (key === 's' && editor) {
    event.preventDefault();
    if (view === 'practice') savePlayground(true);
    else if (session?.error) showFailure(session);
    else if (session) flush(session);
    return true;
  }
  if (key === 'enter' && editor) {
    event.preventDefault();
    if (view === 'practice') {
      if (!event.shiftKey) runPlayground();
    } else if (session) {
      if (event.shiftKey) runCode('judge');
      else runCode(page.querySelector('#code-sample') ? 'sample' : 'run');
    }
    return true;
  }
  if (key === 'f' && editor) {
    event.preventDefault();
    updateCodeSearchMode(false);
    return true;
  }
  if (key === 'h' && editor) {
    event.preventDefault();
    updateCodeSearchMode(true);
    return true;
  }
  return false;
}

const pointNames = { text: '正文', example: '示例', exercise: '练习' };

function originalText(point) {
  const lesson = session.current;
  return point === 'exercise' ? lesson.exercise?.prompt : lesson[point];
}

function anchoredQuote(point) {
  const source = originalText(point);
  return typeof source === 'string' ? source.slice(0, 240) : '';
}

function noteDocumentFromText(value) {
  return {
    version: 1,
    blocks: String(value ?? '').replace(/\r\n?/g, '\n').split('\n')
      .map(text => ({ type: 'paragraph', children: [{ text, marks: [] }] }))
  };
}

function noteInlineHtml(children) {
  return children.map(child => {
    let html = escape(child.text).replace(/\n/g, '<br>');
    if (child.marks?.includes('highlight')) html = `<mark>${html}</mark>`;
    if (child.marks?.includes('italic')) html = `<em>${html}</em>`;
    if (child.marks?.includes('bold')) html = `<strong>${html}</strong>`;
    return html;
  }).join('');
}

function noteContentHtml(content, body) {
  const document = content?.version === 1 && Array.isArray(content.blocks) ? content : noteDocumentFromText(body);
  const output = [];
  for (let index = 0; index < document.blocks.length; index++) {
    const block = document.blocks[index];
    if (block.type === 'list-item') {
      const tag = block.ordered ? 'ol' : 'ul';
      const items = [];
      while (index < document.blocks.length && document.blocks[index].type === 'list-item' &&
          document.blocks[index].ordered === block.ordered) {
        items.push(`<li>${noteInlineHtml(document.blocks[index].children)}</li>`);
        index++;
      }
      index--;
      output.push(`<${tag}>${items.join('')}</${tag}>`);
    } else if (block.type === 'heading') {
      output.push(`<h${block.level}>${noteInlineHtml(block.children)}</h${block.level}>`);
    } else {
      output.push(`<p>${noteInlineHtml(block.children)}</p>`);
    }
  }
  return output.join('');
}

function noteEditorInline(node, marks = []) {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ? [{ text: node.nodeValue, marks }] : [];
  if (node.nodeType !== Node.ELEMENT_NODE) return [];
  if (node.tagName === 'BR') return [{ text: '\n', marks: [...marks] }];
  const next = [...marks];
  if (['B', 'STRONG'].includes(node.tagName)) next.push('bold');
  if (['I', 'EM'].includes(node.tagName)) next.push('italic');
  if (node.tagName === 'MARK') next.push('highlight');
  return [...node.childNodes].flatMap(child => noteEditorInline(child, [...new Set(next)]));
}

function noteEditorDocument() {
  const editor = document.querySelector('#note-editor');
  const blocks = [];
  const add = (element, type = 'paragraph') => {
    const children = noteEditorInline(element);
    const safeChildren = children.length ? children : [{ text: '', marks: [] }];
    blocks.push(type === 'heading' ?
      { type, level: Number(element.tagName.slice(1)), children: safeChildren } :
      { type, children: safeChildren });
  };
  const collect = parent => {
    let inline = [];
    const flush = () => {
      if (inline.length) blocks.push({ type: 'paragraph', children: inline });
      inline = [];
    };
    for (const node of parent.childNodes) {
      // Typing in an empty editor can leave inline nodes directly under the editor.
      if (node.nodeType === Node.TEXT_NODE || ['B', 'STRONG', 'I', 'EM', 'MARK', 'SPAN', 'BR'].includes(node.nodeName)) {
        inline.push(...noteEditorInline(node));
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      flush();
      if (['UL', 'OL'].includes(node.tagName)) {
        for (const item of node.children) {
          const children = noteEditorInline(item);
          blocks.push({ type: 'list-item', ordered: node.tagName === 'OL',
            children: children.length ? children : [{ text: '', marks: [] }] });
        }
      } else if (/^H[1-3]$/.test(node.tagName)) {
        add(node, 'heading');
      } else if ([...node.children].some(child => ['UL', 'OL', 'H1', 'H2', 'H3'].includes(child.tagName))) {
        collect(node);
      } else {
        add(node);
      }
    }
    flush();
  };
  collect(editor);
  while (blocks.length > 1 && !blocks.at(-1).children.some(child => child.text)) blocks.pop();
  if (!blocks.length) blocks.push({ type: 'paragraph', children: [{ text: '', marks: [] }] });
  return { version: 1, blocks };
}

function setNoteEditor(content, body) {
  const editor = document.querySelector('#note-editor');
  if (!editor) return;
  editor.innerHTML = noteContentHtml(content, body);
}

function highlightSelection(editor) {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed || !editor.contains(selection.anchorNode) ||
      !editor.contains(selection.focusNode)) return;
  const range = selection.getRangeAt(0);
  const backward = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: node => node.nodeName === 'BR' || (node.nodeType === Node.TEXT_NODE && node.length) ?
      NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
  });
  const parts = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!range.intersectsNode(node)) continue;
    if (node.nodeName === 'BR') {
      parts.push({ node });
      continue;
    }
    const start = range.startContainer === node ? range.startOffset : 0;
    const end = range.endContainer === node ? range.endOffset : node.length;
    if (start < end) parts.push({ node, start, end });
  }
  const textParts = parts.filter(part => part.start !== undefined);
  if (!textParts.length) return;
  const highlighted = node => node.parentElement.closest('mark');
  const remove = textParts.every(({ node }) => highlighted(node));
  const selected = parts.map(({ node, start, end }) => {
    if (start === undefined) return node;
    if (end < node.length) node.splitText(end);
    return start ? node.splitText(start) : node;
  });
  const wrap = node => {
    const mark = document.createElement('mark');
    node.before(mark);
    mark.append(node);
  };
  if (remove) {
    const selectedNodes = new Set(selected);
    const marks = new Set();
    for (const node of selected) {
      for (let parent = node.parentElement; parent !== editor; parent = parent.parentElement) {
        if (parent.tagName === 'MARK') marks.add(parent);
      }
    }
    // Unwrap every selected mark ancestor, retaining highlights on unselected leaves.
    const keep = [];
    walker.currentNode = editor;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!selectedNodes.has(node) && marks.has(highlighted(node))) keep.push(node);
    }
    for (const mark of marks) mark.replaceWith(...mark.childNodes);
    keep.forEach(wrap);
  } else {
    for (const node of selected) if (!highlighted(node)) wrap(node);
  }
  const first = selected[0];
  const last = selected.at(-1);
  const next = document.createRange();
  if (first.nodeName === 'BR') next.setStartBefore(first);
  else next.setStart(first, 0);
  if (last.nodeName === 'BR') next.setEndAfter(last);
  else next.setEnd(last, last.length);
  const { startContainer, startOffset, endContainer, endOffset } = next;
  if (backward) selection.setBaseAndExtent(endContainer, endOffset, startContainer, startOffset);
  else selection.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset);
  editor.normalize();
}

function bookmarkFor(lesson = session.current, point) {
  return session.bookmarks.find(item => item.lesson === lesson.id && item.point === point);
}

function anchorTools(point) {
  if (demo) return '';
  const saved = bookmarkFor(session.current, point);
  return `<div class="anchor-tools" data-anchor="${point}">
    <button class="anchor-button" data-bookmark="${point}" aria-pressed="${Boolean(saved)}"
      title="${saved ? '取消收藏原文' : '收藏原文'}">${icon(saved ? 'bookmark-check' : 'bookmark')}${saved ? '已收藏' : '收藏'}</button>
    <button class="anchor-button" data-note="${point}" title="为这段原文写笔记">${icon('notebook-pen')}写笔记</button>
  </div>`;
}

function renderOrganize(data) {
  organizeData = data;
  const point = item => `${escape(item.lessonTitle)} · ${pointNames[item.point] ?? item.point}`;
  const noteList = data.notes.length ? `<ul class="organize-list">${data.notes.map(note => `
    <li><div><strong>${escape(note.title)} · ${point(note)}</strong><blockquote>${escape(note.quote)}</blockquote>
      <div class="note-content">${noteContentHtml(note.content, note.body)}</div>
      <time>${new Date(note.updated).toLocaleString('zh-CN', { hour12: false })}</time></div>
      <div class="organize-actions"><button class="secondary" data-open-anchor="${escape(note.version)}" data-anchor-lesson="${escape(note.lesson)}" data-anchor-point="${escape(note.point)}">${icon('locate-fixed')}回原文</button>
        <button class="secondary" data-edit-note="${escape(note.id)}">${icon('pencil')}编辑</button>
        <button class="secondary" data-delete-note="${escape(note.id)}">${icon('trash-2')}删除</button></div></li>`).join('')}</ul>` :
    '<p class="organize-empty">还没有笔记。阅读正文时可以直接添加。</p>';
  const bookmarkList = data.bookmarks.length ? `<ul class="organize-list">${data.bookmarks.map(item => `
    <li><div><strong>${escape(item.title)} · ${point(item)}</strong><blockquote>${escape(item.quote)}</blockquote>
      <time>${new Date(item.created).toLocaleString('zh-CN', { hour12: false })}</time></div>
      <button class="secondary" data-open-anchor="${escape(item.version)}" data-anchor-lesson="${escape(item.lesson)}" data-anchor-point="${escape(item.point)}">${icon('locate-fixed')}回原文</button></li>`).join('')}</ul>` :
    '<p class="organize-empty">还没有收藏。收藏会保留到对应课程版本的原文位置。</p>';
  const mistakeList = data.mistakes.length ? `<ul class="organize-list">${data.mistakes.map(item => `
    <li><div><strong>${escape(item.title)} · ${escape(item.lessonTitle)}</strong><p>${escape(item.prompt)}</p>
      <small>最近一次提交错误 · 错误 ${item.wrongCount} 次</small></div>
      <button class="primary" data-open-anchor="${escape(item.version)}" data-anchor-lesson="${escape(item.lesson)}" data-anchor-point="exercise">${icon('rotate-ccw')}重练</button></li>`).join('')}</ul>` :
    '<p class="organize-empty">还没有错题。只有正式提交后的错误会进入这里，未提交草稿不会计入。</p>';
  const history = data.submissions.length ? `<div class="history-table">${data.submissions.map(item => `
    <div class="history-row"><span>${escape(item.title)} · ${escape(item.lessonTitle)}</span><span>${item.correct ? '正确' : '错误'}</span>
      <span>${item.question ? escape(item.prompt) : ''}</span><time>${new Date(item.submitted).toLocaleString('zh-CN', { hour12: false })}</time>
      <button class="secondary" data-open-anchor="${escape(item.version)}" data-anchor-lesson="${escape(item.lesson)}" data-anchor-point="exercise">${icon('locate-fixed')}查看</button></div>`).join('')}</div>` :
    '<p class="organize-empty">还没有正式提交记录。保存草稿不会出现在这里。</p>';
  document.title = '学习整理 · L-UP';
  page.innerHTML = `<section id="organize">
    <div class="heading"><div><h1>学习整理</h1><p class="page-lead">把原文旁的笔记、收藏、错题和提交记录放在一起。</p></div>
      <button class="secondary" data-export-notes title="导出排版笔记">${icon('download')}导出笔记</button></div>
    <div class="organize-grid">
      <section><div class="heading sub"><h2>我的笔记</h2><span>${data.notes.length} 条</span></div>${noteList}</section>
      <section><div class="heading sub"><h2>我的收藏</h2><span>${data.bookmarks.length} 条</span></div>${bookmarkList}</section>
      <section><div class="heading sub"><h2>错题重练</h2><span>${data.mistakes.length} 道</span></div>${mistakeList}</section>
      <section class="organize-history"><div class="heading sub"><h2>历史提交</h2><span>${data.submissions.length} 次</span></div>${history}</section>
    </div>
  </section>`;
  lucide.createIcons();
}

function reviewPhaseLabel(phase) {
  return phase === 'delayed' ? '延迟回忆' : '首次掌握';
}

function reviewCardHtml(item) {
  return `<article class="review-card" data-review-card="${escape(item.version)}:${escape(item.question)}"
      data-review-version="${escape(item.version)}" data-review-question="${escape(item.question)}"
      data-review-published="${item.published}">
    <div class="heading sub"><div><strong>${escape(item.title)} · ${escape(item.lessonTitle)}</strong>
      <small>${item.reviews ? reviewPhaseLabel(item.phase) : '首次复习'} · ${item.reviews} 次复习</small></div>
      <span>${escape(item.question)}</span></div>
    <p class="review-prompt">${escape(item.prompt)}</p>
    <fieldset class="review-options">
      <legend>先独立选择答案</legend>
      ${item.options.map((option, index) => `<label><input type="radio" name="review-${escape(item.version)}-${escape(item.question)}" value="${index}">
        <span>${escape(option)}</span></label>`).join('')}
    </fieldset>
    <button class="primary" data-review-submit>${icon('send')}提交回忆</button>
    <div class="review-result" data-review-result hidden></div>
  </article>`;
}

function renderReview(data) {
  reviewData = data;
  document.title = '复习与评估 · L-UP';
  const cards = data.length ? `<div class="review-list">${data.map(reviewCardHtml).join('')}</div>` :
    `<section class="empty review-empty"><div class="shelf" aria-hidden="true">${icon('calendar-check')}</div>
      <h2>现在没有到期复习</h2><p>新的复习卡会在题目解锁后出现，完成一次复习后按结果安排下一次时间。</p>
      <button class="secondary" data-go="library">${icon('library-big')}回课程库</button></section>`;
  page.innerHTML = `<section id="review">
    <div class="heading"><div><h1>复习与评估</h1>
      <p class="page-lead">${data.length ? `有 ${data.length} 个知识点到期，先作答再查看答案。` : '复习结果只保存在本机学习库。'}</p></div>
      ${data.length ? `<span class="review-count">${data.length} 个到期</span>` : ''}</div>
    ${cards}
  </section>`;
  lucide.createIcons();
}

async function submitReviewCard(button) {
  const card = button.closest('[data-review-card]');
  const selected = card?.querySelector('input[type=radio]:checked');
  if (!card || !selected) {
    alertBox.textContent = '请先独立选择一个答案。';
    alertBox.hidden = false;
    return;
  }
  button.disabled = true;
  const version = card.dataset.reviewVersion;
  const question = card.dataset.reviewQuestion;
  try {
    const result = await request(`/api/review/${version}/${question}`, {
      published: Number(card.dataset.reviewPublished), choice: Number(selected.value)
    }, 'POST');
    card.querySelector('fieldset').disabled = true;
    button.hidden = true;
    const resultBox = card.querySelector('[data-review-result]');
    resultBox.innerHTML = `<strong>${icon(result.correct ? 'circle-check' : 'circle-x')}
      ${result.correct ? '回答正确' : '回答错误'} · 本次${reviewPhaseLabel(result.phase)}</strong>
      <p>正确答案：${escape(result.options[result.answer])}</p>
      ${result.explanation ? `<p>${escape(result.explanation)}</p>` : '<p>这道题没有附加解析。</p>'}
      <small>下一次复习：${escape(new Date(result.due).toLocaleString('zh-CN', { hour12: false }))} ·
        ${result.nextPhase === 'delayed' ? '进入延迟回忆' : '继续首次掌握'}</small>`;
    resultBox.hidden = false;
    lucide.createIcons();
  } catch (error) {
    button.disabled = false;
    alertBox.textContent = error.status ? error.message : '复习结果暂时无法保存，请重试。';
    alertBox.hidden = false;
  }
}

function noteDialog(note = null, point = null) {
  const dialog = document.querySelector('#note-dialog');
  const title = dialog.querySelector('#note-title');
  const editor = dialog.querySelector('#note-editor');
  const anchor = dialog.querySelector('#note-anchor');
  const lesson = note?.lesson ? session?.lessons?.find(item => item.id === note.lesson) ??
    (note ? { title: note.lessonTitle } : null) : session?.current;
  const source = note?.quote ?? (point && anchoredQuote(point));
  dialog.dataset.noteId = note?.id ?? '';
  dialog.dataset.noteVersion = note?.version ?? session?.id ?? '';
  dialog.dataset.noteRevision = note?.revision ?? '';
  dialog.dataset.noteLesson = note?.lesson ?? session?.current?.id ?? '';
  dialog.dataset.notePoint = note?.point ?? point ?? 'text';
  title.textContent = note ? '编辑笔记' : '为原文写笔记';
  anchor.textContent = `${lesson?.title ?? ''} · ${pointNames[dialog.dataset.notePoint] ?? dialog.dataset.notePoint}：${source ?? ''}`;
  dialog.querySelector('#note-quote').value = note?.quote ?? '';
  setNoteEditor(note?.content, note?.body ?? '');
  dialog.querySelector('#note-block').value = 'p';
  dialog.querySelector('#note-error').hidden = true;
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  dialog.oncancel = event => {
    if (dialog.querySelector('form').inert) event.preventDefault();
  };
  lucide.createIcons();
  dialog.showModal();
  editor.focus();
}

async function saveNoteForm(event) {
  if (event.target.id !== 'note-form') return;
  event.preventDefault();
  const dialog = event.target.closest('dialog');
  const form = event.target;
  if (form.inert) return;
  const errorBox = form.querySelector('#note-error');
  errorBox.hidden = true;
  const content = noteEditorDocument();
  const body = content.blocks.map(block => block.children.map(child => child.text).join('')).join('\n');
  const id = dialog.dataset.noteId;
  const version = dialog.dataset.noteVersion || session?.id;
  if (!version || !body.trim()) {
    errorBox.textContent = '请先填写笔记内容。';
    errorBox.hidden = false;
    return;
  }
  const payload = id ? { published: session?.published ?? courses.find(item => item.id === version)?.published,
    revision: Number(dialog.dataset.noteRevision), content } :
    { published: session.published, lesson: dialog.dataset.noteLesson, point: dialog.dataset.notePoint,
      quote: dialog.querySelector('#note-quote').value || undefined, content };
  form.inert = true;
  form.setAttribute('aria-busy', 'true');
  try {
    const saved = await request(`/api/versions/${version}/notes${id ? `/${id}` : ''}`, payload, id ? 'PUT' : 'POST');
    dialog.close();
    if (session?.id === version) {
      if (id) session.notes = session.notes.map(item => item.id === id ? { ...item, ...saved } : item);
      else session.notes = [saved, ...session.notes];
      renderStudy();
      lucide.createIcons();
    } else navigate('organize', false, id ? '笔记已更新' : '笔记已保存');
  } catch (error) {
    errorBox.textContent = error.status ? error.message : '笔记暂时无法保存，请重试。';
    errorBox.hidden = false;
  } finally {
    form.inert = false;
    form.removeAttribute('aria-busy');
  }
}

async function toggleBookmark(point) {
  if (!session || demo) return;
  const lesson = session.current;
  const current = bookmarkFor(lesson, point);
  try {
    const payload = { published: session.published, lesson: lesson.id, point,
      ...(current ? {} : { quote: anchoredQuote(point) }) };
    await request(`${session.url}bookmarks`, payload, current ? 'DELETE' : 'POST');
  } catch (error) {
    // Keep the visible state unchanged when a stale page loses the race.
    alertBox.textContent = error.status ? error.message : '收藏状态暂时无法保存，请重试。';
    alertBox.hidden = false;
    return;
  }
  session.bookmarks = current ? session.bookmarks.filter(item => !(item.lesson === lesson.id && item.point === point)) :
    [...session.bookmarks, { lesson: lesson.id, point, quote: anchoredQuote(point), created: Date.now() }];
  renderStudy();
  lucide.createIcons();
}

function openAnchor(version, lesson, point) {
  if (session?.id === version) {
    const target = session.lessons.find(item => item.id === lesson);
    if (!target || target.locked) return;
    session.progress.value = { ...session.progress.value, lesson, point, offset: 0 };
    renderStudy();
    page.querySelector(`[data-point=${point}]`)?.scrollIntoView({ block: 'start' });
    return;
  }
  navigate(version, false, '', false, { lesson, point });
}

function renderStudy() {
  const { id, lessons, current, drafts, progress } = session;
  const { read, completed } = progress.value;
  const course = courses.find(c => c.id === id);
  const index = lessons.indexOf(current);
  const { exercise } = current;
  const refs = current.webRefs;
  const stage = session.stages.find(s => s.lessons.includes(current.id));
  const passed = stage?.passed && stage === session.stages.at(-1);
  const returnTo = routeId ? `routes/${routeId}` : 'library';
  const returnLabel = routeId ? '返回学习路线' : '返回课程库';
  document.title = `${current.title} · ${course.title} · L-UP`;
  page.innerHTML = `<div class="reader">
    <aside>
      <button class="back" data-go="${returnTo}">${icon('arrow-left')}${returnLabel}</button>
      <h2>${escape(course.title)}</h2>
      ${demo ? '' : `<small class="version">版本 ${escape(id)}</small>`}
      <div class="caption">课程目录 <span>已读 ${read.length} / ${lessons.length}</span></div>
      <div class="chapters">${lessons.map((lesson, i) => chapter(lesson, i, index, read)).join('')}</div>
      ${courses.length > 1 ? `<div class="switch"><div class="caption">${routeId ? '单独学习其他课程' : '切换课程'}</div>
      ${courses.filter(c => c.id !== id).map(c => `<button data-course="${escape(c.id)}">
        ${icon('book-open')}<span>${escape(c.title)}${demo ? '' : `<small>版本 ${escape(c.id)}</small>`}</span>${icon('chevron-right')}</button>`).join('')}</div>` : ''}
    </aside>
    <article>
      <div class="toolbar"><span>第 ${index + 1} 节 / 共 ${lessons.length} 节</span>
        ${demo ? '' : `<button id="explain" title="AI 讲解" aria-label="AI 讲解">${icon('message-circle-question')}</button>
          <button data-pack-export="${escape(id)}" title="导出课程" aria-label="导出课程">${icon('download')}</button>`}
        <span role="status" id="status"></span>
        <button id="save" title="手动保存" aria-label="手动保存">${icon('save')}</button>
      </div>
      <section data-point="text"><h1>${escape(current.title)}</h1>
        ${anchorTools('text')}
        ${refs ? '<small>网页资料 · 通用 AI 生成，内容与答案请自行核对</small>' :
          course.category?.startsWith('PDF 图表课 · ') ? `<small>${session.pdfSource?.figure ?
            'PDF 图表 · 通用 AI 根据文字依据生成，内容与答案请对照原图核查' :
            '离线包只保留 PDF 页号，不含原图；请对照原 PDF 阅读和答题。'}</small>` :
          ['ai', 'pack-ai'].includes(course.source) ? '<small>通用 AI 生成 · 未联网取材，内容与答案请自行核对</small>' : ''}
        ${renderPdfFigure(id, current.pdfRefs, session.pdfSource)}
        ${webCitedText(current.text, refs?.paragraphs, refs)}</section>
      ${current.example ? `<section data-point="example"><h3>示例</h3>${anchorTools('example')}${webCitedText(current.example, refs?.example, refs, 'pre')}
        ${current.note ? webCitedText(current.note, refs?.summary, refs) : ''}</section>` : ''}
      ${renderExercise(exercise, refs)}
      ${renderPdfSources(current.pdfRefs, session.pdfSource)}
      ${renderWebSources(refs, session.webExcerpts)}
      ${stageStatus(stage)}
      <footer><button data-index="${index - 1}" ${index ? '' : 'disabled'}>${icon('chevron-left')}上一节</button>
        <button id="read" aria-pressed="${read.includes(current.id)}">${icon('circle-check')}${read.includes(current.id) ? '已读' : '标记已读'}</button>
        <button data-index="${index + 1}" ${!lessons[index + 1] || lessons[index + 1].locked ? 'disabled' : ''}>下一节${icon('chevron-right')}</button>
      </footer>
      ${read.length === lessons.length || passed ? `<div class="finish">
        ${completed ? `<strong>${icon('book-open-check')}阅读已完成</strong>` :
          read.length === lessons.length ? `<span>已读完全部 ${lessons.length} 节</span><button class="primary" id="complete">${icon('check')}完成阅读</button>` :
          `<span>已读 ${read.length} / ${lessons.length} 节</span>`}
        ${completed || passed ? `<button data-go="${returnTo}">${returnLabel} ${icon('arrow-right')}</button>` : ''}
      </div>` : ''}
    </article>
  </div>`;
  if (exercise?.type === 'code') {
    prepareCodeEditor(drafts[exercise.id].value ?? '');
    const input = page.querySelector('#code-input');
    if (input) input.value = session.codeInputs?.get(exercise.id) ?? '';
    if (session.codeAction?.question === exercise.id && session.codeAction.mode === 'sample' && page.querySelector('#code-sample'))
      page.querySelector('#code-sample').value = String(session.codeAction.sample);
    updateCodeControls();
  } else if (exercise?.type === 'open') {
    const editor = page.querySelector('#open-answer');
    editor.value = drafts[exercise.id].value ?? '';
  }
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
  const status = session.error ? '保存失败' : session.writing ? '保存中…' :
    session.dirty.size ? '待保存' : session.scrollPatch ? '阅读中' : '已保存';
  if (el.textContent !== status) el.textContent = status;
}

function change(key, value) {
  const s = session;
  if (s.error?.invalid && s.error.key === key) {
    s.error = null;
    alertBox.hidden = true;
  }
  s.resources.get(key).value = value;
  s.dirty.add(key);
  clearTimeout(s.timer);
  if (!s.error && !s.writing) s.timer = setTimeout(() => flush(s), 450);
  updateStatus();
}

function clearScroll(s) {
  clearTimeout(s.scrollTimer);
  s.scrollPatch = null;
}

function position(patch) {
  const s = session;
  const previous = s.progress.value;
  const next = { ...previous, ...s.scrollPatch, ...patch };
  clearScroll(s);
  if (Object.keys(next).some(key => next[key] !== previous[key])) {
    change('progress', { ...next, viewport: [innerWidth, innerHeight] });
  }
  else updateStatus();
}

function describe(s, key, value) {
  if (key === 'progress') {
    if (!value) return '未开始';
    const lesson = s.lessons.find(item => item.id === value.lesson);
    const read = s.lessons.filter(item => value.read.includes(item.id)).map(item => item.title);
    const point = { text: '讲解', example: '示例', exercise: '练习' }[value.point];
    return `${lesson.title} · ${point}（位置 ${value.offset}），已读：${read.join('、') || '无'}${value.completed ? ' · 阅读已完成' : ''}`;
  }
  const { exercise } = s.lessons.find(item => item.exercise && `drafts/${item.exercise.id}` === key);
  if (exercise.type === 'code') return `${exercise.prompt}\n${value || '无待交草稿'}`;
  return `${exercise.prompt} ${value === null ? '已提交，无待交草稿' : exercise.options[value]}`;
}

function showFailure(s) {
  const { key, current } = s.error;
  if (s.error.gone) {
    alertBox.innerHTML = '课程版本已删除或记录已更新，本页修改无法保存。<button data-resolve="discard">放弃本页修改并返回课程库</button>';
    alertBox.hidden = false;
    return;
  }
  if (s.error.invalid) {
    const lesson = s.lessons.find(item => item.exercise && `drafts/${item.exercise.id}` === key);
    alertBox.textContent = `「${lesson.title}」未保存：${s.error.invalid}。修改后将自动重试。`;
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
    const invalid = typeof value === 'string' && codeDraftError(value);
    if (invalid) {
      s.error = { key, invalid };
      showFailure(s);
      return false;
    }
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
  if (s === session && s.scrollPatch) position({});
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
    clearScroll(s);
    s.dirty.clear();
    s.error = null;
    return navigate('library');
  }
  const { key, current } = s.error;
  if (current) {
    const state = s.resources.get(key);
    state.revision = current.revision;
    if (action === 'remote') {
      if (key === 'progress') clearScroll(s);
      state.value = current.value;
      s.dirty.delete(key);
      // The other window may have submitted the draft or entered a newly unlocked lesson.
      if (s.stages.length) {
        s.error = null;
        alertBox.hidden = true;
        return navigate(routeId ? `routes/${routeId}/${s.id}` : s.id);
      }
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

async function submitAnswer() {
  const s = session;
  const q = s.current.exercise;
  const draft = s.drafts[q.id];
  if (!q.graded || draft.value === null) return;
  switching = page.inert = true;
  const button = page.querySelector('#submit-answer');
  button.textContent = '提交中…';
  try {
    if (!(await flush(s))) return showFailure(s);
    const data = await request(s.url + `attempts/${q.id}`, {
      revision: draft.revision, choice: draft.value, published: s.published
    }, 'POST');
    // Another window may have moved the reader while this question was open.
    session = newSession(s.id, { ...data, progress: s.progress });
    session.ai = s.ai;
    alertBox.hidden = true;
    renderStudy();
    lucide.createIcons();
    page.querySelector('.assessment').scrollIntoView({ block: 'nearest' });
    const latest = session.attempts.filter(a => a.question === q.id).at(-1);
    if (session.ai?.review && latest) {
      await requestFeedback(q, { attempt: latest.revision, choice: latest.choice },
        { kind: 'objective', correct: Boolean(latest.correct) }, true);
    }
  } catch (error) {
    if ([404, 410].includes(error.status)) {
      s.error = { gone: true };
      showFailure(s);
    } else {
      alertBox.innerHTML = `${error.status === 409 ? escape(error.message) : '无法确认提交结果。请重试提交或重新打开课程核对记录。'}
        <button data-go="${routeId ? `routes/${routeId}/` : ''}${escape(s.id)}">重新打开课程</button>`;
      alertBox.hidden = false;
    }
  } finally {
    switching = page.inert = false;
    if (button.isConnected) button.textContent = '重试提交';
    trackPosition();
  }
}

async function navigate(target, nextDemo = demo, notice = '', makeup = false, anchor = null) {
  if (switching) return;
  if (page.querySelector('#generation[data-dirty]') && !window.confirm('尚有未保存的修改，放弃修改并离开？')) return;
  switching = true;
  page.inert = true;
  try {
    if (session && !(await flush(session))) return;
    // A slash keeps the route namespace separate from valid course IDs such as "routes".
    const path = !nextDemo && /^routes\/(?:([a-f0-9-]{36})(?:\/([\w-]+))?)?$/.exec(target);
    const generation = !nextDemo && /^generate\/(custom|pdf|[a-f0-9-]{36})?$/.exec(target);
    const jobs = generation && await request('/api/generations');
    if (generation?.[1]) {
      const index = jobs.findIndex(item => item.id === generation[1] && (item.pdf || item.web));
      if (index !== -1) jobs[index] = await request(`/api/generations/${generation[1]}`);
    }
    const ai = generation || (!nextDemo && target === 'ai/') ? await request('/api/ai') : null;
    const web = !nextDemo && ['web/', 'web/settings'].includes(target) ? await request('/api/web') : null;
    const practice = !nextDemo && target === 'practice/' ? await request('/api/code/status') : null;
    const organizePage = !nextDemo && target === 'organize' ? await request('/api/organize') : null;
    const reviewPage = !nextDemo && target === 'review' ? await request('/api/review/due') : null;
    const jobWeb = jobs && jobs.some(item => item.id === generation[1] && item.web && !item.version && !item.busy) ?
      await request('/api/web') : null;
    const catalog = path && !path[2] ? await request('/api/routes') : null;
    const nextCourses = catalog?.courses ?? await request(`${base(nextDemo)}/courses`);
    const course = nextCourses.find(c => c.id === (path ? path[2] : target));
    const source = path ? `/api/routes/${path[1]}` : base(nextDemo);
    if (path?.[2] && !course) throw Object.assign(new Error('课程已删除，请重新查看路线'), { status: 404 });
    const data = course && await request(`${source}/versions/${course.id}/study`);
    const studyAI = course && !nextDemo ? await request('/api/ai') : null;
    demo = nextDemo;
    courses = nextCourses;
    routeId = catalog ? (catalog.routes.find(r => r.id === path[1]) ?? catalog.routes[0])?.id : path?.[1];
    view = course ? 'study' : catalog ? 'routes' : generation ? 'generate' : ai ? 'ai' : practice ? 'practice' :
      web ? (target === 'web/settings' ? 'web-settings' : 'web') :
        organizePage ? 'organize' : reviewPage ? 'review' : target === 'library' ? 'library' : 'home';
    session = course ? newSession(course.id, data) : null;
    if (session) session.ai = studyAI;
    if (session && anchor) {
      const targetLesson = session.lessons.find(item => item.id === anchor.lesson);
      if (targetLesson && !targetLesson.locked) {
        const value = { ...session.progress.value, lesson: anchor.lesson, point: anchor.point, offset: 0 };
        session.progress.value = value;
        session.resources.get('progress').value = value;
        session.dirty.add('progress');
      }
    }
    retry = null;
    alertBox.hidden = true;
    renderHeader();
    if (session) {
      if (makeup) {
        const stage = data.stages.find(s => !s.passed);
        const pending = data.lessons.find(l => stage?.questions.includes(l.exercise?.id) && !stage.correct.includes(l.exercise.id));
        if (pending) position({ lesson: pending.id, point: 'exercise', offset: 0 });
      }
      renderStudy();
    } else if (catalog) renderRoutes(page, catalog, routeId, notice, navigate);
    else if (generation) renderGeneration(page, jobs, generation[1], ai, navigate, notice, jobWeb);
    else if (ai) renderAI(page, ai);
    else if (web) renderWeb(page, web, view === 'web-settings', notice);
    else if (practice) renderPlayground(practice);
    else if (organizePage) renderOrganize(organizePage);
    else if (reviewPage) renderReview(reviewPage);
    else renderLibrary(notice);
    lucide.createIcons();
    if (session && anchor) await flush(session);
    scrollTo(0, session?.progress.value.offset ?? 0);
    const saved = session?.progress.value;
    if (!makeup && saved?.viewport !== undefined &&
        (saved.viewport === null || saved.viewport[0] !== innerWidth || saved.viewport[1] !== innerHeight)) {
      const anchor = page.querySelector(`[data-point=${saved.point}]`);
      if (anchor) scrollBy(0, anchor.getBoundingClientRect().top -
        page.querySelector('.toolbar').getBoundingClientRect().bottom - 10);
    }
    // A shorter layout can clamp the restored offset. Opening it is not a new edit.
    if (session) session.restoredOffset = Math.round(scrollY);
    if (makeup) page.querySelector('[data-point=exercise]')?.scrollIntoView({ block: 'center' });
    const hash = catalog ? `routes/${routeId ?? ''}` : path || ai || web || practice ? target : `${demo ? 'demo/' : ''}${course?.id ?? view}`;
    history.replaceState(null, '', `#${hash}`);
    if (generation) return { jobs, ai };
  } catch (error) {
    retry = () => navigate(target, nextDemo, notice, makeup, anchor);
    alertBox.innerHTML = [403, 404, 409].includes(error.status) && target.startsWith('routes/') ?
      `${escape(error.message)}<button data-go="routes/">查看路线</button>` :
      target === 'ai/' ? '暂时无法打开 AI 设置，请检查本地服务。<button id="retry">重试</button>' :
      '暂时无法打开学习库，请检查本地服务。<button id="retry">重试</button>';
    alertBox.hidden = false;
  } finally {
    switching = false;
    page.inert = false;
    page.setAttribute('aria-busy', 'false');
  }
}

async function exportVersion(id, button) {
  const course = courses.find(c => c.id === id);
  const current = session;
  if (current) {
    switching = page.inert = true;
    try {
      if (!(await flush(current))) return showFailure(current);
    } finally {
      switching = page.inert = false;
    }
  }
  openPackExport({ ...course, published: current?.published ?? course.published }, button);
}

async function exportNotes(button) {
  button.disabled = true;
  try {
    const response = await fetch('/api/notes/export');
    if (!response.ok) throw new Error('导出失败');
    const blob = await response.blob();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'l-up-notes.html';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  } catch {
    alertBox.textContent = '笔记暂时无法导出，请重试。';
    alertBox.hidden = false;
  } finally {
    button.disabled = false;
  }
}

document.addEventListener('mousedown', event => {
  if (event.target.closest('[data-note-command]')) event.preventDefault();
});

document.addEventListener('change', event => {
  if (event.target.id !== 'note-block') return;
  const editor = document.querySelector('#note-editor');
  if (!editor) return;
  editor.focus();
  document.execCommand('formatBlock', false, event.target.value.toUpperCase());
});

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
  else if (button.dataset.noteCommand) {
    const editor = document.querySelector('#note-editor');
    if (!editor) return;
    editor.focus();
    const command = button.dataset.noteCommand;
    if (command === 'bold') document.execCommand('bold');
    else if (command === 'italic') document.execCommand('italic');
    else if (command === 'highlight') highlightSelection(editor);
    else if (command === 'unordered') document.execCommand('insertUnorderedList');
    else if (command === 'ordered') document.execCommand('insertOrderedList');
  }
  else if (button.hasAttribute('data-export-notes')) exportNotes(button);
  else if (button.hasAttribute('data-review-submit')) submitReviewCard(button);
  else if (button.dataset.openAnchor) {
    openAnchor(button.dataset.openAnchor, button.dataset.anchorLesson, button.dataset.anchorPoint);
  } else if (button.dataset.editNote) {
    const note = organizeData?.notes.find(item => item.id === button.dataset.editNote);
    if (note) noteDialog(note);
  } else if (button.dataset.deleteNote) {
    const note = organizeData?.notes.find(item => item.id === button.dataset.deleteNote);
    if (note && window.confirm('删除这条笔记？')) {
      request(`/api/versions/${note.version}/notes/${note.id}`,
        { published: courses.find(item => item.id === note.version)?.published, revision: note.revision }, 'DELETE')
        .then(() => navigate('organize', false, '笔记已删除'))
        .catch(error => {
          alertBox.textContent = error.status ? error.message : '笔记暂时无法删除，请重试。';
          alertBox.hidden = false;
        });
    }
  } else if (button.dataset.bookmark) {
    toggleBookmark(button.dataset.bookmark);
  } else if (button.dataset.note) {
    const point = button.dataset.note;
    const selected = window.getSelection()?.toString().trim();
    const quote = selected && originalText(point)?.includes(selected) ? selected : '';
    noteDialog(null, point);
    document.querySelector('#note-quote').value = quote;
    document.querySelector('#note-anchor').textContent =
      `${session.current.title} · ${pointNames[point]}：${quote || anchoredQuote(point)}`;
  } else if (button.id === 'note-cancel') {
    document.querySelector('#note-dialog').close();
  }
  else if (button.dataset.delete) confirmDeletion(button.dataset.delete);
  else if (!demo && button.dataset.packExport) exportVersion(button.dataset.packExport, button);
  else if (!demo && button.hasAttribute('data-pack-import')) {
    openPackImport(notice => navigate('library', false, notice));
  }
  else if (!demo && button.hasAttribute('data-records-export')) {
    exportLearningRecords(button).catch(error => {
      alertBox.textContent = error.status ? error.message : '学习记录暂时无法导出，请重试。';
      alertBox.hidden = false;
    });
  }
  else if (!demo && button.hasAttribute('data-records-import')) {
    openLearningRecordsImport(notice => navigate('library', false, notice));
  }
  else if (publish) openPublisher(publish === 'import', notice => navigate('library', false, notice));
  else if (resolve) resolveError(resolve);
  else if (go === 'demo' || go === 'exit') navigate('home', go === 'demo');
  else if (go || course) navigate(go || course, demo, '', button.hasAttribute('data-makeup'));
  else if (button.dataset.webCite) {
    const source = document.getElementById(`web-citation-${button.dataset.webCite}`);
    source.open = true;
    source.querySelector('summary').focus({ preventScroll: true });
    source.scrollIntoView({ block: 'nearest' });
  }
  else if (button.dataset.feedback) askFeedback();
  else if (button.id === 'self-assess') {
    const q = session.current.exercise;
    const key = `self/${q.id}`;
    const state = session.resources.get(key);
    state.value = !Boolean(state.value);
    session.selfAssessments[q.id] = state;
    session.dirty.add(key);
    flush(session);
    renderStudy();
    lucide.createIcons();
  }
  else if (button.id === 'submit-answer') submitAnswer();
  else if (button.id === 'code-search') updateCodeSearchMode(false);
  else if (button.id === 'code-replace') updateCodeSearchMode(true);
  else if (button.id === 'code-search-next') findCodeMatch();
  else if (button.id === 'code-replace-one') replaceCodeMatch(false);
  else if (button.id === 'code-replace-all') replaceCodeMatch(true);
  else if (button.id === 'code-search-close') closeCodeSearch();
  else if (button.id === 'code-fullscreen') toggleCodeFullscreen();
  else if (button.id === 'code-custom-run') runCode('run');
  else if (button.id === 'playground-run') runPlayground();
  else if (button.id === 'playground-save') savePlayground(true);
  else if (button.id === 'code-run' || button.id === 'code-judge') runCode(button.id === 'code-run' ? 'sample' : 'judge');
  else if (button.id === 'explain') explainLesson(session.current.text, navigate);
  else if (button.id === 'save') {
    if (session.error) return showFailure(session);
    flush(session);
  } else if (index !== undefined || button.id === 'read' || button.id === 'complete') {
    const { lessons, current, progress } = session;
    if (index !== undefined) {
      if (!lessons[index] || lessons[index].locked) return;
      session.restoredOffset = undefined;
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

function editDraft(value) {
  change(`drafts/${session.current.exercise.id}`, value);
  position({ point: 'exercise' });
  document.querySelector('#draft').textContent = value === '' ? '仅保存草稿' : '草稿 · 未提交';
  const submit = page.querySelector('#submit-answer');
  if (submit) submit.disabled = false;
  if (session.error) showFailure(session);
}

function editCodeIndent(event) {
  if (event.target.id !== 'code' || switching) return;
  if (codeShortcut(event)) return;
  if (!['Tab', 'Enter'].includes(event.key)) return;
  event.preventDefault();
  const editor = event.target;
  const { value } = editor;
  const start = editor.selectionStart;
  const end = editor.selectionEnd;
  const indent = '    ';
  if (event.key === 'Enter' && start === end) {
    const lineStart = value.lastIndexOf('\n', start - 1) + 1;
    const currentLine = value.slice(lineStart, start);
    const prefix = currentLine.match(/^[\t ]*/)?.[0] ?? '';
    const trimmed = currentLine.trimEnd();
    const extra = /[{([]$/.test(trimmed) ? indent : '';
    const close = /^\s*[})\]]/.test(value.slice(start));
    const nextIndent = close && extra ? prefix : prefix + extra;
    event.preventDefault();
    editor.setRangeText(`\n${nextIndent}`, start, end, 'end');
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  if (event.key === 'Enter') {
    const lineStart = value.lastIndexOf('\n', start - 1) + 1;
    const prefix = value.slice(lineStart, start).match(/^[\t ]*/)?.[0] ?? '';
    editor.setRangeText(`\n${prefix}`, start, end, 'end');
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  if (event.key === 'Tab' && start === end) {
    if (!event.shiftKey) {
      editor.setRangeText(indent, start, end, 'end');
    } else {
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      const prefix = value.slice(lineStart, start);
      const spaces = prefix.match(/ {1,4}$/)?.[0].length ?? 0;
      const remove = prefix.endsWith('\t') ? 1 : spaces;
      if (remove) editor.setRangeText('', start - remove, start, 'end');
    }
  } else {
    const blockStart = value.lastIndexOf('\n', start - 1) + 1;
    const blockEnd = value.indexOf('\n', end) === -1 ? value.length : value.indexOf('\n', end);
    const lines = value.slice(blockStart, blockEnd).split('\n');
    const changed = event.shiftKey
      ? lines.map(line => line.startsWith('\t') ? line.slice(1) :
        line.slice(Math.min(line.match(/^ */)?.[0].length ?? 0, indent.length)))
      : lines.map(line => indent + line);
    editor.setRangeText(changed.join('\n'), blockStart, blockEnd, 'select');
  }
  editor.dispatchEvent(new Event('input', { bubbles: true }));
}

page.addEventListener('keydown', editCodeIndent);
page.addEventListener('keydown', event => {
  if (event.target.id === 'code') {
    if (event.key === 'Escape' && !page.querySelector('#code-search-panel')?.hidden) closeCodeSearch();
    return;
  }
  if (event.target.id === 'code-search-input' && event.key === 'Enter') {
    event.preventDefault();
    findCodeMatch();
  }
  if (event.target.id === 'code-replace-input' && event.key === 'Enter') {
    event.preventDefault();
    replaceCodeMatch(false);
  }
});
document.addEventListener('submit', saveNoteForm);
const noteEditor = document.querySelector('#note-editor');
noteEditor.addEventListener('paste', event => {
  event.preventDefault();
  if (event.clipboardData) document.execCommand('insertText', false, event.clipboardData.getData('text/plain'));
});
noteEditor.addEventListener('drop', event => event.preventDefault());

page.addEventListener('input', event => {
  if (switching) return;
  const { id, value } = event.target;
  if (id === 'code-input') {
    if (view === 'practice') {
      if (!playgroundState.pending) playgroundState.result = null;
      updatePlayground();
    } else if (session) {
      (session.codeInputs ??= new Map()).set(session.current.exercise.id, value);
      updateCodeControls();
    }
    return;
  }
  if (id !== 'code' && id !== 'open-answer') return;
  if (id === 'code') {
    updateCodeSize(event.target.value);
    updateCodeLines(event.target.value);
    if (view === 'practice') {
      savePlayground();
      if (!playgroundState.pending) playgroundState.result = null;
      updatePlayground();
      return;
    }
  }
  editDraft(value);
  if (!session.codeAction?.pending) session.codeAction = null;
  updateCodeControls();
});

page.addEventListener('change', event => {
  if (event.target.id === 'playground-language') {
    savePlayground();
    renderPlayground(playgroundState, event.target.value);
    page.querySelector('#playground-language').focus();
    return;
  }
  if (event.target.id === 'code-sample') return updateCodeControls();
  if (event.target.id === 'code-font-size') return applyCodeFontSize(event.target.value);
  if (event.target.name !== 'answer' || switching) return;
  editDraft(Number(event.target.value));
});

page.addEventListener('keyup', event => {
  if (event.target.id === 'code') updateCodeLines(event.target.value);
});

page.addEventListener('click', event => {
  if (event.target.id === 'code-lines') codeEditor()?.focus();
});

page.addEventListener('scroll', event => {
  if (event.target?.id === 'code') syncCodeEditorView();
}, true);

document.addEventListener('selectionchange', () => {
  if (document.activeElement?.id === 'code') updateCodeLines();
});

document.addEventListener('fullscreenchange', updateCodeFullscreenButton);

function trackPosition() {
  const s = session;
  if (!s || switching || s.error?.gone) return;
  const offset = Math.max(0, Math.round(scrollY));
  if (offset === s.restoredOffset || offset === s.scrollPatch?.offset) return;
  s.restoredOffset = undefined;
  clearTimeout(s.scrollTimer);
  if (offset === s.progress.value.offset) {
    s.scrollPatch = null;
  } else {
    const sections = [...page.querySelectorAll('[data-point]')];
    const point = sections.findLast(el => el.getBoundingClientRect().top < innerHeight / 2)?.dataset.point;
    s.scrollPatch = { offset, point: point ?? 'text' };
    // Scroll pauses must not postpone saving a draft or an explicit reading change.
    s.scrollTimer = setTimeout(() => flush(s), 1500);
  }
  updateStatus();
}
window.addEventListener('scroll', trackPosition);
window.addEventListener('beforeunload', event => {
  if (session?.dirty.size || session?.scrollPatch || page.querySelector('#generation[data-dirty]')) {
    event.preventDefault();
    event.returnValue = true;
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && session) flush(session);
});
const hash = location.hash.slice(1);
navigate(hash.replace(/^demo\//, ''), hash.startsWith('demo/'));
