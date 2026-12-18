import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server.mjs';
import { firstChapters, sampleDiagnosis } from './custom-fixture.mjs';
import { pdfReply, timingReply } from './pdf-fixture.mjs';

export const sampleChapter = {
  goal: '判断一个分数表示多少个相等的部分。',
  text: '把一个整体平均分成若干份，分母表示总份数，分子表示取了几份。只有每一份一样大，才能直接按份数写分数。',
  example: '把一条纸带等分成 4 段，涂色 1 段。涂色部分占整条纸带的 1/4。',
  summary: '先看是否等分，再数总份数和取走的份数。',
  exercise: { prompt: '一张纸平均分成 4 份，取出 2 份。取出的部分占整张纸的多少？',
    options: ['1/4', '2/4', '3/4'], answer: 1, answerText: '2/4', explanation: '总共 4 等份，取了 2 份，所以是 2/4。' }
};

export async function prepareGeneration(origin) {
  const put = async (route, data) => {
    const response = await fetch(`${origin}/api/ai/${route}`, {
      method: 'PUT', headers: { Origin: origin, 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify(data)
    });
    if (!response.ok) throw new Error('无法初始化模拟通用 AI');
  };
  await put('general', { revision: 0, provider: '模拟通用 AI', endpoint: 'https://general.example.invalid/v1',
    model: 'tutor', key: 'demo-generation-token', canSearch: false, persist: false });
  await put('policy', { revision: 1, enabled: true, daily: 10 });
}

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
  if (messages[0].content.startsWith('生成三道用于选课起点')) {
    return Response.json({ choices: [{ message: { content: JSON.stringify(sampleDiagnosis) } }], usage: { total_tokens: 90 } });
  }
  if (messages[0].content.startsWith('生成定制课程大纲')) {
    const { diagnosis, topic } = JSON.parse(messages[1].content);
    const chapters = diagnosis.every(item => item.result === '答对') ?
      [firstChapters[1], '复核配方用量', '独立完成换算'] : [firstChapters[0], '等值分数练习', '从配方中找分数'];
    const content = JSON.stringify({ title: `定制 · ${topic}`, chapters });
    return Response.json({ choices: [{ message: { content } }], usage: { total_tokens: 60 } });
  }
  if (messages[0].content.startsWith('生成通用课程大纲')) {
    const { topic } = JSON.parse(messages[1].content);
    const chapters = ['认识整体与等份', '分子和分母', '比较同分母分数'];
    return Response.json({ choices: [{ message: { content: JSON.stringify({ title: topic, chapters }) } }], usage: { total_tokens: 60 } });
  }
  if (messages[0].content.startsWith('生成一章正文')) {
    if (model === 'interrupt') throw new DOMException('Synthetic timeout', 'TimeoutError');
    const input = JSON.parse(messages[1].content);
    const { chapter, excerpts } = input;
    const material = structuredClone(sampleChapter);
    if (excerpts) {
      const content = JSON.stringify(input.figure ? timingReply(input) : pdfReply(material, excerpts, model));
      return Response.json({ choices: [{ message: { content } }], usage: { total_tokens: 90 } });
    }
    material.text = `「${chapter}」合成样例：${material.text}`;
    if (model === 'invalid') material.exercise.answer = 0;
    return Response.json({ choices: [{ message: { content: JSON.stringify(material) } }], usage: { total_tokens: 180 } });
  }
  const content = messages.length === 1 ? 'OK' :
    `模拟讲解：${messages.at(-1).content}\n可以先找出已知条件，再用一个简单的例子逐步核对结果。`;
  return Response.json({ choices: [{ message: { content } }], usage: { total_tokens: 24 } });
}

export async function setup(mock = simulate, webMock, codeRunner) {
  const testDir = mkdtempSync(join(tmpdir(), 'l-up-test-'));
  let server;
  let port = 0;
  async function start() {
    server = createApp({ testing: true, testDir, mock, webMock, codeRunner });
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
