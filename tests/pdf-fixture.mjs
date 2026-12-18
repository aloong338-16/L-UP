export const selectedMarker = 'SELECTED-SOURCE-TWO';
export const omittedMarker = 'UNSELECTED-PAGE-ONE';
export const sourcePhrase = '把纸带平均分成四份，取两份就是整条纸带的四分之二。';
export const pdfSubject = { topic: '合成资料 · 分数与等份', depth: '入门' };
export const samplePdf = { name: 'synthetic-local-name.pdf',
  pages: [{ page: 2, text: `${sourcePhrase}\n${selectedMarker}`, truncated: false }] };
export const pdfRefs = Object.fromEntries(['goal', 'text', 'example', 'summary', 'exercise'].map(key => [key, [2]]));

export const timingTopic = '合成时序图 · 读出采样位置';
export const timingEvidence = '图例规定时钟从低到高时读取。虚线 A 在低电平中段；虚线 B 经过上升沿；虚线 C 经过下降沿。';
const timingChapter = {
  goal: '根据图例与时钟波形对照采样位置。',
  text: '本图的采样规则是时钟由低变高时读取。先找到 CLK 波形，从左往右跟踪低、高电平，再判断各条虚线穿过的是一段稳定电平，还是一次跳变。',
  example: '沿虚线从上往下找交点：如果相交处是一整段水平线，就没有发生电平跳变。',
  summary: '先识别波形跳变，再按图例把事件对应到标线。',
  exercise: { prompt: '对照原图，哪条标线是采样位置？', options: ['标线 A', '标线 B', '标线 C'],
    answer: 1, answerText: '标线 B', explanation: '沿标线 B 下看，它经过 CLK 从低变高的位置，和图例一致。' }
};

export function timingReply(input) {
  const { figure, excerpts } = input;
  if (input.topic !== timingTopic || figure.evidence !== timingEvidence ||
      !excerpts.some(item => item.id === figure.id && item.text.includes('SYNTHETIC CLOCK'))) return { issue: 'insufficient' };
  return { ...timingChapter, references: Object.fromEntries(Object.keys(pdfRefs).map(key => [key, [figure.id]])) };
}

export function pdfReply(sampleChapter, excerpts, model) {
  if (model === 'pdf-insufficient') return { issue: 'insufficient' };
  if (model === 'pdf-conflicting') return { issue: 'conflicting' };
  if (model === 'pdf-interrupt') throw new DOMException('Synthetic timeout', 'TimeoutError');
  const references = Object.fromEntries(Object.keys(pdfRefs).map(key => [key, [excerpts[0].id]]));
  const result = { ...sampleChapter, references };
  if (model === 'pdf-invalid') references.exercise = ['p1'];
  if (model === 'pdf-inline') result.summary = '未经授权，第 149 页。';
  return result;
}
