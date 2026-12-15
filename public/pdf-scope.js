export const pdfLimits = { bytes: 16 * 1024 * 1024, pages: 150, selected: 4, excerpt: 2000 };
export const pdfSections = {
  goal: '学习目标', text: '正文', example: '示例', summary: '小结', exercise: '练习与解析'
};

export const hasPdfText = value => /[\p{L}\p{N}]/u.test(value);
export const pdfPage = page => Number.isInteger(page) && page >= 1 && page <= pdfLimits.pages;
