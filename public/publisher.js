import { codeLanguages } from './code-draft.js';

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

lessons.addEventListener('change', event => {
  if (event.target.name !== 'exerciseType') return;
  const lesson = event.target.closest('.lesson-fields');
  const choiceFields = lesson.querySelector('.choice-fields');
  const openFields = lesson.querySelector('.open-fields');
  const codeFields = lesson.querySelector('.code-fields');
  const isCode = event.target.value === 'code';
  const isOpen = event.target.value === 'open';
  choiceFields.hidden = choiceFields.disabled = isCode || isOpen;
  openFields.hidden = openFields.disabled = !isOpen;
  codeFields.hidden = codeFields.disabled = !isCode;
  lesson.elements.prompt.required = isCode || isOpen;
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

function courseData() {
  const { title, category, course, version } = form.elements;
  return {
    title: title.value.trim(), category: category.value.trim() || undefined,
    course: course.value, version: version.value,
    lessons: [...lessons.children].map((item, i) => {
      const { heading, text, example, note, exerciseType, language, rubric, prompt, options, answer, explanation, newStage } = item.elements;
      const question = { id: `q-${i + 1}`, prompt: prompt.value.trim() };
      let exercise;
      if (exerciseType.value === 'code') {
        exercise = { ...question, type: 'code', language: language.value };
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
