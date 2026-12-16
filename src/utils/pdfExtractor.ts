import { GlobalWorkerOptions, getDocument, type PDFDocumentProxy } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { runVisionOcr } from './studioApi';

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface LoadedPdf {
  fileName: string;
  pageCount: number;
  doc: PDFDocumentProxy;
}

export async function loadPdfDocument(file: File): Promise<LoadedPdf> {
  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = getDocument({ data: arrayBuffer });
  const doc = await loadingTask.promise;
  return {
    fileName: file.name,
    pageCount: doc.numPages,
    doc,
  };
}

async function renderPdfPageToBase64(doc: PDFDocumentProxy, pageNum: number): Promise<string> {
  const page = await doc.getPage(pageNum);
  const viewport = page.getViewport({ scale: 1.75 });
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable for PDF OCR rendering.');
  }
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);

  await page.render({
    canvasContext: ctx,
    viewport,
    canvas,
  }).promise;

  const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
  canvas.width = 0;
  canvas.height = 0;
  return dataUrl;
}

export async function extractPdfRange(
  doc: PDFDocumentProxy,
  startPage: number,
  endPage: number,
  onProgress?: (current: number, total: number, statusText: string) => void
): Promise<{ text: string; ocrPages: number }> {
  const clampedStart = Math.max(1, Math.min(startPage, doc.numPages));
  const clampedEnd = Math.max(clampedStart, Math.min(endPage, doc.numPages));
  const total = clampedEnd - clampedStart + 1;
  const pageTexts: string[] = [];
  let ocrPages = 0;

  for (let p = clampedStart; p <= clampedEnd; p++) {
    const idx = p - clampedStart + 1;
    onProgress?.(idx, total, `Reading page ${p} of ${clampedEnd}...`);

    const page = await doc.getPage(p);
    const content = await page.getTextContent();

    let assembled = '';
    let lastY: number | null = null;
    for (const item of content.items) {
      if ('str' in item) {
        const y = Array.isArray(item.transform) ? item.transform[5] : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 6) {
          assembled += '\n';
        }
        assembled += item.str;
        if (item.hasEOL) {
          assembled += '\n';
        } else {
          assembled += ' ';
        }
        lastY = y;
      }
    }

    const cleaned = assembled.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    const meaningfulChars = cleaned.replace(/\s+/g, '').length;
    const hasReplacementGlyphs = (cleaned.match(/\uFFFD/g) || []).length > 3;

    if (meaningfulChars < 24 || hasReplacementGlyphs) {
      // Automatic Gemini Vision OCR fallback for scanned or image-based PDF pages
      onProgress?.(idx, total, `Running Vision OCR on scanned page ${p}...`);
      const pageImage = await renderPdfPageToBase64(doc, p);
      const ocrText = await runVisionOcr(pageImage, 'image/jpeg', `PDF Page ${p}`);
      ocrPages++;
      pageTexts.push(ocrText.trim());
    } else {
      pageTexts.push(cleaned);
    }
  }

  return {
    text: pageTexts.filter(Boolean).join('\n\n'),
    ocrPages,
  };
}
