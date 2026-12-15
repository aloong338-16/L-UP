import assert from 'node:assert/strict';
import { firstChapters, profiles, subject } from './custom-fixture.mjs';
import { prepareGeneration, setup, simulate } from './helpers.mjs';

export async function checkCustom(page, capture) {
  const sent = [];
  const app = await setup((endpoint, options) => {
    sent.push(JSON.parse(JSON.parse(options.body).messages[1].content));
    return simulate(endpoint, options);
  });
  try {
    await prepareGeneration(app.origin);
    await page.context().route(`${app.origin}/**`, route => route.continue());
    await page.setViewportSize({ width: 1366, height: 880 });
    await page.goto(app.origin);
    const click = selector => page.locator(selector).click();
    const has = (selector, hasText) => page.locator(selector, { hasText }).first().waitFor();
    const generate = () => click('#generation [value=generate]');
    const confirm = () => click('#ai-dialog [type=submit]');
    const cancel = () => click('#ai-dialog .dialog-bar:last-child [data-dismiss]');
    await click('[data-go="generate/"]');
    await has('h2', '新建通用课程');
    assert.equal(await page.locator('[name=goal]').count(), 0);
    for (const [index, { needs, answers }] of profiles.entries()) {
      await click('[data-go="generate/custom"]');
      await has('h2', '新建定制课程');
      await page.fill('[name=topic]', subject.topic);
      for (const [name, value] of Object.entries(needs)) await page.fill(`[name=${name}]`, value);
      if (index === 1) await page.setViewportSize({ width: 375, height: 812 });
      await capture(index ? 'custom-needs-small' : 'custom-needs');
      await generate();
      await has('#ai-dialog', '生成诊断题');
      assert(!(await page.locator('#ai-dialog').innerText()).includes(needs.experience));
      if (!index) {
        await cancel();
        assert.equal(sent.length, 0);
        await page.reload();
        await has('[role=status]', '需求已保存');
        assert.equal(await page.inputValue('[name=goal]'), needs.goal);
        await generate();
      }
      await confirm();
      await has('.diagnosis-form', '诊断题');
      const select = (i, choice) => page.locator(`[name=diagnosis-${i}][value="${choice}"]`).check();
      await select(0, answers[0]);
      await click('[value=save]');
      await has('[role=status]', '作答已保存');
      await page.reload();
      assert(await page.isChecked(`[name=diagnosis-0][value="${answers[0]}"]`));
      assert.equal(await page.locator('[value=generate]').count(), 0);
      await capture(index ? 'custom-questions-small' : 'custom-questions');
      await select(1, answers[1]);
      await select(2, answers[2]);
      await click('[value=save]');
      await has('[data-result]', index ? '三项均答对' : '优先补齐相关基础');
      assert.equal(sent.length, index * 3 + 1);
      await generate();
      await has('#ai-dialog', '本次诊断摘要');
      await has('#ai-dialog', needs.experience);
      assert(!(await page.locator('#ai-dialog').innerText()).includes('每份大小不同'));
      await capture(index ? 'custom-consent-small' : 'custom-consent');
      await confirm();
      const start = '.start-point';
      await has(start, firstChapters[index]);
      const chapters = '.outline li';
      await click(`${chapters}:nth-child(2) [data-edit=up]`);
      await has(start, `第 2 章 · ${firstChapters[index]}`);
      const chosen = index ? '独立练习配方换算' : '纸带等份入门';
      await page.fill(`${chapters}:nth-child(1) [name=chapter]`, chosen);
      await page.getByRole('radio', { name: '从第 1 章开始' }).check();
      await click('[value=save]');
      await has('[role=status]', '大纲已保存');
      await page.reload();
      await has(start, chosen);
      await capture(index ? 'custom-outline-small' : 'custom-outline');
      await generate();
      await has('#ai-dialog', chosen);
      await has('#ai-dialog', needs.goal);
      assert(!(await page.locator('#ai-dialog').innerText()).includes(needs.experience));
      assert(!(await page.locator('#ai-dialog').innerText()).includes(firstChapters[index]));
      await confirm();
      await has('.notice', '已发布到课程库');
      await click('#generation [data-course]');
      await has('article h1', chosen);
      assert.equal(sent.at(-1).chapter, chosen);
      await click('nav [data-go=library]');
      await click('[data-go="generate/"]');
    }
    await has('#generation', '今日已用 6 / 10 次');
    assert.equal(sent.length, 6);
    assert.deepEqual(sent.filter((_, i) => i % 3 === 0), [subject, subject]);
    console.log('通过：M06 两种基础、确认范围、取消零调用、作答恢复、不同起点、重排并发布、窄屏及通用课入口');
  } finally {
    await app.cleanup();
  }
}
