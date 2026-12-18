import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setup, simulate } from './helpers.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/m11.json', import.meta.url)));

async function client(t) {
  const calls = [];
  const app = await setup((endpoint, options) => {
    calls.push(endpoint);
    return simulate(endpoint, options);
  });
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
  return { ...app, api, calls };
}

test('M11：笔记和收藏保存原文定位，重启后仍可管理', async t => {
  const { api, restart, origin } = await client(t);
  await api('courses/import', fixture, 'POST', 201);
  const initial = (await api(`versions/${fixture.version}/study`)).data;
  const note = await api(`versions/${fixture.version}/notes`, {
    published: initial.published, lesson: 'anchor', point: 'text',
    quote: '这一段正文', body: '这里记下原文对应的关键约束。'
  }, 'POST', 201);
  assert.equal(note.data.lessonTitle, '定位原文');
  assert.equal(note.data.point, 'text');
  assert.equal(note.data.quote, '这一段正文');
  const updated = await api(`versions/${fixture.version}/notes/${note.data.id}`, {
    published: initial.published, revision: note.data.revision,
    content: {
      version: 1,
      blocks: [
        { type: 'heading', level: 2, children: [{ text: '关键约束', marks: ['bold'] }] },
        { type: 'paragraph', children: [{ text: '已补充自己的例子。', marks: ['highlight'] }] },
        { type: 'list-item', ordered: false, children: [{ text: '先保存，再重启验证。', marks: [] }] }
      ]
    }
  }, 'PUT', 200);
  assert.equal(updated.data.revision, 2);
  assert.deepEqual(updated.data.content.blocks.map(block => block.type), ['heading', 'paragraph', 'list-item']);
  assert.equal(updated.data.body, '关键约束\n已补充自己的例子。\n先保存，再重启验证。');
  await api(`versions/${fixture.version}/notes/${note.data.id}`, {
    published: initial.published, revision: 1, body: '不能覆盖新版本。'
  }, 'PUT', 409);
  await api(`versions/${fixture.version}/bookmarks`, {
    published: initial.published, lesson: 'anchor', point: 'example'
  }, 'POST', 201);
  let study = (await api(`versions/${fixture.version}/study`)).data;
  assert.equal(study.notes.length, 1);
  assert.equal(study.notes[0].body, '关键约束\n已补充自己的例子。\n先保存，再重启验证。');
  assert.equal(study.bookmarks[0].point, 'example');
  await restart();
  study = (await api(`versions/${fixture.version}/study`)).data;
  assert.equal(study.notes[0].quote, '这一段正文');
  assert.equal(study.notes[0].content.blocks[0].level, 2);
  await api(`versions/${fixture.version}/notes`, {
    published: study.published, lesson: 'anchor', point: 'text',
    content: { version: 1, blocks: [{ type: 'paragraph', children: [{ text: '<script>不执行</script>', marks: ['underline'] }] }] }
  }, 'POST', 400);
  const unsafe = await api(`versions/${fixture.version}/notes`, {
    published: study.published, lesson: 'anchor', point: 'text',
    content: { version: 1, blocks: [{ type: 'paragraph', children: [{ text: '<script>不执行</script>', marks: [] }] }] }
  }, 'POST', 201);
  const exported = await fetch(`${origin}/api/notes/export`, { headers: { Origin: origin } });
  assert.equal(exported.status, 200);
  const html = await exported.text();
  assert.match(html, /<h2><strong>关键约束<\/strong><\/h2>/);
  assert.match(html, /<mark>已补充自己的例子。<\/mark>/);
  assert.match(html, /<ul><li>先保存，再重启验证。<\/li><\/ul>/);
  assert.match(html, /&lt;script&gt;不执行&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>不执行<\/script>/);
  await api(`versions/${fixture.version}/notes/${unsafe.data.id}`, {
    published: study.published, revision: unsafe.data.revision
  }, 'DELETE', 200);
  await api(`versions/${fixture.version}/bookmarks`, {
    published: study.published, lesson: 'anchor', point: 'example'
  }, 'DELETE', 200);
  await api(`versions/${fixture.version}/notes/${note.data.id}`, {
    published: study.published, revision: study.notes[0].revision
  }, 'DELETE', 200);
  assert.deepEqual((await api(`versions/${fixture.version}/study`)).data.notes, []);
  assert.deepEqual((await api(`versions/${fixture.version}/study`)).data.bookmarks, []);
});

test('M11：只有正式错误提交进入错题本，改对后可从错题本移除，草稿不算错题', async t => {
  const { api, calls } = await client(t);
  await api('courses/import', fixture, 'POST', 201);
  const initial = (await api(`versions/${fixture.version}/study`)).data;
  await api(`versions/${fixture.version}/drafts/draft-q`, {
    published: initial.published, revision: 0, value: 0
  }, 'PUT', 200);
  let organize = (await api('organize')).data;
  assert.equal(organize.mistakes.length, 0);
  assert.equal(organize.submissions.length, 0);

  const save = async (question, value) => {
    const study = (await api(`versions/${fixture.version}/study`)).data;
    const saved = await api(`versions/${fixture.version}/drafts/${question}`, {
      published: study.published, revision: study.drafts[question].revision, value
    }, 'PUT', 200);
    return api(`versions/${fixture.version}/attempts/${question}`, {
      published: study.published, revision: saved.data.revision, choice: value
    }, 'POST', 200);
  };
  await save('anchor-q', 0);
  organize = (await api('organize')).data;
  assert.deepEqual(organize.mistakes.map(item => item.question), ['anchor-q']);
  assert.equal(organize.submissions.length, 1);
  await save('anchor-q', 1);
  await save('practice-q', 0);
  organize = (await api('organize')).data;
  assert.deepEqual(organize.mistakes.map(item => item.question), ['practice-q']);
  assert.equal(organize.submissions.length, 3);
  assert.equal(organize.submissions.some(item => item.question === 'draft-q'), false);
  assert.equal((await api('review')).data.length, 1);
  assert.deepEqual(calls, []);
});

test('M11：原文锚点校验和课程删除会清理整理记录', async t => {
  const { api } = await client(t);
  await api('courses/import', fixture, 'POST', 201);
  const initial = (await api(`versions/${fixture.version}/study`)).data;
  await api(`versions/${fixture.version}/notes`, {
    published: initial.published, lesson: 'anchor', point: 'text',
    quote: '这不是原文', body: '不应保存。'
  }, 'POST', 400);
  const note = await api(`versions/${fixture.version}/notes`, {
    published: initial.published, lesson: 'anchor', point: 'text', body: '要被删除。'
  }, 'POST', 201);
  await api(`versions/${fixture.version}/bookmarks`, {
    published: initial.published, lesson: 'anchor', point: 'text'
  }, 'POST', 201);
  const row = (await api('courses')).data[0];
  await api(`courses/${fixture.course}`, {
    scope: 'version', versions: [{ id: fixture.version, published: row.published, changes: row.changes }]
  }, 'DELETE', 200);
  assert.deepEqual((await api('organize')).data, { notes: [], bookmarks: [], mistakes: [], submissions: [] });
  assert.equal(note.data.body, '要被删除。');
});
