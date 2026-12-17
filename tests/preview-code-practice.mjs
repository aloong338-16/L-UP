import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { createApp } from '../server.mjs';
import { openCWasmCandidate } from '../runner/c-wasm-runner.mjs';

const base = realpathSync(tmpdir());
const runner = openCWasmCandidate(join(import.meta.dirname, '..'));
if (!runner.available()) throw new Error('隔离运行器不可用，请完整解包再启动预览。');
const testDir = mkdtempSync(join(base, 'l-up-code-practice-'));
const app = createApp({ testing: true, testDir, codeRunner: runner });
const stop = new AbortController();
const quit = () => stop.abort();
const commands = createInterface({ input: process.stdin, terminal: false });
commands.on('line', line => { if (line.trim() === 'q') quit(); });
process.once('SIGINT', quit);
const timeout = setTimeout(quit, 30 * 60 * 1000);
try {
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const origin = `http://127.0.0.1:${app.address().port}`;
  const fixture = readFileSync(new URL('./fixtures/code-practice.json', import.meta.url));
  const response = await fetch(`${origin}/api/courses/import`, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: fixture, signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw new Error('无法载入合成验收课');
  console.log(`L-UP 临时 C 编程验收库：${origin}/#c-stdio-1`);
  console.log('仅用合成代码。输入 q 并回车可停止，30 分钟后自动停止并清理。');
  if (!stop.signal.aborted) await once(stop.signal, 'abort');
} finally {
  clearTimeout(timeout);
  process.off('SIGINT', quit);
  commands.close();
  process.stdin.destroy();
  if (app.listening) {
    const closed = once(app, 'close');
    app.close();
    app.closeAllConnections();
    await closed;
  }
  if (!/^l-up-code-practice-[^\\/]+$/.test(relative(base, realpathSync(testDir))))
    throw new Error('临时目录未隔离');
  rmSync(testDir, { recursive: true, maxRetries: 3 });
}
