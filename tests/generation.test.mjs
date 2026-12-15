import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { prepareGeneration, sampleChapter, setup, simulate } from './helpers.mjs';
import { firstChapters, profiles, sampleDiagnosis, subject } from './custom-fixture.mjs';

const topic = { topic: '分数入门', depth: '入门' };
const outline = { title: '分数与生活', chapters: ['未选内容不可发送', '纸带与等份'] };
const consent = (job, revision = 2) => ({
  id: crypto.randomUUID(), confirm: true, revision, job: job.id, jobRevision: job.revision
});
const reply = (content, finish_reason = 'stop') => Response.json({
  choices: [{ message: { content }, finish_reason }], usage: { total_tokens: 70 }
});
const config = { provider: '模拟通用 AI', endpoint: 'https://general.example.invalid/v1',
  model: 'tutor', key: 'demo-generation-token', canSearch: false, persist: false };

async function client(t, service = simulate, initialize = true) {
  const calls = [];
  const app = await setup((endpoint, options) => {
    calls.push({ endpoint, body: JSON.parse(options.body) });
    return service(endpoint, options);
  });
  t.after(app.cleanup);
  if (initialize) await prepareGeneration(app.origin);
  async function api(path, data, status = 200, method = data ? 'POST' : 'GET') {
    const response = await fetch(`${app.origin}/api/${path}`, {
      method, headers: { Origin: app.origin, 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify(data)
    });
    const raw = await response.text();
    assert(!raw.includes(config.key));
    const result = JSON.parse(raw);
    assert.equal(response.status, status, `${path}: ${result.message}`);
    return result;
  }
  const latest = async () => (await api('generations'))[0];
  const start = async () => {
    const job = await api('generations', topic);
    await api('ai/general/outline', consent(job));
    return latest();
  };
  return { ...app, api, calls, latest, start, file: join(app.testDir, 'empty', 'library.sqlite') };
}

test('M05：只发确认范围，改大纲、重启续做、同版离线交卷与新版隔离', async t => {
  const { api, calls, latest, start, restart, file } = await client(t);
  const job = await start();
  assert.equal(job.outline.chapters.length, 3);
  assert.deepEqual(await api('courses'), []);
  const edit = { revision: job.revision, outline, selected: 1 };
  const saved = await api(`generations/${job.id}`, edit, 200, 'PUT');
  await api(`generations/${job.id}`, edit, 409, 'PUT');
  await api('ai/general/chapter', consent(job), 409);
  await restart();
  assert.deepEqual(await latest(), saved);
  await api('ai/general/chapter', consent(saved), 409);
  assert.equal(calls.length, 1);
  await api('ai/general', { ...config, revision: 2 }, 200, 'PUT');
  const request = consent(saved, 3);
  const { version } = await api('ai/general/chapter', request);
  await api('ai/general/chapter', request, 409);
  const published = await latest();
  await api('ai/general/chapter', consent(published, 3), 409);
  await api(`generations/${job.id}`, { ...edit, revision: published.revision }, 409, 'PUT');
  assert.deepEqual(calls.map(c => JSON.parse(c.body.messages[1].content)), [
    topic, { ...topic, title: outline.title, chapter: outline.chapters[1] }
  ]);
  assert(calls.every(c => c.endpoint === `${config.endpoint}/chat/completions` &&
    !c.body.tools && !JSON.stringify(c.body).includes(outline.chapters[0])));
  const base = `versions/${version}/`;
  const { lessons, published: timestamp } = await api(`${base}study`);
  assert.equal(lessons.length, 1);
  assert.equal(lessons[0].title, outline.chapters[1]);
  assert(!('explanation' in lessons[0].exercise || 'answer' in lessons[0].exercise || 'answerText' in lessons[0].exercise));
  const draft = (revision, value) => api(`${base}drafts/quiz`, { revision, value, published: timestamp }, 200, 'PUT');
  await draft(0, 1);
  const result = await api(`${base}attempts/quiz`, { revision: 1, choice: 1, published: timestamp });
  assert.equal(result.attempts[0].correct, true);
  assert.equal(result.lessons[0].exercise.explanation, sampleChapter.exercise.explanation);
  await draft(2, 0);
  const original = await api(`${base}study`);
  assert.equal(calls.length, 2);
  const copy = await api('generations', { from: job.id, revision: published.revision });
  const next = await api('ai/general/chapter', consent(copy, 3));
  assert.notEqual(version, next.version);
  assert.deepEqual(await api(`${base}study`), original);
  const courses = await api('courses');
  assert.deepEqual(courses.map(c => [c.course, c.source, c.drafts, c.submissions, c.passed]),
    [[job.course, 'ai', 1, 1, 1], [job.course, 'ai', 0, 0, 0]]);
  await api(`courses/${job.course}`, { scope: 'version', versions: [courses[1]] }, 200, 'DELETE');
  assert.deepEqual(await latest(), published);
  await restart();
  assert.deepEqual(await api(`${base}study`), original);
  assert.equal(calls.length, 3);
  assert(!readFileSync(file).includes(config.key));
});

test('M05：拒绝越权、错误步骤、过期确认、无许可及超限；未发请求不扣次', async t => {
  const { api, calls, latest } = await client(t, simulate, false);
  await api('demo/generations', topic, 404);
  await api('generations', { ...topic, course: 'old' }, 400);
  await api('generations', { ...topic, depth: '' }, 400);
  const job = await api('generations', topic);
  await api('ai/general/outline', consent(job, 0), 403);
  await api('ai/search', { ...config, revision: 0 }, 200, 'PUT');
  await api('ai/policy', { enabled: true, revision: 1, daily: 1 }, 200, 'PUT');
  await api('ai/general/outline', consent(job), 409);
  await api('ai/search/outline', consent(job), 400);
  await api('ai/general', { ...config, revision: 2 }, 200, 'PUT');
  await api('ai/general/outline', consent(job), 409);
  await api('ai/general/chapter', consent(job, 3), 409);
  await api('ai/general/outline', { ...consent(job, 3), confirm: false }, 400);
  await api('ai/general/outline', { ...consent(job, 3), draft: config }, 400);
  assert.equal(calls.length, 0);
  await api('ai/general/outline', consent(job, 3));
  const ready = await latest();
  await api('ai/general/chapter', consent(ready, 3), 429);
  assert.equal(calls.length, 1);
  assert.equal((await api('ai')).used, 1);
  assert.deepEqual(await latest(), ready);
  await api(`generations/${job.id}`, { revision: ready.revision }, 200, 'DELETE');
  assert.deepEqual(await api('generations'), []);
});

test('M05：坏大纲、截断、空正文、越界或不一致的答案、回显和未知字段均不发布', async t => {
  const responses = [
    reply('not-json'), reply(JSON.stringify({ title: '课程', chapters: ['同名', ' 同名'] })),
    reply(JSON.stringify(outline), 'length'), reply(JSON.stringify(outline)),
    ...[{ text: ' ' }, { exercise: undefined }, { version: 'old' },
      ...[{ answer: 5 }, { answer: 0 }, { answer: undefined }, { explanation: ' ' },
        { options: ['2/4', ' 2/4'] }].map(patch => ({ exercise: { ...sampleChapter.exercise, ...patch } }))]
      .map(patch => reply(JSON.stringify({ ...sampleChapter, ...patch }))),
    reply(JSON.stringify({ ...sampleChapter, text: config.key }).replace('demo-', '\\u0064emo-'))
  ];
  const { api, latest, file } = await client(t, () => responses.shift());
  await api('ai/policy', { enabled: true, revision: 2, daily: 20 }, 200, 'PUT');
  await api('generations', topic);
  for (let i = 0; i < 3; i++) {
    await api('ai/general/outline', consent(await latest(), 3), 502);
    assert.equal((await latest()).outline, null);
  }
  await api('ai/general/outline', consent(await latest(), 3));
  const job = await latest();
  for (const changes of [{ selected: -1 }, { outline: { ...outline, chapters: [] } }, { version: 'other' }]) {
    await api(`generations/${job.id}`, { revision: job.revision, outline, selected: 0, ...changes }, 400, 'PUT');
  }
  while (responses.length) {
    await api('ai/general/chapter', consent(await latest(), 3), 502);
    assert.deepEqual((await latest()).outline, outline);
    assert.deepEqual(await api('courses'), []);
  }
  const data = await api('ai');
  assert.equal(data.used, 13);
  assert(data.recent.slice(0, 9).every(row => row.status === 'failed' && row.tokens === 70));
  assert(!readFileSync(file).includes(config.key));
});

test('M05：生成中排他、超时保留任务，重试仅续本章，失效锁拒绝迟到结果', async t => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  let count = 0;
  const { api, start, latest, calls, file } = await client(t, async (endpoint, options) => {
    count++;
    if (count === 2) throw new DOMException('synthetic', 'TimeoutError');
    if (count === 3) {
      started.resolve();
      await pending.promise;
    }
    return simulate(endpoint, options);
  });
  const job = await start();
  await api('ai/general/chapter', consent(job), 502);
  const failed = await latest();
  assert.match(failed.error, /结果未知/);
  assert.deepEqual(failed.outline, job.outline);
  const delayed = api('ai/general/chapter', consent(failed), 409);
  await started.promise;
  try {
    const busy = await latest();
    assert(busy.busy);
    await api('ai/general/chapter', consent(busy), 409);
    await api(`generations/${job.id}`, { revision: busy.revision }, 409, 'DELETE');
    assert.equal(calls.length, 3);
    using db = new DatabaseSync(file);
    db.exec('UPDATE generation_job SET expires=0');
    const interrupted = await latest();
    assert.match(interrupted.error, /中断/);
    await api('ai/general/chapter', consent(interrupted));
  } finally {
    pending.resolve();
    await delayed;
  }
  assert.equal((await api('courses')).length, 1);
  assert.deepEqual((await api('ai')).recent.map(e => [e.action, e.status]),
    [['chapter', 'ok'], ['chapter', 'unknown'], ['chapter', 'unknown'], ['outline', 'ok']]);
});

test('M05：发布事务失败不留半课，服务重启和锁过期后从已存大纲继续', async t => {
  const { api, start, latest, calls, file, restart } = await client(t);
  const job = await start();
  {
    using db = new DatabaseSync(file);
    db.exec(`CREATE TRIGGER abort_publish BEFORE INSERT ON publication BEGIN SELECT RAISE(ABORT,'test'); END`);
    await api('ai/general/chapter', consent(job), 500);
    assert.deepEqual(await api('courses'), []);
    db.exec('DROP TRIGGER abort_publish; UPDATE generation_job SET expires=0');
  }
  await restart();
  const resumed = await latest();
  assert.deepEqual(resumed.outline, job.outline);
  assert.equal(calls.length, 2);
  await api('ai/general', { ...config, revision: 2 }, 200, 'PUT');
  await api('ai/general/chapter', consent(resumed, 3));
  assert.equal(calls.length, 3);
  assert.equal((await api('courses')).length, 1);
});

test('M06：同主题不同基础、部分作答和重启、重排起点、逐步授权及离线包隔离', async t => {
  const { api, calls, restart } = await client(t);
  const get = async id => (await api('generations')).find(item => item.id === id);
  const save = (job, data, status) => api(`generations/${job.id}`, { revision: job.revision, ...data }, status, 'PUT');
  const jobs = [];
  for (const { needs, answers } of profiles) {
    const job = await api('generations', { ...subject, needs });
    await api('ai/general/diagnosis', { ...consent(job), confirm: false }, 400);
    const prepared = await save(job, { needs });
    await api('ai/general/diagnosis', consent(job), 409);
    await api('ai/general/diagnosis', consent(prepared));
    const ready = await get(job.id);
    assert(ready.custom.questions.every(item => !Object.hasOwn(item, 'answer') && !Object.hasOwn(item, 'answerText')));
    await save(ready, { answers: [0, 1, 3] }, 400);
    await save(ready, { answers, results: [] }, 400);
    const partial = await save(ready, { answers: [answers[0], null, null] });
    assert.equal(partial.custom.results, null);
    await api('ai/general/outline', consent(partial), 409);
    const scored = await save(partial, { answers });
    await save(ready, { answers }, 409);
    jobs.push(scored);
  }
  assert.equal(calls.length, 2);
  assert.deepEqual(jobs[0].custom.questions, jobs[1].custom.questions);
  assert.deepEqual(jobs.map(job => job.custom.results.map(item => item.result)), [
    ['待复核', '不确定', '不确定'], ['答对', '答对', '答对']
  ]);
  assert.deepEqual(await api('courses'), []);
  await restart();
  for (const job of jobs) assert.deepEqual(await get(job.id), job);
  assert.equal((await api('ai')).used, 2);
  await api('ai/general', { ...config, revision: 2 }, 200, 'PUT');
  const generated = [];
  for (const [index, job] of jobs.entries()) {
    await api('ai/general/outline', consent(job, 3));
    const suggested = await get(job.id);
    assert.equal(suggested.outline.chapters[suggested.selected], firstChapters[index]);
    const chapters = [...suggested.outline.chapters].reverse();
    const selected = 1;
    chapters[selected] = `修改后的起点 ${index + 1}`;
    const edited = await save(suggested, { outline: { title: `合成课 ${index + 1}`, chapters }, selected });
    await api('ai/general/chapter', consent(suggested, 3), 409);
    const { version } = await api('ai/general/chapter', consent(edited, 3));
    const { lessons, published, attempts } = await api(`versions/${version}/study`);
    assert.equal(lessons.length, 1);
    assert.equal(lessons[0].title, chapters[selected]);
    assert.deepEqual(attempts, []);
    const pack = await api(`versions/${version}/pack`, { published, records: true });
    const serialized = JSON.stringify(pack);
    for (const value of [job.custom.needs.experience, job.custom.needs.goal, sampleDiagnosis.questions[0].prompt]) {
      assert(!serialized.includes(value));
    }
    const copy = await api('generations', { from: job.id, revision: (await get(job.id)).revision });
    assert.deepEqual(copy.custom, edited.custom);
    assert.deepEqual(copy.outline, edited.outline);
    assert.equal(copy.selected, selected);
    await api(`generations/${copy.id}`, { revision: copy.revision }, 200, 'DELETE');
    generated.push({ ...subject, title: edited.outline.title, chapter: chapters[selected],
      goal: job.custom.needs.goal, time: job.custom.needs.time, conditions: job.custom.needs.conditions });
  }
  assert.deepEqual(calls.map(c => JSON.parse(c.body.messages[1].content)), [
    subject, subject, ...jobs.flatMap((job, index) => [
      { ...subject, needs: job.custom.needs, diagnosis: job.custom.results }, generated[index]
    ])
  ]);
  assert(calls.every(c => !c.body.tools && c.endpoint === `${config.endpoint}/chat/completions`));
  assert.equal((await api('ai')).used, 6);
});

test('M06：拒绝坏诊断并保留需求；本机可改答，不伪造结果，通用旧任务升级无需诊断', async t => {
  const { api, calls, latest, file, restart } = await client(t, (endpoint, options) => {
    if (calls.length > 2) return simulate(endpoint, options);
    const value = structuredClone(sampleDiagnosis);
    if (calls.length === 1) value.questions.pop();
    else Object.assign(value.questions[0], { answer: 9, answerText: undefined });
    return reply(JSON.stringify(value));
  });
  const generic = await api('generations', subject);
  {
    using db = new DatabaseSync(file);
    db.exec('ALTER TABLE generation_job DROP COLUMN custom');
  }
  await restart();
  assert.deepEqual(await latest(), generic);
  await api('ai/general', { ...config, revision: 2 }, 200, 'PUT');
  await api('generations', { ...subject, needs: { ...profiles[0].needs, goal: ' ' } }, 400);
  await api('generations', { ...subject, needs: { ...profiles[0].needs, attachment: 'extra' } }, 400);
  const job = await api('generations', { ...subject, needs: profiles[0].needs });
  for (let i = 0; i < 2; i++) {
    await api('ai/general/diagnosis', consent(await latest(), 3), 502);
    assert.deepEqual((await latest()).custom, job.custom);
  }
  await api('ai/general/diagnosis', consent(await latest(), 3));
  const ready = await latest();
  const scored = await api(`generations/${job.id}`, { revision: ready.revision, answers: profiles[0].answers }, 200, 'PUT');
  const revised = await api(`generations/${job.id}`, { revision: scored.revision, answers: profiles[1].answers }, 200, 'PUT');
  assert(revised.custom.results.every(item => item.result === '答对'));
  await api('ai/general/outline', consent(scored, 3), 409);
  await api('ai/general/diagnosis', consent(generic, 3), 409);
  await api('ai/general/outline', consent(generic, 3));
  assert.equal(calls.length, 4);
  assert.deepEqual(JSON.parse(calls.at(-1).body.messages[1].content), subject);
  assert.deepEqual(await api('courses'), []);
});
