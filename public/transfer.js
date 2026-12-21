import { escape, icon, request } from './shared.js';

const dialog = document.querySelector('#course-transfer');
const learningDialog = document.querySelector('#learning-transfer');
const limit = 32 * 1024 * 1024;
const differences = { progress: '阅读位置或已读状态', drafts: '未交草稿', attempts: '提交历史', passes: '阶段通过' };
const letter = index => String.fromCharCode(65 + index);
const date = time => new Date(time).toLocaleString('zh-CN', { hour12: false });
class PackFileError extends Error {}
const metadata = (title, course, version, total, stages) =>
  `<div class="pack-meta"><strong>${escape(title)}</strong><small>课程 ${escape(course)} · 版本 ${escape(version)}</small>
    <small>${total} 节 · ${stages ? `${stages} 个考核阶段` : '无考核'}</small></div>`;

function open(title, editor, action, glyph, target = dialog) {
  target.innerHTML = `<form>
    <div class="dialog-bar"><h2 id="transfer-title">${title}</h2></div>
    <div class="editor">${editor}<p class="pack-alert" role="alert" hidden></p></div>
    <div class="dialog-bar">
      <button type="button" data-cancel>取消</button>
      <button class="primary" type="submit">${icon(glyph)}<span>${action}</span></button>
    </div>
  </form>`;
  const form = target.querySelector('form');
  const submit = form.querySelector('[type=submit]');
  const alert = form.querySelector('[role=alert]');
  const cancel = form.querySelector('[data-cancel]');
  cancel.onclick = () => target.close();
  target.oncancel = event => { if (form.inert) event.preventDefault(); };
  lucide.createIcons();
  target.showModal();
  async function run(label, work) {
    if (form.inert) return;
    const caption = submit.querySelector('span');
    const before = caption.textContent;
    caption.textContent = label;
    form.inert = true;
    form.setAttribute('aria-busy', 'true');
    alert.hidden = true;
    try {
      await work();
    } catch (error) {
      alert.textContent = error.status || error instanceof PackFileError ? error.message
        : '暂时无法确认结果，请检查本地服务；重新预览可核对是否已导入。';
      alert.hidden = false;
      alert.scrollIntoView({ block: 'nearest' });
      return false;
    } finally {
      if (caption.textContent === label) caption.textContent = before;
      form.inert = false;
      form.removeAttribute('aria-busy');
    }
    return true;
  }
  return { form, submit, cancel, run, target };
}

export function openPackExport(course, trigger) {
  const { id, title, published, total, stages } = course;
  const { form, cancel, run } = open('导出课程', `
    ${metadata(title, course.course, id, total, stages)}
    <fieldset class="pack-modes"><legend>导出范围</legend>
      <label><input type="radio" name="scope" value="course" checked>仅课程</label>
      <label><input type="radio" name="scope" value="records">携带本版学习记录</label>
    </fieldset>
    <small>两种包均含正文、示例、题目、标准答案、解析和考核规则，不含其他版本、路线、AI 配置或对话。</small>
    ${course.pdf ? '<small>PDF 课的引用页号随包导出；不含原 PDF、文件名或摘录快照。生成内容可能转述或复现资料，文件未加密，分享前请核对。</small>' : ''}
    ${course.web ? '<small>引用标题、网址、读取时间和段号随包导出，不含摘录快照。网址可能含查询参数，正文可能转述资料；文件未加密，分享前请核对。</small>' : ''}
    <p class="pack-warning" hidden>包含个人数据：阅读位置、已读与阅读完成状态、草稿（含代码）、提交历史和考核通过记录。文件未加密，请谨慎分享。</p>
  `, '下载离线包', 'download');
  cancel.focus();
  form.onchange = () => {
    form.querySelector('.pack-warning').hidden = form.elements.scope.value !== 'records';
  };
  form.onsubmit = event => {
    event.preventDefault();
    run('正在准备…', async () => {
      const records = form.elements.scope.value === 'records';
      const pack = await request(`/api/versions/${id}/pack`, { records, published }, 'POST', 30000);
      const url = URL.createObjectURL(new Blob([JSON.stringify(pack)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${id}${records ? '.lup-records.json' : '.lup-course.json'}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      dialog.close();
      trigger.focus({ preventScroll: true });
    });
  };
}

function summary(title, data) {
  const { position, offset, read, completed, drafts, submissions, passed, latest } = data;
  return `<section class="pack-summary"><h3>${title}</h3>
    <dl><dt>位置</dt><dd>${position ? `${escape(position)}（${offset} px）` : '未开始'}</dd>
      <dt>阅读</dt><dd>已读 ${read} 节${completed ? ' · 已完成' : ''}</dd>
      <dt>草稿</dt><dd>${drafts.length} 道</dd>
      <dt>提交</dt><dd>${submissions} 次${latest ? `<small>最后：${escape(latest.title)} · ${letter(latest.choice)} · ${latest.correct ? '正确' : '错误'} · ${escape(date(latest.submitted))}</small>` : ''}</dd>
      <dt>通过</dt><dd>${passed.length ? `第 ${passed.join('、')} 阶段` : '无'}</dd></dl>
    ${drafts.length ? `<details><summary>查看草稿</summary><ul>${drafts.map(d => d.code !== undefined ?
      `<li>${escape(d.title)} · C 代码<pre><code>${escape(d.code)}</code></pre></li>` :
      `<li>${escape(d.title)} · ${letter(d.choice)} · ${escape(d.option)}</li>`).join('')}</ul></details>` : ''}
  </section>`;
}

const previewMessages = {
  install: '将安装此课程版本。',
  keep: '此版本已存在，本次不改变任何学习记录。',
  restore: '此版本已存在，将恢复包内学习记录。',
  merge: '同一课程版本。可兼容的学习记录会合并；其他课程、版本与路线不变。'
};

function resolveItems(conflicts) {
  if (!conflicts.length) return '';
  return `<div class="pack-conflicts"><h3>有 ${conflicts.length} 项需要选择</h3>
    ${conflicts.map((item, index) => `<fieldset><legend>${escape(item.title)}</legend><div class="pack-choices">
      ${[['local', '本机', item.local], ['incoming', '包内', item.incoming]].map(([side, title, value]) =>
        `<label><input type="radio" name="pick-${index}" value="${side}" required>
          <span><strong>${title}</strong><small>${escape(value)}</small></span></label>`).join('')}
    </div></fieldset>`).join('')}</div>`;
}

export function openPackImport(onImported) {
  const { form, submit, cancel, run } = open('导入离线包', `
    <label id="pack-file">选择课程包 · UTF-8 JSON，最大 32 MiB
      <input type="file" name="pack" accept=".json,application/json" required>
    </label>
    <div id="pack-preview" hidden></div>
  `, '预览课程包', 'file-search');
  const fileInput = form.elements.pack;
  const picker = form.querySelector('#pack-file');
  const preview = form.querySelector('#pack-preview');
  let pack;
  let plan;
  function buttonLabel(label) {
    submit.querySelector('span').textContent = label;
  }
  function reset() {
    pack = plan = null;
    picker.hidden = false;
    preview.hidden = true;
    preview.replaceChildren();
    form.querySelector('[role=alert]').hidden = true;
    submit.disabled = false;
    buttonLabel('预览课程包');
  }
  fileInput.onchange = reset;
  const choices = () => new FormData(form);
  form.onchange = () => {
    const data = choices();
    submit.disabled = plan?.conflicts?.some((_, index) => !data.has(`pick-${index}`)) ?? false;
  };
  fileInput.focus();
  form.onsubmit = async event => {
    event.preventDefault();
    if (form.inert) return;
    let stale = false;
    const wasPreview = !plan;
    const ok = await run(wasPreview ? '正在检查…' : '正在导入…', async () => {
      if (!plan) {
        const file = fileInput.files[0];
        if (file.size > limit) throw new PackFileError('文件过大，最多 32 MiB');
        let content;
        try {
          content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
        } catch {
          throw new PackFileError('无法读取文件，请检查文件和 UTF-8 编码');
        }
        try {
          pack = JSON.parse(content);
        } catch {
          throw new PackFileError('无效的 JSON，请检查课程包文件');
        }
        if (!pack || typeof pack !== 'object' || Array.isArray(pack)) throw new PackFileError('不支持的课程包格式');
        plan = await request('/api/course-packs/preview', pack, 'POST', 30000);
        preview.innerHTML = `
          ${metadata(plan.title, plan.course, plan.version, plan.total, plan.stages)}
          <p>${plan.incoming ? '携带本版学习记录' : '仅课程'}</p>
          <p>${previewMessages[plan.action]}</p>
          ${plan.action === 'merge' && plan.legacy ? '<small>旧包缺少完整的变更信息，无法判断的新旧差异请逐项核对。</small>' : ''}
          ${plan.action === 'merge' && (plan.newAttempts || plan.sharedAttempts) ?
            `<p>加入 ${plan.newAttempts} 次提交，${plan.sharedAttempts} 次共有提交只保留一次。</p>` : ''}
          ${plan.local && plan.differences.length ? `<p>不同项：${plan.differences.map(key => differences[key]).join('、')}</p>` : ''}
          ${resolveItems(plan.conflicts ?? [])}
          ${plan.incoming ? `<div class="pack-compare">${plan.local ? summary('本机记录', plan.local) : ''}
            ${summary('包内记录', plan.incoming)}</div>` : ''}
          <button class="pack-reselect" type="button">${icon('file-search')}重选文件</button>`;
        preview.querySelector('.pack-reselect').onclick = () => {
          fileInput.value = '';
          reset();
          fileInput.focus();
        };
        picker.hidden = true;
        preview.hidden = false;
        lucide.createIcons();
        submit.disabled = Boolean(plan.conflicts?.length);
        buttonLabel({ install: '确认导入', keep: '完成', restore: '恢复本版记录', merge: '确认合并本版记录' }[plan.action]);
      } else {
        try {
          const data = choices();
          const result = await request('/api/course-packs/import', {
            pack, token: plan.token, choices: Object.fromEntries(
              (plan.conflicts ?? []).map(({ key }, index) => [key, data.get(`pick-${index}`)])
            )
          }, 'POST', 30000);
          dialog.close();
          onImported({
            install: `已导入版本 ${result.version}`, keep: `版本 ${result.version} 已存在，记录未改变`,
            restore: `已恢复版本 ${result.version} 的学习记录`, merge: `已合并版本 ${result.version} 的学习记录`
          }[result.action]);
        } catch (error) {
          stale = true;
          throw error;
        }
      }
    });
    if (stale) {
      const alert = form.querySelector('[role=alert]');
      reset();
      alert.hidden = false;
    } else if (ok && wasPreview) (plan.action === 'merge' ? cancel : submit).focus({ preventScroll: true });
  };
}

function downloadJSON(data, filename, trigger) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json'
  }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  trigger?.focus({ preventScroll: true });
}

export async function exportRoutes(trigger) {
  const data = await request('/api/routes/export');
  downloadJSON(data, 'l-up-routes.json', trigger);
}

export function openRouteImport(onImported) {
  const { form, run, target } = open('导入学习路线', `
    <label>选择路线文件 · UTF-8 JSON，最多 100 条路线
      <input type="file" name="file" accept=".json,application/json" required>
    </label>
    <small>路线中的课程版本必须已存在；同一 ID 且内容相同的路线会跳过，内容不同的路线会作为新路线导入。</small>
  `, '导入路线', 'route', learningDialog);
  const input = form.elements.file;
  input.focus();
  form.onsubmit = event => {
    event.preventDefault();
    run('正在导入…', async () => {
      const file = input.files[0];
      if (!file || file.size > 128 * 1024) throw new PackFileError('文件过大或未选择文件');
      let pack;
      try {
        pack = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
      } catch {
        throw new PackFileError('无法读取路线文件，请检查 JSON 和 UTF-8 编码');
      }
      const result = await request('/api/routes/import', pack, 'POST');
      target.close();
      onImported(`已导入 ${result.imported.length} 条路线${result.skipped.length ? `，跳过 ${result.skipped.length} 条重复路线` : ''}`);
    });
  };
}

export async function exportLearningRecords(trigger) {
  const data = await request('/api/learning-records/export', undefined, 'GET', 30000);
  downloadJSON(data, 'l-up-learning-records.json', trigger);
}

function recordsSummary(item) {
  const data = item.incoming ?? item.local;
  if (!data) return '';
  return `<small>${data.position ? `位置：${escape(data.position)}（${data.offset} px）` : '未开始'} ·
    已读 ${data.read} 节${data.completed ? ' · 已完成' : ''} · 草稿 ${data.drafts.length} 道 ·
    提交 ${data.submissions} 次 · 通过 ${data.passed.length ? `第 ${data.passed.join('、')} 阶段` : '无'}</small>`;
}

function recordConflictChoices(conflicts) {
  if (!conflicts.length) return '';
  return `<div class="pack-conflicts"><h3>有 ${conflicts.length} 项需要选择</h3>
    ${conflicts.map((item, index) => `<fieldset><legend>${escape(item.title)}</legend><div class="pack-choices">
      ${[['local', '本机', item.local], ['incoming', '文件', item.incoming]].map(([side, title, value]) =>
        `<label><input type="radio" name="record-pick-${index}" value="${side}" required>
          <span><strong>${title}</strong><small>${escape(value)}</small></span></label>`).join('')}
    </div></fieldset>`).join('')}</div>`;
}

export function openLearningRecordsImport(onImported) {
  const { form, submit, run, target } = open('导入学习记录', `
    <label id="learning-record-file">选择学习记录文件 · UTF-8 JSON，最大 32 MiB
      <input type="file" name="file" accept=".json,application/json" required>
    </label>
    <div id="learning-record-preview" hidden></div>
  `, '预览记录', 'file-search', learningDialog);
  const input = form.elements.file;
  const preview = form.querySelector('#learning-record-preview');
  let pack;
  let plan;
  const alert = form.querySelector('[role=alert]');
  const reset = () => {
    pack = plan = null;
    input.disabled = false;
    preview.hidden = true;
    preview.replaceChildren();
    submit.querySelector('span').textContent = '预览记录';
    submit.disabled = false;
    alert.hidden = true;
  };
  input.onchange = reset;
  form.onchange = () => {
    if (!plan) return;
    submit.disabled = plan.conflicts.some((_, index) => !new FormData(form).has(`record-pick-${index}`));
  };
  input.focus();
  form.onsubmit = event => {
    event.preventDefault();
    const first = !plan;
    run(first ? '正在检查…' : '正在导入…', async () => {
      if (first) {
        const file = input.files[0];
        if (!file || file.size > limit) throw new PackFileError('文件过大或未选择文件');
        try {
          pack = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
        } catch {
          throw new PackFileError('无法读取学习记录文件，请检查 JSON 和 UTF-8 编码');
        }
        plan = await request('/api/learning-records/preview', pack, 'POST', 30000);
        preview.innerHTML = `
          <p>${plan.courses.length ? `识别到 ${plan.courses.length} 门本机课程的记录。` : '没有找到可合并的本机课程记录。'}</p>
          ${plan.courses.map(item => `<section class="pack-summary"><h3>${escape(item.title)} · ${escape(item.version)}</h3>
            <p>${item.action === 'keep' ? '本机记录已包含相同内容，无需改变。' : '将合并本机与文件中的记录。'}</p>
            ${recordsSummary(item)}</section>`).join('')}
          ${plan.missing.length ? `<p class="pack-warning">文件中的 ${plan.missing.length} 门课程未安装，已跳过：${plan.missing.map(escape).join('、')}</p>` : ''}
          ${recordConflictChoices(plan.conflicts)}
        `;
        input.disabled = true;
        preview.hidden = false;
        submit.querySelector('span').textContent = plan.conflicts.length ? '确认合并' : '导入记录';
        submit.disabled = Boolean(plan.conflicts.length);
        lucide.createIcons();
      } else {
        const data = new FormData(form);
        const result = await request('/api/learning-records/import', {
          pack,
          token: plan.token,
          choices: Object.fromEntries(plan.conflicts.map((item, index) =>
            [item.key, data.get(`record-pick-${index}`)]))
        }, 'POST', 30000);
        target.close();
        onImported(`已导入 ${result.imported.length} 门课程的学习记录${result.missing.length ? `，跳过 ${result.missing.length} 门未安装课程` : ''}`);
      }
    });
  };
}
