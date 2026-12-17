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
  available: () => true,
  async compile(code) {
    return code.includes('missing') ? { status: 'compile-error', diagnostics: '<b>missing</b>' } :
      { status: 'compiled', program: code };
  },
  async run(program, input) {
    const [a, b] = input.trim().split(' ').map(Number);
    const stdout = program.includes('a < 0') && a < 0 ? '0\n' : `${Math.max(a, b)}\n`;
    return { status: 'ran', exitCode: 0, stdout, stderr: '' };
  }
};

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
    await wait('.code-environment', '隔离运行未启用');
    assert.equal(await page.locator('#code-run, #code-judge').count(), 0);
    await page.locator('.chapters [data-index="0"]').click();
    assert.equal(await page.locator('#code').inputValue(), source);
    const snapshot = await study(fixture.version);
    assert.equal(snapshot.drafts.compare.value, source);
    assert.deepEqual(snapshot.attempts, []);
    console.log('通过：C 编译错误、公开样例输出、隐藏用例聚合判题、窄屏和旧题草稿');
  } finally {
    await context.unroute(route);
    await app.cleanup();
  }
}
