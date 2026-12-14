import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server.mjs';

export async function simulate(endpoint, options) {
  const { pathname, hostname } = new URL(endpoint);
  if (options.method === 'GET') {
    if (!pathname.endsWith('/models')) return Response.json({}, { status: 404 });
    if (options.headers.Authorization === 'Bearer demo-invalid') return Response.json({}, { status: 401 });
    const ids = hostname.startsWith('search.') ? ['lookup', 'lookup-lite'] : ['tutor', 'tutor-lite'];
    return Response.json({ data: [...ids, 'fault', 'busy', 'timeout'].map(id => ({ id })) });
  }
  if (!/\/chat\/completions\/?$/.test(pathname)) return new Response('<html>Mock home</html>');
  const { messages, model } = JSON.parse(options.body);
  if (model === 'timeout') throw new DOMException('Synthetic timeout', 'TimeoutError');
  if (model === 'fault') return Response.json({ error: options.headers.Authorization }, { status: 401 });
  if (model === 'busy') return Response.json({}, { status: 429 });
  const content = messages.length === 1 ? 'OK' :
    `模拟讲解：${messages.at(-1).content}\n可以先找出已知条件，再用一个简单的例子逐步核对结果。`;
  return Response.json({ choices: [{ message: { content } }], usage: { total_tokens: 24 } });
}

export async function setup(mock = simulate) {
  const testDir = mkdtempSync(join(tmpdir(), 'l-up-test-'));
  let server;
  let port = 0;
  async function start() {
    server = createApp({ testing: true, testDir, mock });
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    port = server.address().port;
  }
  async function stop() {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
  await start();
  return {
    testDir,
    origin: `http://127.0.0.1:${port}`,
    async restart() {
      await stop();
      await start();
    },
    async cleanup() {
      if (server.listening) await stop();
      rmSync(testDir, { recursive: true, maxRetries: 3 });
    }
  };
}
