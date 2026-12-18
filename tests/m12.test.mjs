import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { setup } from './helpers.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/m11.json', import.meta.url)));

async function client(t) {
  const app = await setup();
  t.after(app.cleanup);
  const api = async (path, body, method = body === undefined ? 'GET' : 'POST', expected = null) => {
    const response = await fetch(`${app.origin}/api/${path}`, {
      method, headers: { Origin: app.origin, 'Content-Type': 'application/json', Connection: 'close' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const data = await response.json();
    if (expected !== null) assert.equal(response.status, expected, `${path}: ${data.message}`);
    return { response, data };
  };
  return { ...app, api };
}

function rewind(app, version, question) {
  const db = new DatabaseSync(`${app.testDir}/empty/library.sqlite`);
  db.prepare('UPDATE review_card SET due=? WHERE version=? AND question=?')
    .run(Date.now() - 1, version, question);
  db.close();
}

test('M12：到期复习先隐藏答案，记录首次掌握和延迟回忆并调整间隔', async t => {
  const { api, restart, testDir } = await client(t);
  await api('courses/import', fixture, 'POST', 201);

  let due = await api('review/due');
  assert.equal(due.data.length, 3);
  assert.equal(Object.hasOwn(due.data[0], 'answer'), false);
  assert.equal(Object.hasOwn(due.data[0], 'explanation'), false);

  const published = (await api(`versions/${fixture.version}/study`)).data.published;
  const wrong = await api(`review/${fixture.version}/anchor-q`, {
    published, choice: 0
  }, 'POST', 200);
  assert.equal(wrong.data.correct, false);
  assert.equal(wrong.data.phase, 'initial');
  assert.equal(wrong.data.nextPhase, 'initial');
  assert.equal(wrong.data.answer, 1);
  assert.match(wrong.data.explanation, /提交历史/);
  assert.equal(wrong.data.interval, 10 * 60 * 1000);
  assert.equal((await api('review/due')).data.some(item => item.question === 'anchor-q'), false);

  rewind({ testDir }, fixture.version, 'anchor-q');
  const firstCorrect = await api(`review/${fixture.version}/anchor-q`, {
    published, choice: 1
  }, 'POST', 200);
  assert.equal(firstCorrect.data.correct, true);
  assert.equal(firstCorrect.data.phase, 'initial');
  assert.equal(firstCorrect.data.nextPhase, 'delayed');
  assert.equal(firstCorrect.data.firstMastered > 0, true);
  assert.equal(firstCorrect.data.interval, 24 * 60 * 60 * 1000);

  rewind({ testDir }, fixture.version, 'anchor-q');
  const delayed = await api(`review/${fixture.version}/anchor-q`, {
    published, choice: 1
  }, 'POST', 200);
  assert.equal(delayed.data.phase, 'delayed');
  assert.equal(delayed.data.nextPhase, 'delayed');
  assert.equal(delayed.data.interval, 2 * 24 * 60 * 60 * 1000);

  await restart();
  const history = await api('review/history');
  assert.equal(history.data.length, 3);
  assert.deepEqual(history.data.map(item => item.phase), ['delayed', 'initial', 'initial']);
});

test('M12：正式通过后下一阶段进入复习，课程删除清理复习记录', async t => {
  const { api } = await client(t);
  const assessed = JSON.parse(readFileSync(new URL('./fixtures/assessment.json', import.meta.url)))[0];
  await api('courses/import', assessed, 'POST', 201);
  const version = `versions/${assessed.version}`;
  const review = `review/${assessed.version}`;
  const { published } = (await api(`${version}/study`)).data;
  const dueQuestions = async () => (await api('review/due', undefined, 'GET', 200)).data.map(item => item.question);
  assert.deepEqual((await dueQuestions()).sort(), ['branch', 'count']);
  await api(`${review}/repeat`, { published, choice: 2 }, 'POST', 403);
  await api(`${review}/count`, { published, choice: 1 }, 'POST', 200);

  const submit = async (question, choice) => {
    const { data: { revision } } = await api(`${version}/drafts/${question}`,
      { published, revision: 0, value: choice }, 'PUT', 200);
    return (await api(`${version}/attempts/${question}`, { published, revision, choice }, 'POST', 200)).data;
  };
  const partial = await submit('branch', 0);
  assert.equal(partial.stages[1].locked, true);
  assert.deepEqual(await dueQuestions(), ['branch']);
  const passed = await submit('count', 1);
  assert.equal(passed.stages[1].locked, false);
  assert.deepEqual((await dueQuestions()).sort(), ['branch', 'repeat']);
  await api(`${review}/repeat`, { published, choice: 2 }, 'POST', 200);
  assert.equal((await api(`${version}/study`)).data.stages[1].passed, null);

  const row = (await api('courses')).data.find(item => item.id === assessed.version);
  await api(`courses/${assessed.course}`, {
    scope: 'version', versions: [{ id: assessed.version, published: row.published, changes: row.changes }]
  }, 'DELETE', 200);
  assert.deepEqual((await api('review/due')).data, []);
  assert.deepEqual((await api('review/history')).data, []);
});
