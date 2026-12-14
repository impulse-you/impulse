// Reading a PDF on the phone, in the browser Impulse works in: pdf.js, Mozilla's PDF reader, is loaded into a page of
// the same site that serves it, pinned to one version and checked against its hashes, and the file's bytes are handed
// to it from the phone. The file never leaves the phone; only pdf.js itself is fetched. pdf.js 3 runs in the page
// itself when its worker script is loaded first, so no separate worker is needed (web views differ in what they allow).

/** pdf.js, pinned: its address and the hash the browser checks it against before running it. */
export const PDFJS = {
  home: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/LICENSE',
  worker: { src: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js', integrity: 'sha384-SnzOobpRMLXZ52iJvZm/C0fYw0OQemTXzTjIsdsfMcrCtCEe9qgzxTd3RSklO5x2' },
  lib: { src: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js', integrity: 'sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e' },
} as const

/** The most pages read, and the largest file taken: past these a document is read in part, or not at all. */
export const PDF_LIMITS = { pages: 300, bytes: 40 * 1024 * 1024 }
/** How much of the file is handed to the page at once, as base64. */
export const CHUNK = 256 * 1024

/** Loads pdf.js into the page, once: the worker script first, so pdf.js finds it and runs in the page. */
export const LOAD_PDFJS = `(async () => {
  if (window.pdfjsLib && window.pdfjsWorker) return true;
  const add = (src, integrity) => new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = src; s.integrity = integrity; s.crossOrigin = 'anonymous';
    s.onload = () => ok(true); s.onerror = () => no(new Error('pdf.js could not be loaded'));
    document.head.appendChild(s);
  });
  await add(${JSON.stringify(PDFJS.worker.src)}, ${JSON.stringify(PDFJS.worker.integrity)});
  await add(${JSON.stringify(PDFJS.lib.src)}, ${JSON.stringify(PDFJS.lib.integrity)});
  return !!window.pdfjsLib;
})()`

/** Adds one part of the file, as base64, to what the page holds. */
export const addChunk = (b64: string, first: boolean) => `(window.__impulsePdf = ${first ? "''" : "(window.__impulsePdf || '')"} + ${JSON.stringify(b64)}, window.__impulsePdf.length)`

/** Reads the text of each page from what the page holds. A locked file answers { locked: true }. */
export const READ_PDF = `(async () => {
  const b = atob(window.__impulsePdf || ''); window.__impulsePdf = '';
  const bytes = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) bytes[i] = b.charCodeAt(i);
  let doc;
  try { doc = await window.pdfjsLib.getDocument({ data: bytes, isEvalSupported: false, disableFontFace: true }).promise; }
  catch (e) { if (e && e.name === 'PasswordException') return { locked: true, pages: [], total: 0 }; throw e; }
  const pages = [];
  const n = Math.min(doc.numPages, ${PDF_LIMITS.pages});
  for (let i = 1; i <= n; i++) {
    const page = await doc.getPage(i);
    const c = await page.getTextContent();
    pages.push(c.items.map((x) => (x.str || '') + (x.hasEOL ? '\\n' : ' ')).join('').replace(/[ \\t]+/g, ' ').replace(/ *\\n */g, '\\n').trim());
  }
  return { locked: false, pages, total: doc.numPages };
})()`

export interface PdfText { locked: boolean; pages: string[]; total: number }

/** The pieces a page script needs, in the order they run: what `readPdf` does with the driver. */
export function pdfSteps(b64: string): string[] {
  const out = [LOAD_PDFJS]
  for (let i = 0; i < b64.length || i === 0; i += CHUNK) out.push(addChunk(b64.slice(i, i + CHUNK), i === 0))
  out.push(READ_PDF)
  return out
}
