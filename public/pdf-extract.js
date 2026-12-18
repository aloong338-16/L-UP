import { AnnotationMode, getDocument, PDFDataRangeTransport, PDFWorker } from '/pdfjs/pdf.mjs';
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

export async function openPdf(file, signal) {
  const data = new Uint8Array(await file.slice(0, 64 * 1024).arrayBuffer());
  if (!new TextDecoder().decode(data.subarray(0, 1024)).includes('%PDF-')) throw new PdfError('文件不是有效的 PDF');
  signal.throwIfAborted();
  const port = new Worker('/pdfjs/pdf.worker.mjs', { type: 'module' });
  let task;
  let closed = false;
  let failRead;
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', close);
    task?.destroy().catch(() => {});
    port.terminate();
  }
  const range = new PDFDataRangeTransport(file.size, data, true);
  range.requestDataRange = (start, end) => file.slice(start, end).arrayBuffer().then(buffer => {
    if (!closed) range.onDataRange(start, new Uint8Array(buffer));
  }).catch(() => failRead?.(new PdfError('读取本机文件失败，请重新选择 PDF')));
  signal.addEventListener('abort', close, { once: true });
  async function run(work) {
    if (closed) throw new PdfError('本机读取已结束，请重新选择 PDF');
    let timer;
    let abort;
    try {
      return await Promise.race([
        new Promise((_, reject) => {
          failRead = reject;
          timer = setTimeout(() => reject(new PdfError('本次本机读取超时，请重新选择 PDF 或缩小处理范围')), 30000);
          abort = () => reject(signal.reason);
          signal.addEventListener('abort', abort, { once: true });
        }),
        work()
      ]);
    } catch (error) {
      close();
      if (error instanceof PdfError || signal.aborted) throw error;
      throw new PdfError(error.name === 'PasswordException' ? '不支持需要密码的 PDF，请换用可读取的文件' :
        '无法读取这个 PDF，请检查文件是否完整');
    } finally {
      clearTimeout(timer);
      failRead = null;
      signal.removeEventListener('abort', abort);
    }
  }
  return run(async () => {
    task = getDocument({
      ...(data.byteLength === file.size ? { data } : { range, disableAutoFetch: true, disableStream: true }),
      worker: PDFWorker.create({ port }), cMapUrl: `${location.origin}/pdfjs/cmaps/`,
      standardFontDataUrl: `${location.origin}/pdfjs/standard_fonts/`,
      useWorkerFetch: true, useWasm: false, stopAtErrors: true, verbosity: 0, maxImageSize: 16 * 1024 * 1024
    });
    const pdf = await task.promise;
    return {
      count: pdf.numPages,
      name: file.name.replace(/[\\/\p{Cc}\p{Cf}\u2028\u2029]/gu, '_'),
      excerpts(first, last) {
        return run(async () => {
          const pages = [];
          for (let page = first; page <= last; page++) {
            if (closed) break;
            try {
              const source = await pdf.getPage(page);
              pages.push({ page, ...await excerptOf(source) });
              source.cleanup();
            } catch {
              pages.push({ page, text: '', failed: true });
            }
          }
          return pages;
        });
      },
      render(number, canvas) {
        return run(async () => {
          const page = await pdf.getPage(number);
          const base = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: Math.min(pdfLimits.figureSide / Math.max(base.width, base.height), 3) });
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          await page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE }).promise;
          page.cleanup();
        });
      }
    };
  });
}
