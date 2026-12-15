import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prepareGeneration, setup, simulate } from './helpers.mjs';
import { omittedMarker, pdfRefs, pdfSubject, selectedMarker, sourcePhrase } from './pdf-fixture.mjs';
import { client } from './transfer-fixture.mjs';

const fixture = name => fileURLToPath(new URL(`./fixtures/m07-${name}.pdf`, import.meta.url));

export async function checkPdf(page, capture) {
  const sent = [];
  const app = await setup((endpoint, options) => {
    sent.push({ endpoint, body: JSON.parse(options.body) });
    return simulate(endpoint, options);
  });
  const destination = await setup(() => assert.fail('目标库不应调用模拟服务'));
  const requests = [];
  const watch = request => {
    if (request.method() !== 'GET') requests.push([new URL(request.url()).pathname, request.postData()]);
  };
  page.on('request', watch);
  try {
    const { api } = client(app.origin);
    await prepareGeneration(app.origin);
    for (const { origin } of [app, destination]) {
      await page.context().route(`${origin}/**`, route => route.continue());
    }
    await page.setViewportSize({ width: 1366, height: 880 });
    await page.goto(app.origin);
    const click = selector => page.locator(selector).click();
    const has = (selector, hasText) => page.locator(selector, { hasText }).first().waitFor();
    const file = page.locator('input[name=pdf]');
    const generate = () => click('#generation [value=generate]');
    const dialog = page.locator('#ai-dialog');
    await click('[data-go="generate/"]');
    await click('[data-go="generate/pdf"]');
    await has('#generation h2', '新建 PDF 资料课');
    await page.fill('[name=topic]', pdfSubject.topic);
    await file.setInputFiles(fixture('image-only'));
    await has('[data-pdf-status]', '可能是扫描件或只有图片；不做 OCR');
    assert(await page.locator('[value=generate]').isDisabled());
    assert(await page.locator('[value=save]').isDisabled());
    assert.equal(requests.length, 0);
    await capture('pdf-scan');
    await file.setInputFiles(fixture('locked'));
    await has('[data-pdf-status]', '不支持需要密码的 PDF');
    await file.setInputFiles(fixture('text'));
    await has('[data-pdf-status]', '已选 0 / 4 页');
    assert.equal(await page.locator('.pdf-pages li').count(), 4);
    await has('.pdf-pages li:nth-child(3)', '没有可提取文字 · 不做 OCR');
    assert.equal(await page.locator('.pdf-pages li:nth-child(3) input').count(), 0);
    await click('.pdf-pages li:nth-child(4) summary');
    await has('.pdf-pages li:nth-child(4) small', '已截断');
    assert((await page.locator('.pdf-pages li:nth-child(4) pre').innerText()).length <= 2000);
    await click('.pdf-pages li:nth-child(4) summary');
    await click('.pdf-pages li:nth-child(2) summary');
    await has('.pdf-pages li:nth-child(2) pre', sourcePhrase);
    await page.getByRole('checkbox', { name: '第 2 页' }).check();
    await has('[data-pdf-status]', '已选 1 / 4 页');
    assert.equal(requests.length, 0);
    await capture('pdf-pages');
    await generate();
    await has('#ai-dialog', '本次发送的摘录 · 1 页');
    await has('#ai-dialog pre', selectedMarker);
    assert(!(await dialog.innerText()).includes(omittedMarker));
    assert(!(await dialog.innerText()).includes('m07-text.pdf'));
    await capture('pdf-consent');
    await click('#ai-dialog .dialog-bar:last-child [data-dismiss]');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(sent.length, 0);
    assert.equal((await api('ai')).used, 0);
    assert.equal(requests.length, 1);
    assert.equal(requests[0][0], '/api/generations');
    assert(!requests[0][1].includes(omittedMarker));
    assert(!requests[0][1].includes('%PDF-'));
    await has('[role=status]', '摘录已保存');
    await page.setViewportSize({ width: 375, height: 812 });
    await page.reload();
    await has('[role=status]', '摘录已保存');
    await has('.pdf-picker h3', 'm07-text.pdf');
    await file.setInputFiles(fixture('image-only'));
    await has('[data-pdf-status]', '不做 OCR');
    await click('[data-pdf-keep]');
    await has('[role=status]', '摘录已保存');
    await generate();
    await has('#ai-dialog pre', sourcePhrase);
    await capture('pdf-consent-small');
    await click('#ai-dialog [type=submit]');
    await has('.notice', '已发布到课程库');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].endpoint, 'https://general.example.invalid/v1/chat/completions');
    const [pick] = JSON.parse(sent[0].body.messages[1].content).excerpts;
    assert.equal(pick.page, 2);
    assert.equal(pick.text, JSON.parse(requests[0][1]).pdf.pages[0].text);
    assert(!JSON.stringify(sent).includes(omittedMarker));
    await click('#generation [data-course]');
    await has('article h1', pdfSubject.topic);
    await has('.pdf-sources', '练习与解析');
    await click('.pdf-sources summary');
    await has('.pdf-sources pre', sourcePhrase);
    await capture('pdf-reader-small');

    await app.restart();
    await page.reload();
    await has('.pdf-sources', 'm07-text.pdf');
    await click('.pdf-sources summary');
    await has('.pdf-sources pre', selectedMarker);
    await page.setViewportSize({ width: 1366, height: 880 });
    await capture('pdf-reader');
    await click('article [data-pack-export]');
    await has('#course-transfer', '不含原 PDF、文件名或摘录快照');
    const downloading = page.waitForEvent('download');
    await click('#course-transfer [type=submit]');
    const download = await downloading;
    const downloadPath = await download.path();
    const pack = JSON.parse(readFileSync(downloadPath, 'utf8'));
    assert.deepEqual(pack.course.lessons[0].pdfRefs, pdfRefs);
    for (const marker of [selectedMarker, omittedMarker, 'm07-text.pdf']) assert(!JSON.stringify(pack).includes(marker));

    await page.goto(destination.origin);
    await click('[data-pack-import]');
    await page.locator('input[name=pack]').setInputFiles({ name: download.suggestedFilename(),
      mimeType: 'application/json', buffer: readFileSync(downloadPath) });
    await click('#course-transfer [type=submit]');
    await has('#course-transfer', '将安装此课程版本');
    await click('#course-transfer [type=submit]');
    await click(`[data-course="${pack.course.version}"]`);
    await has('.pdf-sources', '离线包保留页号');
    await has('.pdf-sources', '第 2 页');
    assert.equal(await page.locator('.pdf-sources pre').count(), 0);
    assert.equal((await client(destination.origin).api('ai')).used, 0);
    assert.equal((await api('ai')).used, 1);
    assert.equal(sent.length, 1);
    console.log('通过：M07 文字层与扫描件、选页和精确预览、取消零调用、窄屏、重启后页码回查和实际离线包往返');
  } finally {
    page.off('request', watch);
    await Promise.all([app.cleanup(), destination.cleanup()]);
  }
}
