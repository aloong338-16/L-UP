import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { pdfLimits } from '../public/pdf-scope.js';
import { prepareGeneration, setup, simulate } from './helpers.mjs';
import { omittedMarker, pdfRefs, pdfSubject, samplePdf, timingEvidence, timingTopic } from './pdf-fixture.mjs';
import { client } from './transfer-fixture.mjs';

async function fixture(t, mock = simulate) {
  const sent = [];
  const app = await setup((endpoint, options) => {
    sent.push({ endpoint, ...JSON.parse(options.body) });
    return mock(endpoint, options);
  });
  t.after(() => app.cleanup());
  await prepareGeneration(app.origin);
  const local = client(app.origin);
  const { api } = local;
  const create = (pdf = samplePdf) => api('generations', { ...pdfSubject, pdf });
  const current = job => api(`generations/${job.id}`);
  const consent = (job, changes) => ({
    id: randomUUID(), revision: 2, confirm: true, job: job.id, jobRevision: job.revision, ...changes
  });
  const model = async id => {
    const { revision } = await api('ai');
    await api('ai/general', { revision, provider: '模拟通用 AI', endpoint: 'https://general.example.invalid/v1',
      model: id, key: '', persist: false, canSearch: true }, 200, 'PUT');
    return revision + 1;
  };
  return { app, local, api, sent, create, current, consent, model };
}

test('M07：本机只保存已选摘录，逐次确认与旧修订隔离，单步生成的接收方和字段精确匹配', async t => {
  const { app, local, api, sent, create, current, consent } = await fixture(t);
  const job = await create();
  const compact = await api('generations');
  assert.equal(compact[0].pdf, true);
  assert(!JSON.stringify(compact).includes(samplePdf.name));
  assert.deepEqual((await current(job)).pdf, samplePdf);
  await api('ai/general/pdf-chapter', consent(job, { confirm: false }), 400);
  await api('ai/general/pdf-chapter', consent(job, { pdf: samplePdf }), 400);
  await api('ai/general/chapter', consent(job), 409);
  await api('ai/search/pdf-chapter', consent(job), 400);
  const saved = await api(`generations/${job.id}`, { revision: job.revision, pdf: samplePdf }, 200, 'PUT');
  await api('ai/general/pdf-chapter', consent(job), 409);
  await api('ai/general/pdf-chapter', consent(saved, { revision: 1 }), 409);
  assert.equal((await api('ai')).used, 0);
  assert.equal(sent.length, 0);

  await app.restart();
  const renewed = await current(saved);
  assert.deepEqual(renewed.pdf, samplePdf);
  await prepareGenerationAfterRestart(api);
  const revision = (await api('ai')).revision;
  const request = consent(renewed, { revision });
  const { version } = await api('ai/general/pdf-chapter', request);
  await api('ai/general/pdf-chapter', request, 409);
  assert.equal((await api('ai')).used, 1);
  assert.equal(sent.length, 1);
  const call = sent[0];
  assert.equal(call.endpoint, 'https://general.example.invalid/v1/chat/completions');
  assert.equal(call.model, 'tutor');
  assert.deepEqual(Object.keys(call).sort(), ['endpoint', 'max_tokens', 'messages', 'model']);
  assert.deepEqual(JSON.parse(call.messages[1].content), { ...pdfSubject,
    excerpts: [{ id: 'p2', ...samplePdf.pages[0] }] });
  for (const marker of [samplePdf.name, omittedMarker, 'demo-generation-token']) {
    assert(!JSON.stringify(call).includes(marker));
  }
  const study = await local.study(version);
  assert.deepEqual(study.lessons[0].pdfRefs, pdfRefs);
  assert.deepEqual(study.pdfSource, samplePdf);
  assert.equal(study.lessons[0].exercise.answer, undefined);
  const versions = await api('courses');
  assert.equal(versions.length, 1);
  assert.equal(versions[0].total, 1);
  assert((await local.answer(version, 'quiz', 1)).attempts[0].correct);
  await app.restart();
  assert.deepEqual((await local.study(version)).pdfSource, samplePdf);
  assert.equal(sent.length, 1);
});

async function prepareGenerationAfterRestart(api) {
  const { revision } = await api('ai');
  await api('ai/general', { revision, provider: '模拟通用 AI', endpoint: 'https://general.example.invalid/v1',
    model: 'tutor', key: 'demo-generation-token', persist: false, canSearch: false }, 200, 'PUT');
}

test('M07：拒绝坏摘录、超范围、非选择引用和正文伪造页码；资料不足、矛盾或超时不发布', async t => {
  const { api, sent, create, current, consent, model } = await fixture(t);
  const bad = [
    { ...samplePdf, name: 'C:\\sensitive.pdf' },
    { ...samplePdf, original: 'bogus-pdf-bytes' },
    { ...samplePdf, pages: [] },
    { ...samplePdf, pages: [samplePdf.pages[0], samplePdf.pages[0]] },
    { ...samplePdf, pages: Array.from({ length: 5 }, (_, page) => ({ ...samplePdf.pages[0], page: page + 1 })) },
    ...[{ page: 0 }, { page: Number.MAX_SAFE_INTEGER + 1 }, { text: ' '.repeat(50) }, { text: 'x'.repeat(pdfLimits.excerpt + 1) },
      { truncated: 'no' }].map(change => ({ ...samplePdf, pages: [{ ...samplePdf.pages[0], ...change }] }))
  ];
  for (const pdf of bad) await api('generations', { ...pdfSubject, pdf }, 400);
  assert.deepEqual(await api('generations'), []);
  const job = await create();
  for (const [id, expected] of [
    ['pdf-invalid', /练习与解析必须引用本次选择/], ['pdf-inline', /结构化引用/],
    ['pdf-insufficient', /资料不足/], ['pdf-conflicting', /资料矛盾/], ['pdf-interrupt', /结果未知/]
  ]) {
    const revision = await model(id);
    const error = await api('ai/general/pdf-chapter', consent(await current(job), { revision }), 502);
    assert.match(error.message, expected);
    const saved = await current(job);
    assert.equal(saved.version, null);
    assert.deepEqual(saved.pdf, samplePdf);
    assert.deepEqual(await api('courses'), []);
  }
  assert.equal(sent.length, 5);
  assert.equal((await api('ai')).used, 5);
  const revision = await model('tutor');
  const { version } = await api('ai/general/pdf-chapter', consent(await current(job), { revision }));
  assert(version);
  assert.equal(sent.length, 6);
});

test('M07：两种离线包只带页码，目标库可读可答，删除任务和课程清理关联摘录', async t => {
  const { app, local, api, sent, create, consent } = await fixture(t);
  const otherApp = await setup(() => { throw new Error('离线目标库不得请求模拟服务'); });
  t.after(() => otherApp.cleanup());
  const other = client(otherApp.origin);
  const job = await create({ ...samplePdf, pages: [...samplePdf.pages, { page: 4, truncated: true, text: 'SAVED-BUT-NOT-CITED' }] });
  const { version } = await api('ai/general/pdf-chapter', consent(job));
  assert.deepEqual((await local.study(version)).pdfSource, samplePdf);
  for (const records of [false, true]) {
    const pack = await local.pack(version, records);
    assert.equal(Object.hasOwn(pack, 'records'), records);
    assert.deepEqual(pack.course.lessons[0].pdfRefs, pdfRefs);
    for (const marker of [samplePdf.name, samplePdf.pages[0].text, 'SELECTED-SOURCE-TWO',
      'SAVED-BUT-NOT-CITED', 'excerpts', 'pdfSource']) {
      assert(!JSON.stringify(pack).includes(marker));
    }
    await other.install(pack, await other.preview(pack));
  }
  assert.equal((await other.study(version)).pdfSource, undefined);
  assert.deepEqual((await other.study(version)).lessons[0].pdfRefs, pdfRefs);
  assert((await other.answer(version, 'quiz', 1)).attempts[0].correct);
  const draft = await create();
  await api(`generations/${draft.id}`, { revision: draft.revision }, 200, 'DELETE');
  const [{ id, published, changes }] = await api('courses');
  await api(`courses/${job.course}`, { scope: 'version', versions: [{ id, published, changes }] }, 200, 'DELETE');
  await app.restart();
  assert.deepEqual(await api('generations'), []);
  assert.deepEqual(await api('courses'), []);
  assert.equal(sent.length, 1);
  assert.equal((await other.api('ai')).used, 0);
});

test('M14：验证选区和 PNG，发布后本机可读原图，两种包均不带图片，删除清理', async t => {
  const { app, api, local, sent, consent } = await fixture(t);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jz1sAAAAASUVORK5CYII=';
  const figure = { page: 161, rectangle: [50, 200, 850, 350], png, evidence: timingEvidence };
  const pdf = { name: 'synthetic-local-figure.pdf', figure,
    pages: [{ page: 161, text: 'SYNTHETIC CLOCK\\nSample on the rising edge.', truncated: false }] };
  const create = (figure, status) => api('generations', { ...pdfSubject, topic: timingTopic, pdf: { ...pdf, figure } }, status);
  for (const change of [{ page: 1 }, { rectangle: [500, 0, 600, 300] }, { evidence: '' }, { png: 'not-png' },
    { png: `${png}AAAA` }]) await create({ ...figure, ...change }, 400);
  const job = await create(figure, 200);
  assert.deepEqual(job.pdf, pdf);
  await api('ai/general/pdf-chapter', consent(job, { confirm: false }), 400);
  assert.equal(sent.length, 0);
  const { version } = await api('ai/general/pdf-chapter', consent(job));
  assert.deepEqual(JSON.parse(sent[0].messages[1].content).figure, { id: 'p161', evidence: timingEvidence });
  const { pdfSource } = await local.study(version);
  assert.deepEqual(pdfSource.figure, { page: 161, width: 1, height: 1 });
  const image = await fetch(`${app.origin}/api/versions/${version}/pdf-figure`);
  assert.equal(image.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), Buffer.from(png, 'base64'));
  for (const records of [false, true]) {
    const pack = await local.pack(version, records);
    assert.deepEqual(pack.course.lessons[0].pdfRefs.exercise, [161]);
    for (const marker of [png, timingEvidence, pdf.name, 'rectangle']) assert(!JSON.stringify(pack).includes(marker));
  }
  const [{ published, changes }] = await api('courses');
  await api(`courses/${job.course}`, { scope: 'version', versions: [{ id: version, published, changes }] }, 200, 'DELETE');
  await api(`versions/${version}/pdf-figure`, undefined, 404);
});
