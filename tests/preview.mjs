import { prepareGeneration, setup } from './helpers.mjs';
import { readFileSync } from 'node:fs';

const app = await setup();
if (process.argv.includes('--generate')) {
  try {
    await prepareGeneration(app.origin);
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
console.log(`L-UP 临时验收库：${app.origin}/`);
console.log('仅使用合成数据，按 Ctrl+C 停止并清理。');

async function stop() {
  clearTimeout(timer);
  await app.cleanup();
}

// Limit the lifetime of a background preview without affecting interactive runs.
const timer = process.argv.includes('--timed') ? setTimeout(stop, 2 * 60 * 60 * 1000) : null;
process.once('SIGINT', stop);
