import { setup } from './helpers.mjs';

const app = await setup();
console.log(`L-UP 临时验收库：${app.origin}/`);
console.log('仅使用合成数据，按 Ctrl+C 停止并清理。');

async function stop() {
  clearTimeout(timer);
  await app.cleanup();
}

// Limit the lifetime of a background preview without affecting interactive runs.
const timer = process.argv.includes('--timed') ? setTimeout(stop, 2 * 60 * 60 * 1000) : null;
process.once('SIGINT', stop);
