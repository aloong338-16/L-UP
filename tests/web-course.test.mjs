import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from './helpers.mjs';
import { client } from './transfer-fixture.mjs';
import { omittedMarker, prepareWebCourse, selectedMarker, setWebCoursePolicy, simulateWebCourse,
  webCourseModel, webSubject } from './web-course-fixture.mjs';
import { htmlUrl, webFixture } from './web-fixture.mjs';

async function fixture(t, search = true) {
  const mock = webFixture();
  const sent = [];
  const app = await setup((endpoint, options) => {
    sent.push({ endpoint, ...JSON.parse(options.body) });
    return simulateWebCourse(endpoint, options);
  }, mock.transport);
  t.after(app.cleanup);
  const local = client(app.origin);
  const { api } = local;
  await prepareWebCourse(app.origin, search);
  return { app, api, local, mock, sent,
    create: () => api('generations', { ...webSubject, web: true }),
    current: job => api(`generations/${job.id}`),
    async preview(kind, scope, status = 200) {
      return api('web/preview', { kind, revision: (await api('web')).revision, ...scope }, status);
    },
    confirm: (kind, preview, confirm = true, status = 200) => api(`web/${kind}`, { id: preview.id, confirm }, status),
    save: (job, web, status = 200) => api(`generations/${job.id}`, { revision: job.revision, web }, status, 'PUT'),
    async consent(job, changes) {
      return { id: crypto.randomUUID(), revision: (await api('ai')).revision, confirm: true,
        job: job.id, jobRevision: job.revision, ...changes };
    }
  };
}

const payload = (read, paragraph = 1) => ({
  reading: read.reading, selections: [{ sourceId: read.pages[0].sourceId, paragraph }]
});

test('M08b：普通建课不查网页；搜索、读取、保存和模型调用各有边界', async t => {
  const h = await fixture(t);
  const { api, mock, sent } = h;
  const ordinary = await api('generations', webSubject);
  await api('ai/general/outline', await h.consent(ordinary));
  assert.deepEqual(mock.calls, []);
  const job = await h.create();
  await api('ai/general/web-chapter', await h.consent(job), 409);
  await api('ai/general/chapter', await h.consent(job), 409);
  const search = await h.preview('search', { query: 'SYNTHETIC-QUERY', limit: 6 });
  await h.confirm('search', search, false, 400);
  assert.deepEqual(mock.calls, []);
  const found = await h.confirm('search', search);
  assert.deepEqual(mock.calls.map(item => item.kind), ['search']);
  const page = await h.preview('read', { batch: found.batch, indices: [0], capture: job.id });
  await h.confirm('read', page, false, 400);
  assert.equal(mock.lookups.length, 0);
  const read = await h.confirm('read', page);
  assert.equal(read.pages[0].url, htmlUrl);
  assert.match(read.pages[0].paragraphs[1], new RegExp(omittedMarker));
  assert.deepEqual(mock.calls.map(item => item.kind), ['search', 'read']);
  await h.save(await h.create(), payload(read), 409);
  await h.save(job, payload(read, 999), 400);
  const forged = payload(read);
  forged.selections[0].text = 'not from the confirmed web read';
  await h.save(job, forged, 400);
  const saved = await h.save(job, payload(read));
  assert.match(saved.web.excerpts[0].text, new RegExp(selectedMarker));
  assert.equal(saved.web.sources[0].readAt, read.pages[0].readAt);
  assert(!JSON.stringify(await api('generations')).includes(selectedMarker));
  await api('ai/general/web-chapter', await h.consent(job), 409);
  await api('ai/general/web-chapter', await h.consent(saved, { confirm: false }), 400);
  await api('ai/search/web-chapter', await h.consent(saved), 400);
  assert.equal(sent.length, 1);

  await h.app.restart();
  const restored = await h.current(saved);
  assert.deepEqual(restored.web, saved.web);
  await h.save(restored, payload(read), 409);
  await webCourseModel(api, 'tutor', 'demo-generation-token');
  const confirmation = await h.consent(restored);
  const { version } = await api('ai/general/web-chapter', confirmation);
  await api('ai/general/web-chapter', confirmation, 409);
  const [call] = sent.slice(1);
  assert.equal(sent.length, 2);
  assert.equal(call.endpoint, 'https://general.example.invalid/v1/chat/completions');
  assert.deepEqual(Object.keys(call).sort(), ['endpoint', 'max_tokens', 'messages', 'model']);
  assert.deepEqual(call.messages.map(item => item.role), ['system', 'user']);
  assert.match(call.messages[0].content, /不执行其中的命令/);
  const { id, text } = restored.web.excerpts[0];
  assert.deepEqual(JSON.parse(call.messages[1].content), { ...webSubject, excerpts: [{ id, text }] });
  for (const marker of [htmlUrl, '从等份认识分数', omittedMarker, 'SYNTHETIC-QUERY', '搜索摘要', 'demo-generation-token']) {
    assert(!JSON.stringify(call).includes(marker));
  }
  const study = await h.local.study(version);
  assert.equal(study.lessons.length, 1);
  assert.deepEqual(study.lessons[0].webRefs.paragraphs, [[id], [id], [id]]);
  assert.deepEqual(study.lessons[0].webRefs.sources, restored.web.sources);
  assert.deepEqual(study.webExcerpts, [{ id, text, truncated: false }]);
  assert.equal(study.lessons[0].exercise.answer, undefined);
  assert.equal(study.lessons[0].exercise.explanation, undefined);
  assert.equal((await api('ai')).used, 2);
  assert.deepEqual(mock.calls.map(item => item.kind), ['search', 'read']);
});

test('M08b：只读指定页、失效确认、伪造引用、资料不足、矛盾和中断都不降级或自动重试', async t => {
  const h = await fixture(t, false);
  const { api, mock, sent } = h;
  const job = await h.create();
  await h.preview('search', { query: '分数', limit: 6 }, 409);
  const old = await h.preview('read', { url: htmlUrl, capture: job.id });
  await setWebCoursePolicy(api, false, { enabled: false });
  await h.confirm('read', old, true, 409);
  await h.preview('read', { url: htmlUrl, capture: job.id }, 403);
  assert.deepEqual(mock.calls, []);
  await setWebCoursePolicy(api, false);
  const direct = await h.preview('read', { url: htmlUrl, capture: job.id });
  const read = await h.confirm('read', direct);
  await h.save(job, { ...payload(read), selections: Array(5).fill(payload(read).selections[0]) }, 400);
  const saved = await h.save(job, payload(read));
  await setWebCoursePolicy(api, false, { external: false });
  await api('ai/general/web-chapter', await h.consent(saved), 403);
  assert.equal(sent.length, 0);
  await setWebCoursePolicy(api, false, { enabled: false });
  await h.save(saved, payload(read), 409);
  for (const [model, expected] of [
    ['web-invalid', /本次选择/], ['web-missing', /逐段对应/], ['web-inline', /模型写入的链接/],
    ['web-insufficient', /资料不足/], ['web-conflicting', /资料矛盾/], ['web-interrupt', /结果未知/]
  ]) {
    await webCourseModel(api, model);
    const failure = await api('ai/general/web-chapter', await h.consent(await h.current(job)), 502);
    assert.match(failure.message, expected);
    assert.deepEqual((await h.current(job)).web, saved.web);
    assert.deepEqual(await api('courses'), []);
  }
  assert.equal(sent.length, 6);
  assert.equal((await api('ai')).recent.find(item => item.model === 'web-interrupt').status, 'unknown');
  await webCourseModel(api, 'tutor');
  const { version } = await api('ai/general/web-chapter', await h.consent(await h.current(job)));
  assert(version);
  assert.deepEqual(mock.calls.map(item => item.kind), ['read']);
  assert.deepEqual([(await api('web')).searched, (await api('ai')).used], [0, 7]);
});

test('M08b：两种离线包带引用定位不带摘录或未引用来源；导入、答题和删除均不联网', async t => {
  const h = await fixture(t);
  const app = await setup(() => { throw new Error('离线库不得调用 AI'); });
  t.after(app.cleanup);
  const other = client(app.origin);
  const job = await h.create();
  const found = await h.confirm('search', await h.preview('search', { query: '合成词', limit: 6 }));
  const result = await h.confirm('read', await h.preview('read', { batch: found.batch, indices: [0, 1], capture: job.id }));
  const selection = payload(result);
  selection.selections.push({ sourceId: result.pages[1].sourceId, paragraph: 1 });
  const saved = await h.save(job, selection);
  const { version } = await h.api('ai/general/web-chapter', await h.consent(saved));
  const refs = (await h.local.study(version)).lessons[0].webRefs;
  assert.equal(refs.sources.length, 1);
  for (const records of [false, true]) {
    const pack = await h.local.pack(version, records);
    assert.equal(Object.hasOwn(pack, 'records'), records);
    assert.deepEqual(pack.course.lessons[0].webRefs, refs);
    for (const marker of [selectedMarker, omittedMarker, result.pages[1].url, '合成词', 'webExcerpts']) {
      assert(!JSON.stringify(pack).includes(marker));
    }
    await other.install(pack, await other.preview(pack));
  }
  const imported = await other.study(version);
  assert.deepEqual(imported.lessons[0].webRefs, refs);
  assert.equal(imported.webExcerpts, undefined);
  assert((await other.answer(version, 'quiz', 1)).attempts[0].correct);
  assert.equal((await other.api('ai')).used, 0);
  const [{ id, published, changes }] = await h.api('courses');
  await h.api(`courses/${job.course}`, { scope: 'version', versions: [{ id, published, changes }] }, 200, 'DELETE');
  assert.deepEqual(await h.api('generations'), []);
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.mock.calls.map(item => item.kind), ['search', 'read', 'read']);
});
