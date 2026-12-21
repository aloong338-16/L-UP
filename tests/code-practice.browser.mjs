import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setup } from './helpers.mjs';
import { client } from './transfer-fixture.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/code-practice.json', import.meta.url)));
const source = `#include <stdio.h>
int main(void) {
    int a, b;
    if (scanf("%d%d", &a, &b) != 2) return 1;
    printf("%d\\n", a > b ? a : b);
    return 0;
}`;

const mockRunner = {
  languages: ['c', 'cpp', 'python'],
  available: () => true,
  async compile(code, { language }) {
    if (language === 'cpp') return { status: 'compiled', program: 'cpp:' + code };
    return code.includes('missing') ? { status: 'compile-error', diagnostics: '<b>missing</b>' } :
      { status: 'compiled', program: code };
  },
  async run(program, input) {
    if (program.startsWith('cpp:')) return { status: 'ran', exitCode: 0, stdout: 'C++\n', stderr: '' };
    if (!input) return { status: 'ran', exitCode: 0, stdout: '', stderr: '' };
    const [a, b] = input.trim().split(' ').map(Number);
    const stdout = program.includes('a < 0') && a < 0 ? '0\n' : `${Math.max(a, b)}\n`;
    return { status: 'ran', exitCode: 0, stdout, stderr: '' };
  },
  async runPython(code, input) {
    return { status: 'ran', exitCode: 0, stdout: input || 'Python\n', stderr: '' };
  }
};

async function publishCaseCourse(page, capture) {
  await page.locator('nav [data-go="library"]').click();
  await page.locator('[data-publish=manual]').click();
  const form = page.locator('#publisher');
  const version = await form.locator('[name=version]').inputValue();
  await form.locator('[name=title]').fill('自建判题课');
  const lesson = form.locator('.lesson-fields');
  async function addCodeLesson(index, title) {
    if (index) await form.locator('#add-lesson').click();
    const row = lesson.nth(index);
    await row.locator('[name=heading]').fill(title);
    await row.locator('[name=text]').fill('合成正文');
    await row.locator('summary').click();
    await row.locator('[name=exerciseType]').selectOption('code');
    await row.locator('[name=prompt]').fill('有输入时输出较大值；无输入时不输出。');
    await row.locator('[name=language]').selectOption('c');
    return row;
  }
  const first = await addCodeLesson(0, '配置了用例');
  await first.locator('[name=autoJudge]').check();
  const samples = first.locator('[data-case-group=samples]');
  const hidden = first.locator('[data-case-group=hidden]');
  assert(await samples.locator('[data-case-remove]').isDisabled());
  assert(await hidden.locator('[data-case-remove]').isDisabled());
  const addSample = samples.locator('[data-case-add]');
  await addSample.click();
  await addSample.click();
  assert(await addSample.isDisabled());
  await samples.locator('[data-case-remove]').nth(1).click();
  assert(await addSample.isEnabled());
  assert.deepEqual(await samples.locator('.case-title').allTextContents(), ['公开样例 1', '公开样例 2']);
  await samples.locator('[data-case-input]').first().fill('7 3 \n');
  await samples.locator('[data-case-output]').first().fill('7\n');
  await hidden.locator('[data-case-input]').fill('-4 -8\n');
  await hidden.locator('[data-case-output]').fill('-4\n');

  const second = await addCodeLesson(1, '取消判题');
  const toggle = second.locator('[name=autoJudge]');
  await toggle.check();
  await second.locator('[data-case-output]').first().fill('不应保存');
  await toggle.uncheck();
  assert(await second.locator('.case-fields').isHidden());

  const third = await addCodeLesson(2, '切换语言');
  await third.locator('[name=autoJudge]').check();
  await third.locator('[name=language]').selectOption('cpp');
  assert(await third.locator('[name=autoJudge]').isHidden());

  const fourth = await addCodeLesson(3, '切换为开放题');
  await fourth.locator('[name=autoJudge]').check();
  await fourth.locator('[name=exerciseType]').selectOption('open');
  await fourth.locator('[name=rubric]').fill('能解释比较大小的思路。');
  assert(await fourth.locator('.case-fields').isHidden());

  const expected = samples.locator('[data-case-output]').first();
  await expected.fill('字'.repeat(683));
  await form.locator('[type=submit]').click();
  await form.locator('#publish-error', { hasText: '第 1 节 · 公开样例 1' }).waitFor();
  await expected.fill('7\n');
  await samples.locator('[data-case-add]').scrollIntoViewIfNeeded();
  await capture('code-case-publisher-mobile');
  const request = page.waitForRequest(req => req.url().endsWith('/api/courses') && req.method() === 'POST');
  await form.locator('[type=submit]').click();
  const { lessons } = (await request).postDataJSON();
  assert.deepEqual(lessons[0].exercise.cases, {
    samples: [{ input: '7 3 \n', output: '7\n' }, { input: '', output: '' }],
    hidden: [{ input: '-4 -8\n', output: '-4\n' }]
  });
  assert(lessons.slice(1).every(row => !('cases' in row.exercise)));
  await form.waitFor({ state: 'hidden' });
  await page.locator('.course', { hasText: '自建判题课' }).click();
  return version;
}

export async function checkCodePractice(context, page, capture, runner = mockRunner) {
  const app = await setup(undefined, undefined, runner);
  const { api, study } = client(app.origin);
  const route = `${app.origin}/**`;
  const wait = (selector, hasText) => page.locator(selector, { hasText }).waitFor({ timeout: 35000 });
  const fill = value => page.locator('#code').fill(value);
  const run = () => page.locator('#code-run').click();
  const judge = () => page.locator('#code-judge').click();
  try {
    await context.route(route, request => request.continue());
    await api('courses/import', fixture, 201);
    await page.setViewportSize({ width: 1366, height: 880 });
    await page.goto(`${app.origin}/#${fixture.version}`);
    await wait('#sample-spec', '样例输入');
    assert(await page.locator('#code-run').isDisabled());
    await fill('int main(void) { return missing; }');
    await run();
    await wait('#code-result', '编译错误');
    await wait('#code-result pre', 'missing');
    assert.equal(await page.locator('#code-result pre b').count(), 0);
    await capture('m09b-compile-error');

    const incomplete = source.replace('a > b ? a : b', 'a < 0 ? 0 : a > b ? a : b');
    await fill(incomplete);
    await page.locator('#code-sample').selectOption('1');
    await wait('#sample-spec', '7 3');
    await run();
    await wait('#code-result', '样例输出');
    assert.equal(await page.locator('#code-result pre').textContent(), '7\n');
    await capture('m09b-sample');
    await judge();
    await wait('#code-result', '判题结果：未通过');
    assert.equal(await page.locator('#code-result pre').count(), 0);

    await page.setViewportSize({ width: 375, height: 812 });
    await fill(source);
    await judge();
    await wait('#code-result', '判题结果：通过');
    assert.equal(await page.locator('#code-result pre').count(), 0);
    await capture('m09b-judge-mobile');
    await page.locator('.chapters [data-index="1"]').click();
    assert.equal(await page.locator('#code-run, #code-judge').count(), 0);
    await fill(source);
    await page.locator('#code-input').fill('8 12\n');
    await page.locator('#code').press('Control+Enter');
    await wait('#code-result', '标准输出（退出码 0）');
    assert.equal(await page.locator('#code-result pre').textContent(), '12\n');
    await page.locator('.chapters [data-index="0"]').click();
    assert.equal(await page.locator('#code').inputValue(), source);
    const snapshot = await study(fixture.version);
    assert.equal(snapshot.drafts.compare.value, source);
    assert.deepEqual(snapshot.attempts, []);

    await page.locator('nav [data-go="practice/"]').click();
    await wait('h1', '自由练习');
    const beforePlayground = await study(fixture.version);
    await fill(source);
    await page.locator('#code-input').fill('11 3\n');
    await page.locator('#playground-run').click();
    await wait('#code-result', '标准输出（退出码 0）');
    assert.equal(await page.locator('#code-result pre').textContent(), '11\n');
    await capture('playground-mobile');
    await page.reload();
    assert.equal(await page.locator('#code').inputValue(), source);
    assert.equal(await page.locator('#code-input').inputValue(), '');
    await fill('int main(void) { return missing; }');
    await page.locator('#playground-run').click();
    await wait('#code-result', '编译错误');
    assert.equal(await page.locator('#code-result pre b').count(), 0);

    const language = page.locator('#playground-language');
    await language.selectOption('cpp');
    assert.match(await page.locator('#code').inputValue(), /#include <iostream>/);
    const cppDraft = 'int main() { return 0; }';
    await fill(cppDraft);
    await page.locator('#playground-run').click();
    await wait('#code-result pre', 'C++');
    await language.selectOption('python');
    assert.match(await page.locator('#code').inputValue(), /print\(/);
    assert.equal(await page.locator('#playground-run').textContent(), '运行');
    const pythonDraft = 'print(input())';
    await fill(pythonDraft);
    await page.locator('#code-input').fill('Python input\n');
    await page.locator('#code').press('Control+Enter');
    await wait('#code-result pre', 'Python input');
    await page.reload();
    assert.match(await page.locator('#code').inputValue(), /missing/);
    await language.selectOption('cpp');
    assert.equal(await page.locator('#code').inputValue(), cppDraft);
    await language.selectOption('python');
    assert.equal(await page.locator('#code').inputValue(), pythonDraft);
    assert.deepEqual(await study(fixture.version), beforePlayground);

    const published = await publishCaseCourse(page, capture);
    await wait('#sample-spec', '样例输入');
    const learnerView = JSON.stringify(await study(published));
    assert(!learnerView.includes('-4 -8') && !learnerView.includes('"hidden"'));
    await fill(incomplete.replace('!= 2) return 1', '!= 2) return 0'));
    await run();
    await wait('#code-result', '样例输出');
    assert.equal(await page.locator('#code-result pre').textContent(), '7\n');
    await judge();
    await wait('#code-result', '判题结果：未通过');
    assert.equal(await page.locator('#code-result pre').count(), 0);
    await fill(source.replace('!= 2) return 1', '!= 2) return 0'));
    await judge();
    await wait('#code-result', '判题结果：通过');
    await page.locator('.chapters [data-index="1"]').click();
    assert.equal(await page.locator('#code-judge').count(), 0);
    await wait('#code-custom-run', '编译运行');
    await page.locator('.chapters [data-index="2"]').click();
    await fill(cppDraft);
    await page.locator('#code-custom-run').click();
    await wait('#code-result pre', 'C++');
    console.log('通过：C 样例与判题、无用例题的运行快捷键、自由练习、窄屏与草稿恢复');
    console.log('通过：网页配置用例、精确保留空输入与换行、输入上限、切换题型及语言、隐藏用例判题');
    console.log('通过：C++ / Python 自由练习、按语言恢复草稿、C++ 课程题运行');
  } finally {
    await context.unroute(route);
    await app.cleanup();
  }
}
