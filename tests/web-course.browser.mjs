import assert from 'node:assert/strict';
import { setup } from './helpers.mjs';
import { client } from './transfer-fixture.mjs';
import { omittedMarker, prepareWebCourse, selectedMarker, setWebCoursePolicy, simulateWebCourse,
  webCourseModel, webSubject } from './web-course-fixture.mjs';
import { htmlUrl, plainUrl, webFixture } from './web-fixture.mjs';

export async function checkWebCourse(context, page, capture) {
  const web = webFixture();
  const sent = [];
  const app = await setup((endpoint, options) => {
    sent.push({ endpoint, ...JSON.parse(options.body) });
    return simulateWebCourse(endpoint, options);
  }, web.transport);
  const { api } = client(app.origin);
  try {
    await prepareWebCourse(app.origin);
    await context.route(`${app.origin}/**`, route => route.continue());
    await page.setViewportSize({ width: 1366, height: 880 });
    const newTask = () => page.goto(`${app.origin}/#generate/`);
    const button = (name, within = page) => within.getByRole('button', { name, exact: true });
    const click = name => button(name).click();
    const find = (selector, hasText) => page.locator(selector, { hasText });
    const wait = (selector, text) => find(selector, text).waitFor();
    const picker = page.locator('#web');
    const webDialog = page.locator('#web-dialog');
    const aiDialog = page.locator('#ai-dialog');
    const confirm = (dialog, name) => button(name, dialog).click();
    const start = async topic => {
      assert(await page.getByRole('radio', { name: '不查网页', exact: true }).isChecked());
      assert(await button('开始取材').isHidden());
      await page.getByLabel('主题', { exact: true }).fill(topic);
      await page.getByRole('radio', { name: '使用网页资料', exact: true }).check();
      await click('开始取材');
      await picker.waitFor();
    };
    await newTask();
    await page.getByRole('heading', { name: 'AI 建课' }).waitFor();
    assert(await page.getByRole('radio', { name: '不查网页', exact: true }).isChecked());
    assert.equal(await picker.count(), 0);
    assert.deepEqual(web.calls, []);
    await capture('m08b-default');
    await start(webSubject.topic);
    assert(await button('预览发送并生成').isDisabled());
    await page.getByLabel('关键词', { exact: true }).fill('合成检索词');
    await click('预览搜索');
    await confirm(webDialog, '取消');
    assert.deepEqual(web.calls, []);
    await click('预览搜索');
    await confirm(webDialog, '确认搜索');
    await wait('#web-results', '搜索摘要，不是网页正文');
    assert.deepEqual(web.calls.map(item => item.kind), ['search']);
    await page.getByRole('checkbox', { name: /等份与分数/ }).check();
    await click('预览读取');
    await confirm(webDialog, '取消');
    assert.equal(web.lookups.length, 0);
    await click('预览读取');
    await confirm(webDialog, '确认读取');
    await wait('#web-pages', omittedMarker);
    await capture('m08b-choose');
    await page.getByRole('checkbox', { name: '从等份认识分数 · 第 1 段' }).check();
    await click('保存所选摘录');
    await wait('#generation .editor > [role=status]', '摘录已保存');
    await click('预览发送并生成');
    await aiDialog.waitFor();
    assert.match(await aiDialog.innerText(), new RegExp(selectedMarker));
    assert(!(await aiDialog.innerText()).includes(omittedMarker));
    assert(!(await aiDialog.innerText()).includes(htmlUrl));
    await confirm(aiDialog, '取消');
    assert.equal(sent.length, 0);
    await page.reload();
    await wait('#generation .editor > [role=status]', '摘录已保存');
    assert.deepEqual(web.calls.map(item => item.kind), ['search', 'read']);

    for (const [model, message] of [
      ['web-invalid', '本次选择'], ['web-insufficient', '资料不足'], ['web-interrupt', '结果未知']
    ]) {
      await webCourseModel(api, model);
      await page.reload();
      await click('预览发送并生成');
      await confirm(aiDialog, '确认发送');
      await wait('#generation .editor > [role=alert]', message);
      assert.deepEqual(await api('courses'), []);
    }
    await webCourseModel(api, 'tutor');
    await page.reload();
    await click('预览发送并生成');
    await confirm(aiDialog, '确认发送');
    await wait('#generation', '已发布到课程库');
    assert.equal(sent.length, 4);
    const final = sent.at(-1);
    assert.deepEqual(Object.keys(final).sort(), ['endpoint', 'max_tokens', 'messages', 'model']);
    const input = JSON.parse(final.messages[1].content);
    assert.deepEqual(Object.keys(input).sort(), ['depth', 'excerpts', 'topic']);
    assert.equal(input.excerpts.length, 1);
    assert.match(input.excerpts[0].text, new RegExp(selectedMarker));
    assert(!JSON.stringify(sent).includes(omittedMarker));
    await click('打开课程');
    await wait('.reader', '网页资料与引用');
    assert.equal(await page.locator('[data-point=text] [data-web-cite]').count(), 3);
    await page.locator('[data-web-cite]').first().click();
    await wait('#web-citation-1[open]', selectedMarker);
    assert.equal(await page.locator('#web-citation-1 a').getAttribute('href'), htmlUrl);
    await wait('#web-citation-1', '读取于');
    await capture('m08b-reader-desktop');

    await page.setViewportSize({ width: 375, height: 812 });
    await setWebCoursePolicy(api, false, { external: false, enabled: false });
    await page.reload();
    await page.locator('input[name=answer][value="1"]').check();
    await page.locator('#submit-answer').click();
    await wait('.feedback', '回答正确');
    await page.locator('[data-web-cite]').first().click();
    await wait('#web-citation-1[open]', selectedMarker);
    await capture('m08b-reader-mobile');
    assert.equal(sent.length, 4);

    await setWebCoursePolicy(api, false);
    await click('返回课程库');
    await click('AI 建课');
    await start('指定资料补验');
    assert(await button('预览读取', picker).isVisible());
    await page.getByLabel('公开 HTTPS 网址').fill(plainUrl);
    await click('预览读取');
    await wait('#web-dialog', plainUrl);
    await capture('m08b-confirm-direct-mobile');
    await confirm(webDialog, '确认读取');
    await page.getByRole('checkbox', { name: /第 1 段/ }).check();
    await click('保存所选摘录');
    await wait('#generation .editor > [role=status]', '摘录已保存');
    await click('预览发送并生成');
    await wait('#ai-dialog', '分母表示平均分成的份数');
    await capture('m08b-confirm-model-mobile');
    await confirm(aiDialog, '取消');
    assert.deepEqual(web.calls.map(item => item.kind), ['search', 'read', 'read']);
    assert.equal(sent.length, 4);
    console.log('通过 M08b：实际 Chrome，默认离线取材、三步确认、只发所选摘录、失败后续做、逐段引用、窄屏指定网址及关外部调用后答题');
  } finally {
    await app.cleanup();
  }
}
