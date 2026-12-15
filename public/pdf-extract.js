import { getDocument, PDFWorker } from '/pdfjs/pdf.mjs';
import { hasPdfText, pdfLimits } from './pdf-scope.js';

class PdfError extends Error {
  name = 'PdfReadError';
}

async function excerptOf(page) {
  const reader = page.streamTextContent().getReader();
  let raw = '';
  let clipped = false;
  const bufferLimit = pdfLimits.excerpt * 2 + 2;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (const item of value.items) {
      const str = item.str ?? '';
      const space = bufferLimit - raw.length;
      raw += str.slice(0, space) + (item.hasEOL ? '\n' : '');
      if (str.length > space || raw.length >= bufferLimit) {
        clipped = true;
        // Don't wait on an untrusted page to finish parsing the rest of its text.
        reader.cancel().catch(() => {});
        break;
      }
    }
    if (clipped) break;
  }
  const chars = [...raw.toWellFormed().replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\p{Cf}]/gu, '').trim()];
  const text = chars.slice(0, pdfLimits.excerpt).join('').trimEnd();
  return { text: hasPdfText(text) ? text : '', truncated: clipped || chars.length > pdfLimits.excerpt };
}

export async function extractPdf(file, status, signal) {
  if (!file.size || file.size > pdfLimits.bytes) throw new PdfError('请选择不超过 16 MiB 的非空 PDF');
  const data = new Uint8Array(await file.arrayBuffer());
  if (!new TextDecoder().decode(data.subarray(0, 1024)).includes('%PDF-')) throw new PdfError('文件不是有效的 PDF');
  signal.throwIfAborted();
  const port = new Worker('/pdfjs/pdf.worker.mjs', { type: 'module' });
  let worker;
  let task;
  let timeout;
  let abort;
  try {
    worker = PDFWorker.create({ port });
    task = getDocument({
      data, worker, cMapUrl: `${location.origin}/pdfjs/cmaps/`,
      standardFontDataUrl: `${location.origin}/pdfjs/standard_fonts/`,
      useWorkerFetch: true, disableFontFace: true, useWasm: false, stopAtErrors: true, verbosity: 0
    });
    const work = async () => {
      const pdf = await task.promise;
      if (pdf.numPages > pdfLimits.pages) throw new PdfError(`PDF 最多支持 ${pdfLimits.pages} 页`);
      const pages = [];
      for (let number = 1; number <= pdf.numPages; number++) {
        status(`本机提取中：${number} / ${pdf.numPages} 页`);
        let excerpt;
        try {
          excerpt = await excerptOf(await pdf.getPage(number));
        } catch {
          excerpt = { text: '', truncated: false, failed: true };
        }
        pages.push({ page: number, ...excerpt });
      }
      if (pages.every(item => item.failed)) throw new PdfError('无法读取这个 PDF 的文字层，请换用可提取文字的文件');
      return { name: file.name.replace(/[\\/\p{Cc}\p{Cf}\u2028\u2029]/gu, '_'), pages };
    };
    return await Promise.race([
      work(),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new PdfError('本机提取超时，请换用页数较少的 PDF')), 30000);
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      })
    ]);
  } catch (error) {
    if (error instanceof PdfError || signal.aborted) throw error;
    throw new PdfError(error.name === 'PasswordException' ? '不支持需要密码的 PDF，请换用可读取的文件' :
      '无法读取这个 PDF，请检查文件是否完整，或换用可提取文字的文件');
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
    task?.destroy().catch(() => {});
    worker?.destroy();
    port.terminate();
  }
}
