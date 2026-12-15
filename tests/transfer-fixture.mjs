import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareGeneration } from './helpers.mjs';

export const [exam, reading] = JSON.parse(readFileSync(new URL('./fixtures/assessment.json', import.meta.url)));
export const practice = {
  course: 'merge-practice', version: 'merge-practice-1', title: '六节续学样课', category: '合成练习',
  lessons: Array.from({ length: 6 }, (_, i) => ({
    id: `l${i + 1}`, title: `样例第 ${i + 1} 节`, text: '从三个合成选项中选择一项。'.repeat(8),
    exercise: { id: `q${i + 1}`, prompt: '请选择示例中的正确选项。', options: ['甲', '乙', '丙'], answer: 1 }
  }))
};

export function client(origin) {
  async function api(path, body, status = 200, method = body !== undefined ? 'POST' : 'GET') {
    const response = await fetch(`${origin}/api/${path}`, {
      method, headers: { Origin: origin, 'Content-Type': 'application/json', Connection: 'close' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const data = await response.json();
    assert.equal(response.status, status, `${path}: ${data.message}`);
    return data;
  }
  const study = version => api(`versions/${version}/study`);
  return {
    api, study,
    async save(version, resource, value) {
      const { progress, drafts, published } = await study(version);
      const { revision } = resource === 'progress' ? progress : drafts[resource.split('/')[1]];
      return api(`versions/${version}/${resource}`, { revision, value, published }, 200, 'PUT');
    },
    async answer(version, question, choice) {
      const { published } = await study(version);
      const { revision } = await this.save(version, `drafts/${question}`, choice);
      return api(`versions/${version}/attempts/${question}`, { revision, choice, published });
    },
    async pack(version, records = false) {
      const { published } = await study(version);
      return api(`versions/${version}/pack`, { published, records });
    },
    preview: (pack, status) => api('course-packs/preview', pack, status),
    install: (pack, plan, choices = {}, status = 200) =>
      api('course-packs/import', { pack, token: plan.token, choices }, status)
  };
}

export async function generate(origin) {
  const { api } = client(origin);
  await prepareGeneration(origin);
  const job = await api('generations', { topic: '合成分数课', depth: '入门' });
  const confirm = step => ({ id: crypto.randomUUID(), confirm: true, revision: 2, job: job.id, jobRevision: step });
  await api('ai/general/outline', confirm(job.revision));
  const [ready] = await api('generations');
  return (await api('ai/general/chapter', confirm(ready.revision))).version;
}

export async function seedAssessment(source) {
  await source.api('courses/import', [exam, reading], 201);
  await source.answer(exam.version, 'count', 0);
  await source.answer(exam.version, 'count', 1);
  await source.answer(exam.version, 'branch', 0);
  await source.save(exam.version, 'progress', {
    lesson: 'loops', point: 'exercise', offset: 133, viewport: [1366, 880],
    read: exam.lessons.map(l => l.id), completed: true
  });
  await source.save(exam.version, 'drafts/repeat', 1);
}

export async function seedPractice(source) {
  await source.api('courses', practice, 201);
  await source.answer(practice.version, 'q1', 1);
  await source.save(practice.version, 'drafts/q2', 0);
  await source.save(practice.version, 'drafts/q3', 0);
  await source.save(practice.version, 'progress', {
    lesson: 'l3', point: 'text', offset: 0, read: ['l1', 'l2', 'l3']
  });
}
