export const webLimits = { selected: 4, excerpt: 2000 };
export const webParagraphs = value => value.trim().split(/(?:\r?\n[^\S\r\n]*){2,}/u).filter(Boolean);
export const sourceId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const excerptId = (id, paragraph) => `${id}:${paragraph}`;

export function webExcerpt(paragraph, clipped = false) {
  const chars = [...paragraph];
  return { text: chars.slice(0, webLimits.excerpt).join(''), truncated: clipped || chars.length > webLimits.excerpt };
}
