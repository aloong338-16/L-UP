import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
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
  await page.goto(`${app.origin}/#review`);
  await page.getByRole('heading', { name: '复习与评估', exact: true }).waitFor();
  assert.equal(await page.locator('[data-review-card]').count(), 3);
  assert.equal(await page.locator('[data-review-result]').count(), 3);
  assert.equal(await page.locator('[data-review-result]').first().isHidden(), true);
  assert.equal(await page.getByText('正确答案：', { exact: false }).count(), 0);

  const first = page.locator('[data-review-card]').first();
  await first.locator('input[type=radio][value="0"]').check();
  await first.locator('[data-review-submit]').click();
  await first.getByText('回答错误', { exact: false }).waitFor();
  await first.getByText('正确答案：', { exact: false }).waitFor();
  assert.equal(await first.locator('[data-review-submit]').isHidden(), true);

  await page.locator('nav [data-go="review"]').click();
  await page.getByText('有 2 个知识点到期', { exact: false }).waitFor();
  assert.equal(await page.locator('[data-review-card]').count(), 2);
  await page.setViewportSize({ width: 375, height: 812 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(errors.length, 0, errors.join('; '));
  console.log('通过 M12 浏览器回归：答案延迟揭示、到期列表刷新、窄屏复习页与零外部请求');
} finally {
  await browser?.close();
  await app.cleanup();
}
