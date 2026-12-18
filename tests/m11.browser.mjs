import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { setup } from './helpers.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/m11.json', import.meta.url)));
const app = await setup();
let browser;
try {
  const response = await fetch(`${app.origin}/api/courses/import`, {
    method: 'POST', headers: { Origin: app.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(fixture)
  });
  assert.equal(response.status, 201);
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome' });
  const context = await browser.newContext({ viewport: { width: 1366, height: 880 } });
  const errors = [];
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === app.origin) return route.continue();
    errors.push('外部请求');
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(`${app.origin}/#${fixture.version}`);
  await page.getByText('定位原文', { exact: true }).waitFor();
  await page.locator('[data-note="text"]').click();
  const editor = page.locator('#note-editor');
  await editor.fill('保存边界');
  await editor.press('Control+A');
  await page.locator('#note-block').selectOption('h2');
  await editor.press('End');
  await editor.press('Enter');
  const listText = '记住这段原文的保存边界。';
  const remainingHighlights = ['记住这段', '保存边界。'];
  const highlight = page.locator('[data-note-command="highlight"]');
  await page.keyboard.insertText(listText);
  await page.locator('[data-note-command="unordered"]').click();
  await editor.press('Control+A');
  await page.locator('[data-note-command="bold"]').click();
  const wholeSelection = await page.evaluate(() => getSelection().toString());
  await highlight.click();
  assert.deepEqual(await editor.locator('mark').allTextContents(), ['保存边界', listText]);
  await highlight.click();
  assert.equal(await editor.locator('mark').count(), 0);
  assert.equal(await page.evaluate(() => getSelection().toString()), wholeSelection);

  const item = editor.locator('li');
  await item.evaluate(element => getSelection().selectAllChildren(element));
  await page.locator('[data-note-command="italic"]').click();
  await editor.locator('h2').evaluate(element => getSelection().selectAllChildren(element));
  await highlight.click();
  await editor.press('Control+A');
  await highlight.click();
  assert.deepEqual(await editor.locator('mark').allTextContents(), ['保存边界', listText]);
  await item.locator('mark').evaluate(mark => {
    // Simulate nested marks left by the original toolbar and select the middle backwards.
    const text = mark.firstChild;
    const nested = document.createElement('mark');
    nested.append(text);
    mark.append(nested);
    getSelection().setBaseAndExtent(text, 7, text, 4);
  });
  await highlight.click();
  assert.deepEqual(await item.locator('mark').allTextContents(), remainingHighlights);
  assert.equal(await item.textContent(), listText);
  assert.equal(await item.locator(':is(b, strong) :is(i, em), :is(i, em) :is(b, strong)').textContent(), listText);
  assert.deepEqual(await page.evaluate(() => {
    const selection = getSelection();
    return [selection.toString(), selection.anchorOffset > selection.focusOffset];
  }), ['原文的', true]);
  await page.locator('#note-form button[type=submit]').click();
  await page.locator('#note-dialog').waitFor({ state: 'hidden' });
  await page.locator('[data-bookmark="text"]').click();
  await page.locator('[data-bookmark="text"][aria-pressed=true]').waitFor();

  await page.locator('.chapters [data-index="1"]').click();
  await page.locator('input[name=answer][value="0"]').check();
  await page.locator('#submit-answer').click();
  await page.getByText('回答错误', { exact: false }).waitFor();
  await page.locator('.chapters [data-index="2"]').click();
  await page.locator('input[name=answer][value="0"]').check();
  await page.locator('#status', { hasText: '已保存' }).waitFor();
  await page.locator('nav [data-go="organize"]').click();
  await page.getByRole('heading', { name: '学习整理', exact: true }).waitFor();
  await app.restart();
  await page.reload();
  await page.locator('.note-content h2').waitFor();
  await page.locator('.note-content ul li').waitFor();
  await page.getByText('1 条', { exact: true }).last().waitFor();
  assert.deepEqual(await page.locator('.note-content li mark').allTextContents(), remainingHighlights);
  assert.deepEqual(await page.locator('.note-content li strong em').allTextContents(),
    [remainingHighlights[0], '原文的', remainingHighlights[1]]);
  await page.locator('[data-edit-note]').click();
  assert.equal(await item.textContent(), listText);
  assert.deepEqual(await item.locator('mark').allTextContents(), remainingHighlights);
  await page.keyboard.press('Escape');
  await page.locator('#note-dialog').waitFor({ state: 'hidden' });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-export-notes]').click()
  ]);
  assert.equal(download.suggestedFilename(), 'l-up-notes.html');
  const exported = await context.newPage();
  await exported.setViewportSize({ width: 375, height: 812 });
  await exported.setContent(readFileSync(await download.path(), 'utf8'));
  assert.equal(await exported.locator('.lesson h3').textContent(), '定位原文');
  assert.equal(await exported.locator('.note-body h2').textContent(), '保存边界');
  assert.equal(await exported.locator('.note-body ul li').textContent(), listText);
  assert.deepEqual(await exported.locator('.note-body li mark').allTextContents(), remainingHighlights);
  assert.equal(await exported.locator('.note-body li mark').first().evaluate(mark => getComputedStyle(mark).backgroundColor),
    'rgb(255, 240, 168)');
  assert.equal(await exported.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await exported.close();
  await page.getByText('错误 1 次', { exact: false }).waitFor();
  assert.equal(await page.getByText('草稿是否算错题？', { exact: true }).count(), 0);
  await page.locator('[data-open-anchor="m11-synthetic-1"][data-anchor-point="exercise"]').first().click();
  await page.getByText('错题重练', { exact: true }).waitFor();
  await page.locator('input[name=answer][value="1"]').check();
  await page.locator('#submit-answer').click();
  await page.getByText('回答正确', { exact: false }).waitFor();
  await page.locator('nav [data-go="organize"]').click();
  await page.getByRole('heading', { name: '学习整理', exact: true }).waitFor();
  await page.getByText('还没有错题', { exact: false }).waitFor();
  await page.setViewportSize({ width: 375, height: 812 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  await page.locator('[data-open-anchor="m11-synthetic-1"][data-anchor-point="text"]').first().click();
  await page.locator('[data-note="text"]').click();
  const paragraph = '正常高亮取消。';
  await page.keyboard.insertText(paragraph);
  await editor.press('Control+A');
  await highlight.click();
  await editor.locator('mark').evaluate(mark => {
    getSelection().setBaseAndExtent(mark.firstChild, 2, mark.firstChild, 4);
  });
  await highlight.click();
  assert.equal(await page.evaluate(() => getSelection().toString()), '高亮');
  await highlight.click();
  assert.equal(await editor.locator('mark', { hasText: /^高亮$/ }).count(), 1);
  await highlight.click();
  await page.locator('#note-form button[type=submit]').click();
  await page.locator('#note-dialog').waitFor({ state: 'hidden' });
  await page.locator('nav [data-go="organize"]').click();
  const plainNote = page.locator('.note-content', { hasText: paragraph });
  await plainNote.waitFor();
  assert.deepEqual(await plainNote.locator('p').allTextContents(), [paragraph]);
  assert.deepEqual(await plainNote.locator('mark').allTextContents(), ['正常', '取消。']);

  assert.equal(errors.length, 0, errors.join('; '));
  console.log('通过 M11/M11b 浏览器回归：原文定位、高亮切换、同库重启保留富文本、离线导出版式、错题重练、草稿排除与历史整理');
} finally {
  await browser?.close();
  await app.cleanup();
}
