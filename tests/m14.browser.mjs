import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { prepareGeneration, setup, simulate } from './helpers.mjs';
import { timingEvidence, timingTopic } from './pdf-fixture.mjs';
import { client } from './transfer-fixture.mjs';

const fixture = readFileSync(new URL('./fixtures/m14-timing.pdf', import.meta.url));
const tail = fixture.lastIndexOf('\nstartxref');
assert(tail > 0);
const largePdf = Buffer.concat([fixture.subarray(0, tail), Buffer.alloc(17 * 1024 * 1024, 32), fixture.subarray(tail)]);
const calls = [];
const app = await setup((endpoint, options) => {
  calls.push(JSON.parse(options.body));
  return simulate(endpoint, options);
});
let browser;
try {
  await prepareGeneration(app.origin);
  const local = client(app.origin);
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome' });
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  const errors = [];
  const external = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      if (this.size > 16 * 1024 * 1024) throw new Error('Large file was read into a single buffer');
      return original.call(this);
    };
  });
  await page.route('**/*', request => {
    if (new URL(request.request().url()).origin === app.origin) return request.continue();
    external.push(request.request().url());
    return request.abort();
  });
  await page.goto(`${app.origin}/#generate/pdf`);
  await page.locator('[name=topic]').fill(timingTopic);
  const clicked = selector => page.locator(selector).click();
  const status = text => page.locator('[data-pdf-status]', { hasText: text }).waitFor();
  const file = page.locator('input[name=pdf]');
  await file.setInputFiles({ name: 'synthetic-large.pdf', mimeType: 'application/pdf', buffer: largePdf });
  await status('当前 1–16 / 161 页');
  await page.locator('[data-pdf-number]').fill('161');
  await page.locator('[data-pdf-number]').press('Enter');
  await status('当前 161–161 / 161 页');
  await clicked('[data-pdf-view="161"]');
  const surface = page.locator('.pdf-canvas canvas');
  await surface.waitFor();
  const colors = await surface.evaluate(canvas => {
    const { width, height } = canvas;
    const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    return [width, height, pixels.some((value, index) => index % 4 === 0 && value < 60)];
  });
  assert(colors[0] > 1000 && colors[1] > 1500 && colors[2], 'rendered chart must not be blank');
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.LUP_SCREENSHOTS) await page.screenshot({ path: 'tmp/m14-picker.png' });
  for (const [index, value] of ['8', '23', '84', '28'].entries()) {
    await page.locator('.pdf-coordinates input').nth(index).fill(value);
  }
  await clicked('[data-crop-save]');
  assert(await page.locator('[value=generate]').isDisabled());
  await page.locator('[data-pdf-figure] textarea').fill(timingEvidence);
  await clicked('[value=generate]');
  const dialog = page.locator('#ai-dialog');
  await dialog.getByText(timingEvidence, { exact: true }).waitFor();
  assert(!(await dialog.innerText()).includes('synthetic-large.pdf'));
  assert(!(await dialog.innerText()).includes('UNSELECTED FIRST PAGE'));
  assert.equal(await dialog.locator('img').count(), 0);
  await clicked('#ai-dialog .dialog-bar:last-child [data-dismiss]');
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(calls, []);
  await page.reload();
  await page.locator('[data-pdf-figure] textarea').waitFor();
  assert.equal(await page.locator('[data-pdf-figure] textarea').inputValue(), timingEvidence);
  await clicked('[value=generate]');
  await clicked('#ai-dialog [type=submit]');
  await page.locator('#generation [data-course]').waitFor();
  assert.equal(calls.length, 1);
  const outbound = JSON.parse(calls[0].messages[1].content);
  assert.deepEqual(Object.keys(outbound).sort(), ['depth', 'excerpts', 'figure', 'topic']);
  assert.deepEqual(outbound.figure, { id: 'p161', evidence: timingEvidence });
  assert.deepEqual(outbound.excerpts.map(item => item.page), [161]);
  assert.match(calls[0].messages[0].content, /练习应要求在本机原图/);

  await clicked('#generation [data-course]');
  const image = page.locator('.pdf-figure img');
  await page.waitForFunction(() => document.querySelector('.pdf-figure img')?.naturalWidth > 500);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByText('对照原图，哪条标线是采样位置？').waitFor();
  assert.equal(await page.locator('.feedback').count(), 0);
  if (process.env.LUP_SCREENSHOTS) await page.screenshot({ path: 'tmp/m14-learning.png', fullPage: true });
  await page.locator('input[value="1"]').check();
  await clicked('#submit-answer');
  await page.locator('.feedback', { hasText: '经过 CLK 从低变高' }).waitFor();
  const id = page.url().split('#')[1];
  await app.restart();
  await page.reload();
  await image.waitFor();
  await page.waitForFunction(() => document.querySelector('.pdf-figure img')?.naturalWidth > 500);
  const pack = await local.pack(id, true);
  assert.deepEqual(pack.course.lessons[0].pdfRefs.text, [161]);
  assert(!JSON.stringify(pack).includes(timingEvidence));
  assert(!JSON.stringify(pack).includes('synthetic-large.pdf'));
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('通过 M14：超 16 MiB、161 页 PDF 按段打开，窄屏框选与显示，图解授权、对图答题、重启与离线包隔离');
} finally {
  await browser?.close();
  await app.cleanup();
}
