import assert from 'node:assert/strict';
import test from 'node:test';
import { setup, simulate } from './helpers.mjs';
import { m10Runner } from './m10-runner.mjs';
import { client as requestClient } from './transfer-fixture.mjs';

const fixture = {
  course: 'm10-synthetic',
  version: 'm10-synthetic-1',
  title: 'M10 合成批改课',
  lessons: [
    {
      id: 'choice',
      title: '客观题',
      text: '选择一个答案后提交。',
      exercise: {
        id: 'choice-q',
        prompt: '2 + 2 等于几？',
        options: ['3', '4', '5'],
        answer: 1,
        explanation: '把两个和两个相加得到四。'
      }
    },
    {
      id: 'code',
      title: '编程题',
      text: '检查本地判题与 AI 意见是否分开。',
      exercise: {
        id: 'code-q',
        type: 'code',
        language: 'c',
        prompt: '输出 4。',
        cases: {
          samples: [{ input: '', output: '4\n' }],
          hidden: [{ input: 'PRIVATE-CASE', output: '4\n' }]
        }
      }
    },
    {
      id: 'open',
      title: '开放题',
      text: '先写回答，再对照评分要点自评。',
      exercise: {
        id: 'open-q',
        type: 'open',
        prompt: '请说明为什么要先保存草稿。',
        rubric: '提到可恢复、可重试，并区分草稿与提交。'
      }
    }
  ]
};

const general = {
  revision: 0, provider: '合成教学', model: 'tutor',
  endpoint: 'https://general.example.invalid/v1',
  key: 'm10-synthetic-token', canSearch: false, persist: false
};

async function client(t) {
  const sent = [];
  const app = await setup((endpoint, options) => {
    sent.push({ endpoint, options, body: options.body && JSON.parse(options.body) });
    return simulate(endpoint, options);
  });
  t.after(app.cleanup);
  const origin = app.origin;
  const json = async (path, body, method = body ? 'POST' : 'GET') => {
    const response = await fetch(`${origin}/api/${path}`, {
      method, headers: { Origin: origin, 'Content-Type': 'application/json', Connection: 'close' },
      ...(body && { body: JSON.stringify(body) })
    });
    const data = await response.json();
    return { response, data };
  };
  return { ...app, sent, json };
}

async function prepare({ json }) {
  assert.equal((await json('courses', fixture)).response.status, 201);
  assert.equal((await json('ai/general', general, 'PUT')).response.status, 200);
  assert.equal((await json('ai/policy', { revision: 1, enabled: true, daily: 10 }, 'PUT')).response.status, 200);
  return (await json(`versions/${fixture.version}/study`)).data;
}

test('M10: 客观题重复提交复用相同意见，缓存不新增模型调用且不改本地判定', async t => {
  const app = await client(t);
  const initial = await prepare(app);
  const save = async (value, revision) =>
    (await app.json(`versions/${fixture.version}/drafts/choice-q`, {
      published: initial.published, revision, value
    }, 'PUT')).data;
  await save(0, 0);
  const first = await app.json(`versions/${fixture.version}/attempts/choice-q`, {
    published: initial.published, revision: 1, choice: 0
  });
  assert.equal(first.response.status, 200);
  const ai = await app.json('ai');
  const firstReview = await app.json('ai/general/feedback', {
    revision: ai.data.revision, confirm: true, id: crypto.randomUUID(),
    version: fixture.version, question: 'choice-q', published: initial.published,
    submission: { attempt: 1, choice: 0 }, local: { kind: 'objective', correct: false }
  });
  assert.equal(firstReview.response.status, 200);
  assert.equal(firstReview.data.cached, undefined);
  assert.equal(app.sent.length, 1);

  const cached = await app.json('ai/general/feedback', {
    revision: ai.data.revision, confirm: true, id: crypto.randomUUID(),
    version: fixture.version, question: 'choice-q', published: initial.published,
    submission: { attempt: 1, choice: 0 }, local: { kind: 'objective', correct: true }
  });
  assert.equal(cached.response.status, 200);
  assert.equal(cached.data.cached, true);
  assert.equal(app.sent.length, 1);

  await save(0, 2);
  const repeated = await app.json(`versions/${fixture.version}/attempts/choice-q`, {
    published: initial.published, revision: 3, choice: 0
  });
  assert.equal(repeated.response.status, 200);
  const secondReview = await app.json('ai/general/feedback', {
    revision: ai.data.revision, confirm: true, id: crypto.randomUUID(),
    version: fixture.version, question: 'choice-q', published: initial.published,
    submission: { attempt: 3, choice: 0 }, local: { kind: 'objective', correct: false }
  });
  assert.equal(secondReview.response.status, 200);
  assert.equal(secondReview.data.cached, true);
  assert.equal(app.sent.length, 1);

  const study = await app.json(`versions/${fixture.version}/study`);
  assert.equal(study.data.attempts.length, 2);
  assert.equal(study.data.attempts.every(item => item.correct === false), true);
  assert.equal(study.data.aiFeedback.length, 1);
});

test('M10: 编程题只发送当前代码与本地摘要，隐藏用例不外发，开放题可自评再点评', async t => {
  const app = await client(t);
  const initial = await prepare(app);
  const save = (question, value, revision) => app.json(`versions/${fixture.version}/drafts/${question}`, {
    published: initial.published, revision, value
  }, 'PUT');
  const codeDraft = await save('code-q', 'int main(void) { return 0; }', 0);
  const codeReview = await app.json('ai/general/feedback', {
    revision: 2, confirm: true, id: crypto.randomUUID(),
    version: fixture.version, question: 'code-q', published: initial.published,
    submission: { revision: codeDraft.data.revision },
    local: { kind: 'judge', passed: false }
  });
  assert.equal(codeReview.response.status, 200);
  assert.equal(app.sent.length, 1);
  const sentBody = app.sent[0].body;
  assert.match(sentBody.messages.at(-1).content, /int main/);
  assert.doesNotMatch(sentBody.messages.at(-1).content, /PRIVATE-CASE/);
  assert.equal(codeReview.data.local.passed, false);

  const openDraft = await save('open-q', '因为断电时可以继续。', 0);
  const self = await app.json(`versions/${fixture.version}/self/open-q`, {
    published: initial.published, revision: 0, value: true
  }, 'PUT');
  assert.equal(self.response.status, 200);
  const openReview = await app.json('ai/general/feedback', {
    revision: 2, confirm: true, id: crypto.randomUUID(),
    version: fixture.version, question: 'open-q', published: initial.published,
    submission: { revision: openDraft.data.revision },
    local: { kind: 'self', assessed: true }
  });
  assert.equal(openReview.response.status, 200);
  assert.equal(app.sent.length, 2);
  assert.match(app.sent[1].body.messages.at(-1).content, /rubric/);
  const study = await app.json(`versions/${fixture.version}/study`);
  assert.equal(study.data.selfAssessments['open-q'].value, true);
  assert.equal(study.data.aiFeedback.length, 2);
  assert.equal(study.data.attempts.length, 0);
});

test('M10: 合成 C 运行器拒绝不是程序的文本，不能误报判题通过', async t => {
  const app = await setup(undefined, undefined, m10Runner);
  t.after(app.cleanup);
  const { api } = requestClient(app.origin);
  await api('courses/import', fixture, 201);
  const initial = await api(`versions/${fixture.version}/study`);
  const saved = await api(`versions/${fixture.version}/drafts/code-q`, {
    published: initial.published, revision: 0, value: '1-2'
  }, 200, 'PUT');
  const result = await api(`versions/${fixture.version}/code/code-q/judge`, {
    published: initial.published, revision: saved.revision
  });
  assert.equal(result.kind, 'compile-error');
  assert.match(result.diagnostics, /main/);
});
