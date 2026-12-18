export const pdfLimits = { batch: 16, selected: 4, excerpt: 2000, figureBytes: 1024 * 1024,
  figureSide: 1800, figureEvidence: 1200 };
export const pdfSections = {
  goal: '学习目标', text: '正文', example: '示例', summary: '小结', exercise: '练习与解析'
};

export const hasPdfText = value => /[\p{L}\p{N}]/u.test(value);
export const pdfPage = page => Number.isSafeInteger(page) && page >= 1;
