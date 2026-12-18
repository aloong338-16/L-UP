import { prepareGeneration, setup } from './helpers.mjs';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { client, generate, seedAssessment, seedPractice } from './transfer-fixture.mjs';
import { webFixture } from './web-fixture.mjs';
import { prepareWebCourse, simulateWebCourse } from './web-course-fixture.mjs';
import { m10Runner } from './m10-runner.mjs';

const web = process.argv.includes('--web');
const webCourse = process.argv.includes('--web-course');
const code = process.argv.includes('--code');
const m10 = process.argv.includes('--m10');
const m11 = process.argv.includes('--m11');
const m12 = process.argv.includes('--m12');
const background = process.argv.includes('--timed');
const lifetimeMinutes = 30;
if (code && process.argv.slice(2).some(arg => !['--code', '--timed'].includes(arg))) {
  throw new Error('编程练习验收入口不与其他预览模式合用');
}
if (m10 && process.argv.slice(2).some(arg => !['--m10', '--timed'].includes(arg))) {
  throw new Error('M10 批改验收入口不与其他预览模式合用');
}
if (m11 && process.argv.slice(2).some(arg => !['--m11', '--timed'].includes(arg))) {
  throw new Error('M11 学习整理验收入口不与其他预览模式合用');
}
if (m12 && process.argv.slice(2).some(arg => !['--m12', '--timed'].includes(arg))) {
  throw new Error('M12 复习验收入口不与其他预览模式合用');
}
if ((web || webCourse) && process.argv.some(arg => ![web ? '--web' : '--web-course', '--timed'].includes(arg) && arg.startsWith('--'))) {
  throw new Error('联网取材验收入口不与其他预览模式合用');
}
const app = webCourse ? await setup(simulateWebCourse, webFixture().transport) :
  web ? await setup(() => { throw new Error('M08a 不调用模型'); }, webFixture().transport) :
    m10 ? await setup(undefined, undefined, m10Runner) : await setup();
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
const fixture = m10 ? 'm10' : m11 || m12 ? 'm11' : code ? 'code' : process.argv.includes('--routes') ? 'routes' :
  process.argv.includes('--assessment') || process.argv.includes('--ai') ? 'assessment' : null;
if (fixture) {
  try {
    const response = await fetch(`${app.origin}/api/courses/import`, {
      method: 'POST', headers: { Origin: app.origin, 'Content-Type': 'application/json' },
      body: readFileSync(new URL(`./fixtures/${fixture}.json`, import.meta.url))
    });
  if (!response.ok) throw new Error('无法载入验收样课');
  if (m10) {
    const general = await fetch(`${app.origin}/api/ai/general`, {
      method: 'PUT', headers: { Origin: app.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: 0, provider: '模拟通用 AI', endpoint: 'https://general.example.invalid/v1',
        model: 'tutor', key: 'demo-m10-token', canSearch: false, persist: false })
    });
    if (!general.ok) throw new Error('无法初始化 M10 模拟通用 AI');
    const policy = await fetch(`${app.origin}/api/ai/policy`, {
      method: 'PUT', headers: { Origin: app.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: 1, enabled: true, review: false, daily: 10 })
    });
    if (!policy.ok) throw new Error('无法初始化 M10 调用设置');
  }
  } catch (error) {
    await app.cleanup();
    throw error;
  }
}
let commands;
let restarting;
let stopping;
if (code) {
  console.log(`L-UP 临时编程练习验收库：${app.origin}/`);
} else if (m10) {
  console.log(`L-UP 临时 M10 批改验收库：${app.origin}/#${'m10-synthetic-1'}`);
  console.log('已配置模拟通用 AI 和本地合成运行器；模型、判题和课程均只使用合成数据。');
} else if (m11) {
  console.log(`L-UP 临时 M11 学习整理验收库：${app.origin}/#m11-synthetic-1`);
  console.log('笔记、收藏、错题重练和历史提交只使用合成课程与独立临时库。');
} else if (m12) {
  console.log(`L-UP 临时 M12 复习验收库：${app.origin}/#review`);
  console.log('复习卡、答案揭示和间隔安排只使用合成课程与独立临时库。');
} else if (webCourse) {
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
if ((code || m11 || m12) && !background) {
  console.log('保存后输入 r 并回车重启服务（保留本库和地址），输入 q 并回车退出并清理。');
  commands = createInterface({ input: process.stdin, terminal: false });
  commands.on('line', async line => {
    if (line.trim() === 'q') return stop();
    if (line.trim() !== 'r' || restarting || stopping) return;
    restarting = app.restart();
    try {
      await restarting;
      console.log(`服务已重启，请刷新原页面：${app.origin}/${m11 ? '#m11-synthetic-1' : m12 ? '#review' : ''}`);
    } catch {
      console.error('重启失败，请检查端口是否被占用。');
    } finally {
      restarting = null;
    }
  });
}
console.log(`仅使用合成数据，${lifetimeMinutes} 分钟后自动停止并清理，也可按 Ctrl+C 提前退出。`);

async function cleanup() {
  clearTimeout(timer);
  if (commands) {
    commands.close();
    process.stdin.destroy();
  }
  await restarting?.catch(() => {});
  await Promise.all([app.cleanup(), second?.cleanup()]);
}

function stop() {
  return stopping ??= cleanup();
}

const timer = setTimeout(() => {
  console.log('临时预览已到期，正在关闭并清理。');
  return stop();
}, lifetimeMinutes * 60 * 1000);
process.once('SIGINT', stop);
