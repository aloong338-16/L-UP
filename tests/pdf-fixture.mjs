export const selectedMarker = 'SELECTED-SOURCE-TWO';
export const omittedMarker = 'UNSELECTED-PAGE-ONE';
export const sourcePhrase = '把纸带平均分成四份，取两份就是整条纸带的四分之二。';
export const pdfSubject = { topic: '合成资料 · 分数与等份', depth: '入门' };
export const samplePdf = { name: 'synthetic-local-name.pdf',
  pages: [{ page: 2, text: `${sourcePhrase}\n${selectedMarker}`, truncated: false }] };
export const pdfRefs = Object.fromEntries(['goal', 'text', 'example', 'summary', 'exercise'].map(key => [key, [2]]));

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
