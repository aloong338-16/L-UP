import { prepareGeneration, simulate } from './helpers.mjs';
import { client } from './transfer-fixture.mjs';
import { endpoint } from './web-fixture.mjs';

export const selectedMarker = 'SELECTED-WEB-PARAGRAPH';
export const omittedMarker = 'UNSELECTED-WEB-PARAGRAPH';
export const webSubject = { topic: '四等份与取用', depth: '入门' };

export async function prepareWebCourse(origin, search = true) {
  await prepareGeneration(origin);
  return setWebCoursePolicy(client(origin).api, search);
}

export async function setWebCoursePolicy(api, search, overrides) {
  const { revision } = await api('web');
  return api('web', { revision, external: true, enabled: true, dailySearch: 10, dailyRead: 20,
    endpoint: search ? endpoint : '', token: '', persist: false, clearToken: false, ...overrides }, 200, 'PUT');
}

export async function webCourseModel(api, model, key = '') {
  const { revision } = await api('ai');
  await api('ai/general', { revision, provider: '模拟通用 AI', endpoint: 'https://general.example.invalid/v1',
    model, key, persist: false, canSearch: false }, 200, 'PUT');
  return (await api('ai')).revision;
}

export function simulateWebCourse(endpoint, options) {
  if (!options.body) return simulate(endpoint, options);
  const { messages, model } = JSON.parse(options.body);
  if (!messages[0].content.includes('仅根据给定网页摘录')) return simulate(endpoint, options);
  if (model === 'web-interrupt') throw new DOMException('Synthetic timeout', 'TimeoutError');
  const { excerpts } = JSON.parse(messages[1].content);
  const id = excerpts.find(item => item.text.endsWith(`。${selectedMarker}`))?.id;
  const reply = value => Response.json({ choices: [{ message: { content: JSON.stringify(value) } }], usage: { total_tokens: 94 } });
  if (!id || model === 'web-insufficient') return reply({ issue: 'insufficient' });
  if (model === 'web-conflicting') return reply({ issue: 'conflicting' });
  const material = {
    goal: '辨认四等份中的一份。',
    text: '把纸带平均分成四段，四是总份数。\n\n取其中一段，就是取四分之一。',
    example: '把等分的纸带涂色一段，涂色占整条纸带的四分之一。',
    summary: '先等分，再数取用了几份。',
    exercise: { prompt: '四等份纸带取一份，取了整体的多少？', options: ['四分之二', '四分之一'],
      answer: 1, answerText: '四分之一', explanation: '总共四个等份，只取了一个。' },
    references: { goal: [[id]], text: [[id], [id]], example: [[id]], summary: [[id]], exercise: [id] }
  };
  if (model === 'web-invalid') material.references.exercise = ['unselected'];
  if (model === 'web-missing') material.references.text.pop();
  if (model === 'web-inline') material.text += ' 来源：https://invented.example.invalid/';
  return reply(material);
}
