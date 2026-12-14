import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server.mjs';

export async function setup() {
  const testDir = mkdtempSync(join(tmpdir(), 'l-up-test-'));
  let server;
  let port = 0;
  async function start() {
    server = createApp({ testing: true, testDir });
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
