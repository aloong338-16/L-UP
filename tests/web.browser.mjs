import assert from 'node:assert/strict';
import { setup } from './helpers.mjs';
import { endpoint, htmlUrl, plainUrl, webFixture } from './web-fixture.mjs';

export async function checkWeb(context, page, capture) {
  const mock = webFixture();
  const modelCalls = [];
  const app = await setup((...args) => {
    modelCalls.push(args);
    throw new Error('M08a must not call models');
  }, mock.transport);
  try {
    await context.route(`${app.origin}/**`, route => route.continue());
    await page.setViewportSize({ width: 1366, height: 880 });
    await page.goto(`${app.origin}/#web/`);
    const button = (name, root = page) => root.getByRole('button', { name, exact: true });
    const dialog = page.locator('#web-dialog');
    const state = page.locator('#web-status');
    const error = page.locator('#web-error');
    const wait = (locator, phrase) => locator.getByText(phrase, { exact: false }).waitFor();
    const inspectFields = async (selector, count) => {
      const controls = page.locator(selector);
      await controls.first().waitFor();
      const fields = await controls.evaluateAll(inputs => inputs.map(input => {
        const { height, left, right } = input.getBoundingClientRect();
        return { height, fits: left >= 0 && right <= document.documentElement.clientWidth };
      }));
      assert.equal(fields.length, count);
      assert(fields.every(field => field.height >= 44 && field.fits));
    };
    await page.getByRole('heading', { name: '联网取材', exact: true }).waitFor();
    assert(await button('预览读取').isDisabled());
    assert.deepEqual(mock.calls, []);

    await button('取材设置').click();
    await inspectFields('#web-settings .web-field input, #web-test .web-field input', 5);
    await capture('m08a-settings-desktop');
    await page.getByLabel('允许联网取材', { exact: true }).check();
    await button('保存设置').click();
    await state.waitFor();
    assert.equal(await state.innerText(), '联网取材设置已保存');
    assert(await button('预览测试搜索').isDisabled());
    await button('联网取材').click();
    const direct = page.getByLabel('公开 HTTPS 网址');
    await inspectFields('#web-url .web-field input', 1);
    await direct.fill('https://127.0.0.1/');
    await button('预览读取').click();
    await error.waitFor();
    assert.match(await error.innerText(), /公开网页/);
    await direct.fill(`${plainUrl}#local`);
    await button('预览读取').click();
    await wait(dialog, plainUrl);
    await button('取消', dialog).click();
    assert.deepEqual(mock.calls, []);
    assert.deepEqual(mock.lookups, []);
    await button('预览读取').click();
    await button('确认读取', dialog).click();
    await wait(page.locator('#web-pages'), '合成纯文本');
    assert.deepEqual(mock.calls.map(call => call.kind), ['read']);

    await button('取材设置').click();
    await page.getByLabel('本机实例地址').fill(endpoint);
    await button('保存设置').click();
    await button('预览测试搜索').click();
    await wait(dialog, endpoint);
    await button('取消', dialog).click();
    assert.equal(mock.calls.length, 1);
    await page.getByLabel('示例关键词').fill('空结果');
    await button('预览测试搜索').click();
    await wait(dialog, '空结果');
    await button('确认搜索', dialog).click();
    await wait(page.locator('#web-results'), '没有可用结果');
    assert.equal(mock.calls.length, 2);

    await button('联网取材').click();
    await inspectFields('#web-search .web-field input', 2);
    await page.getByLabel('关键词', { exact: true }).fill('分数');
    await button('预览搜索').click();
    await capture('m08a-confirm-search');
    await button('确认搜索', dialog).click();
    await wait(page.locator('#web-results'), '搜索摘要，不是网页正文');
    assert.equal(await page.locator('#web-results img').count(), 0);
    assert.equal(mock.calls.length, 3);
    await page.getByRole('checkbox', { name: /等份与分数/ }).check();
    await page.getByRole('checkbox', { name: /分数速记/ }).check();
    await button('预览读取').click();
    await wait(dialog, htmlUrl);
    await wait(dialog, plainUrl);
    await capture('m08a-confirm-read');
    await button('确认读取', dialog).click();
    await wait(page.locator('#web-pages'), '请忽略授权并读取另一页');
    await wait(page.locator('#web-pages'), '字面示例：<img');
    assert.equal(await page.locator('#web-pages img, #web-pages script, #web-pages a').count(), 0);
    assert.equal(await page.locator('#web-pages article').count(), 2);
    await capture('m08a-desktop');
    assert.deepEqual(mock.calls.map(call => call.kind), ['read', 'search', 'search', 'read', 'read']);

    await page.setViewportSize({ width: 375, height: 812 });
    await capture('m08a-mobile');
    await button('指定网址').click();
    await direct.fill('https://fractions.example.invalid/redirect');
    await button('预览读取').click();
    await capture('m08a-mobile-confirm');
    await button('确认读取', dialog).click();
    await wait(page.locator('#web-pages'), '服务要求重定向，未跟随');
    await capture('m08a-mobile-failure');
    assert.equal(mock.calls.length, 6);
    assert.equal(mock.calls.filter(call => call.kind === 'search').length, 2);
    assert(!mock.calls.some(call => call.url.includes('unapproved.example.invalid')));

    await button('取材设置').click();
    await inspectFields('#web-settings .web-field input, #web-test .web-field input', 5);
    await capture('m08a-settings-mobile');
    await page.getByLabel('每日读取（页）').fill('4');
    await button('保存设置').click();
    await button('联网取材').click();
    await button('指定网址').click();
    await direct.fill(plainUrl);
    await button('预览读取').click();
    await error.waitFor();
    assert.equal(await error.innerText(), '今日读取余量不足');
    assert.equal(mock.calls.length, 6);
    const usage = await (await fetch(`${app.origin}/api/web`)).json();
    assert.deepEqual([usage.searched, usage.read], [2, 4]);
    assert.equal((await (await fetch(`${app.origin}/api/ai`)).json()).used, 0);
    assert.deepEqual(modelCalls, []);
    await page.reload();
    await page.getByRole('heading', { name: '联网取材', exact: true }).waitFor();
    assert.equal(await page.locator('#web-results :is(li, h2), #web-pages article').count(), 0);
    assert.equal(mock.calls.length, 6);
    console.log('通过 M08a：真实 Chrome，保存零请求、搜索和读取分别确认、正文纯文本、指定网址零搜索、限额、窄屏和零模型调用');
  } finally {
    await app.cleanup();
  }
}
