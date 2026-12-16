export const codeLimit = 20000;
export const codeLanguages = Object.freeze({
  c: { label: 'C', filename: 'main.c' },
  cpp: { label: 'C++', filename: 'main.cpp' },
  python: { label: 'Python', filename: 'main.py' }
});

// Unlike course prose, unfinished code can be entirely whitespace.
export function codeDraftError(value) {
  if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\0')) {
    return '代码草稿需要有效纯文本，不能包含空字符';
  }
  if (value.length > codeLimit * 2 || [...value].length > codeLimit) {
    return `代码草稿最多 ${codeLimit} 个字符`;
  }
}
