import { prepareGeneration, setup } from './helpers.mjs';
import { readFileSync } from 'node:fs';
import { client, generate, seedAssessment, seedPractice } from './transfer-fixture.mjs';
import { webFixture } from './web-fixture.mjs';
import { prepareWebCourse, simulateWebCourse } from './web-course-fixture.mjs';

const web = process.argv.includes('--web');
const webCourse = process.argv.includes('--web-course');
if ((web || webCourse) && process.argv.some(arg => ![web ? '--web' : '--web-course', '--timed'].includes(arg) && arg.startsWith('--'))) {
  throw new Error('联网取材验收入口不与其他预览模式合用');
}
const app = webCourse ? await setup(simulateWebCourse, webFixture().transport) :
  web ? await setup(() => { throw new Error('M08a 不调用模型'); }, webFixture().transport) : await setup();
let second;
const transfer = process.argv.includes('--transfer');
if (transfer) {
  try {
    second = await setup();
    await generate(app.origin);
    await seedAssessment(client(app.origin));
    await seedPractice(client(app.origin));
  } catch (error) {
    await Promise.all([app.cleanup(), second?.cleanup()]);
    throw error;
  }
}
if (webCourse || process.argv.some(arg => ['--generate', '--custom', '--pdf'].includes(arg))) {
  try {
    if (webCourse) await prepareWebCourse(app.origin);
    else await prepareGeneration(app.origin);
  } catch (error) {
    await app.cleanup();
    throw error;
  }
}
const fixture = process.argv.includes('--routes') ? 'routes' :
  process.argv.includes('--assessment') || process.argv.includes('--ai') ? 'assessment' : null;
if (fixture) {
  try {
    const response = await fetch(`${app.origin}/api/courses/import`, {
      method: 'POST', headers: { Origin: app.origin, 'Content-Type': 'application/json' },
      body: readFileSync(new URL(`./fixtures/${fixture}.json`, import.meta.url))
    });
    if (!response.ok) throw new Error('无法载入验收样课');
  } catch (error) {
    await app.cleanup();
    throw error;
  }
}
if (webCourse) {
  console.log(`L-UP 临时联网资料课验收库：${app.origin}/#generate/`);
  console.log('已配置模拟搜索与普通通用 AI，所有请求只使用合成数据，不需部署 SearXNG。');
} else if (web) {
  console.log(`L-UP 临时联网取材验收库：${app.origin}/#web/`);
  console.log('搜索与读取均使用合成响应，不需部署 SearXNG，不使用真实地址或密钥。');
} else if (transfer) {
  console.log(`L-UP 临时验收库 A（合成 AI 课、多阶段与分头续学样课）：${app.origin}/`);
  console.log(`L-UP 临时验收库 B（空库，无 AI 配置）：${second.origin}/`);
  console.log('A 的模拟调用初始 2 次，B 为 0 次；离线包流程不应增加两库计次。');
} else console.log(`L-UP 临时验收库：${app.origin}/`);
console.log('仅使用合成数据，按 Ctrl+C 停止并清理。');

async function stop() {
  clearTimeout(timer);
  await Promise.all([app.cleanup(), second?.cleanup()]);
}

// Limit the lifetime of a background preview without affecting interactive runs.
const timer = process.argv.includes('--timed') ? setTimeout(stop, 2 * 60 * 60 * 1000) : null;
process.once('SIGINT', stop);
