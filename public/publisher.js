import { codeCaseLimits, codeLanguages, validCodeCaseText } from './code-draft.js';

const dialog = document.querySelector('#publisher');
const form = dialog.querySelector('form');
const manual = form.querySelector('#manual-fields');
const files = form.querySelector('#file-fields');
const lessons = form.querySelector('#lessons');
const add = form.querySelector('#add-lesson');
const submit = form.querySelector('[type=submit]');
const errorBox = form.querySelector('#publish-error');

function numberLessons() {
  const count = lessons.childElementCount;
  [...lessons.children].forEach((item, index) => {
    item.querySelector('h3').textContent = `第 ${index + 1} 节`;
    item.querySelector('[data-remove]').disabled = count === 1;
    item.querySelector('.stage-break').hidden = index === 0;
    if (!index) item.elements.newStage.checked = false;
  });
  add.disabled = count >= 100;
}

const choices = options => options.value.trim().split('\n').map(s => s.trim());
const caseGroups = { samples: '公开样例', hidden: '隐藏用例' };

function updateCaseGroup(group) {
  const name = group.dataset.caseGroup;
  const rows = group.querySelector('.case-list').children;
  group.querySelector('[data-case-add]').disabled = rows.length >= codeCaseLimits[name];
  [...rows].forEach((row, index) => {
    const label = `${caseGroups[name]} ${index + 1}`;
    row.setAttribute('aria-label', label);
    row.querySelector('.case-title').textContent = label;
    const remove = row.querySelector('[data-case-remove]');
    remove.disabled = rows.length === 1;
    remove.title = `删除${label}`;
    remove.setAttribute('aria-label', remove.title);
  });
}

function appendCase(group) {
  const row = document.querySelector('#code-case-template').content.cloneNode(true).firstElementChild;
  group.querySelector('.case-list').append(row);
  updateCaseGroup(group);
  return row;
}

function updateCaseFields(lesson) {
  const { autoJudge, exerciseType, language } = lesson.elements;
  const supported = exerciseType.value === 'code' && language.value === 'c';
  autoJudge.closest('label').hidden = autoJudge.disabled = !supported;
  const cases = lesson.querySelector('.case-fields');
  cases.hidden = cases.disabled = !supported || !autoJudge.checked;
  if (!cases.hidden) {
    for (const group of cases.querySelectorAll('[data-case-group]')) {
      if (!group.querySelector('.case-row')) appendCase(group);
    }
    lucide.createIcons();
  }
}

lessons.addEventListener('click', event => {
  const button = event.target.closest('[data-case-add], [data-case-remove]');
  if (!button || button.matches(':disabled')) return;
  const group = button.closest('[data-case-group]');
  if (button.hasAttribute('data-case-add')) {
    const row = appendCase(group);
    lucide.createIcons();
    row.querySelector('[data-case-input]').focus();
  } else {
    const row = button.closest('.case-row');
    const next = row.nextElementSibling ?? row.previousElementSibling;
    row.remove();
    updateCaseGroup(group);
    next.querySelector('[data-case-input]').focus();
  }
});

lessons.addEventListener('change', event => {
  const { name } = event.target;
  if (!['exerciseType', 'language', 'autoJudge'].includes(name)) return;
  const lesson = event.target.closest('.lesson-fields');
  if (name === 'exerciseType') {
    const choiceFields = lesson.querySelector('.choice-fields');
    const openFields = lesson.querySelector('.open-fields');
    const codeFields = lesson.querySelector('.code-fields');
    const isCode = event.target.value === 'code';
    const isOpen = event.target.value === 'open';
    choiceFields.hidden = choiceFields.disabled = isCode || isOpen;
    openFields.hidden = openFields.disabled = !isOpen;
    codeFields.hidden = codeFields.disabled = !isCode;
    lesson.elements.prompt.required = isCode || isOpen;
  }
  updateCaseFields(lesson);
});

lessons.addEventListener('input', event => {
  if (event.target.name !== 'options') return;
  const { answer, options } = event.target.closest('.lesson-fields').elements;
  answer.length = 1;
  choices(options).slice(0, 8).forEach((text, i) => {
    if (text) answer.add(new Option(`${String.fromCharCode(65 + i)} · ${text}`, i));
  });
});

function appendLesson() {
  const item = document.querySelector('#lesson-template').content.cloneNode(true);
  const language = item.querySelector('[name=language]');
  for (const [id, { label }] of Object.entries(codeLanguages)) language.add(new Option(label, id));
  lessons.append(item);
  numberLessons();
  lucide.createIcons();
}

add.addEventListener('click', () => {
  appendLesson();
  lessons.lastElementChild.querySelector('input').focus();
});
dialog.addEventListener('click', event => {
  if (event.target.closest('[data-close]')) dialog.close();
  if (event.target.closest('[data-remove]')) {
    event.target.closest('.lesson-fields').remove();
    numberLessons();
  }
});
dialog.addEventListener('cancel', event => {
  if (form.inert) event.preventDefault();
});
form.addEventListener('invalid', event => {
  const details = event.target.closest('details');
  if (details) details.open = true;
}, true);

function codeCases(item, lessonNumber) {
  return Object.fromEntries(Object.entries(caseGroups).map(([name, label]) => {
    const rows = item.querySelectorAll(`[data-case-group="${name}"] .case-row`);
    const values = [...rows].map((row, index) => {
      const input = row.querySelector('[data-case-input]').value;
      const output = row.querySelector('[data-case-output]').value;
      if (!validCodeCaseText(input) || !validCodeCaseText(output)) {
        throw new Error(`第 ${lessonNumber} 节 · ${label} ${index + 1}：输入和预期输出均须为不超过 2 KiB 的有效文本。`);
      }
      return { input, output };
    });
    return [name, values];
  }));
}

function courseData() {
  const { title, category, course, version } = form.elements;
  return {
    title: title.value.trim(), category: category.value.trim() || undefined,
    course: course.value, version: version.value,
    lessons: [...lessons.children].map((item, i) => {
      const { heading, text, example, note, exerciseType, language, autoJudge, rubric, prompt, options, answer, explanation, newStage } = item.elements;
      const question = { id: `q-${i + 1}`, prompt: prompt.value.trim() };
      let exercise;
      if (exerciseType.value === 'code') {
        exercise = { ...question, type: 'code', language: language.value };
        if (language.value === 'c' && autoJudge.checked) exercise.cases = codeCases(item, i + 1);
      } else if (exerciseType.value === 'open') {
        exercise = { ...question, type: 'open', rubric: rubric.value.trim() };
      } else if (prompt.value || options.value || explanation.value) {
        exercise = {
          ...question, options: choices(options),
          answer: answer.value === '' ? undefined : Number(answer.value),
          explanation: explanation.value || undefined
        };
      }
      return {
        id: `lesson-${i + 1}`, title: heading.value.trim(), text: text.value,
        newStage: newStage.checked || undefined,
        example: example.value || undefined, note: note.value || undefined, exercise
      };
    })
  };
}

export function openPublisher(importing, onPublished) {
  form.reset();
  lessons.replaceChildren();
  errorBox.hidden = true;
  manual.hidden = manual.disabled = importing;
  files.hidden = files.disabled = !importing;
  dialog.querySelector('h2').textContent = importing ? '导入 JSON' : '新建课程';
  const action = importing ? '导入课程' : '创建课程';
  submit.textContent = action;
  if (!importing) {
    manual.querySelector('details').open = false;
    form.elements.course.value = `course-${crypto.randomUUID().slice(0, 8)}`;
    form.elements.version.value = `${form.elements.course.value}-1`;
    appendLesson();
  }
  dialog.showModal();
  form.querySelector('.editor').scrollTop = 0;
  (importing ? form.elements.file : form.elements.title).focus();
  form.onsubmit = async event => {
    event.preventDefault();
    if (form.inert) return;
    form.inert = true;
    errorBox.hidden = true;
    submit.textContent = '正在保存…';
    try {
      const body = importing ? form.elements.file.files[0] : JSON.stringify(courseData());
      if (importing && body.size > 1024 * 1024) throw new Error('文件过大，最多 1 MiB');
      const response = await fetch(importing ? '/api/courses/import' : '/api/courses', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(15000)
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message);
      dialog.close();
      onPublished(importing ? `已导入 ${result.versions.length} 个课程版本` : '课程已创建');
    } catch (error) {
      errorBox.textContent = error instanceof TypeError || error.name === 'TimeoutError'
        ? '暂时无法确认结果，请检查本地服务和课程库。' : error.message;
      errorBox.hidden = false;
    } finally {
      form.inert = false;
      submit.textContent = action;
    }
  };
}
