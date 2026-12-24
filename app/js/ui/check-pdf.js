// A second pass over the user's original. PDF.js and all canvas work stay
// here so the score comparison can be tested without a browser.
import { html } from './dom.js';
import { readSymbols } from '../music/printed-symbols.js';
import { splitSystems } from '../music/printed-bars.js';
import { matchImages } from '../music/image-check.js';
import { readImage, SIZES } from './check-image.js';
import { checkPrint, unchecked } from '../music/check-print.js';

async function readPage(page, ops, number, signal) {
  const size = page.getViewport({ scale: 1 });
  try {
    const commands = await page.getOperatorList({ annotationMode: 0 });
    signal.throwIfAborted();
    const bars = splitSystems(readSymbols(commands, ops, size), size, number);
    if (bars.length) return bars;
  } catch {
    signal.throwIfAborted();
    // A page with no usable music font may still have visible staff lines.
  }

  const readings = [];
  for (const edge of SIZES) {
    signal.throwIfAborted();
    readings.push(await readRaster(page, number, signal, edge / Math.max(size.width, size.height)));
  }
  return matchImages(readings[0], readings[1]);
}

async function readRaster(page, number, signal, scale) {
  const viewport = page.getViewport({ scale });
  const width = Math.ceil(viewport.width), height = Math.ceil(viewport.height);
  const canvas = html('canvas', { width, height });
  const job = page.render({ canvas, viewport, annotationMode: 0 });
  const cancel = () => job.cancel();
  signal.addEventListener('abort', cancel);
  try {
    await job.promise;
    signal.throwIfAborted();
    return readImage(canvas, number).bars;
  } finally {
    signal.removeEventListener('abort', cancel);
    canvas.width = canvas.height = 0;
  }
}

/**
 * @param {number} count
 * @param {any} pdf
 * @param {Record<string,number>} ops
 * @param {number|undefined} scanPage
 * @param {AbortSignal} signal
 * @param {(page:number, count:number) => void} [progress]
 */
export async function readPdfBars(count, pdf, ops, scanPage, signal, progress) {
  const printed = [];
  const first = scanPage ?? 1, last = scanPage ?? pdf.numPages;
  let marks = 0;
  try {
    for (let n = first; n <= last; n++) {
      signal.throwIfAborted();
      progress?.(n, pdf.numPages);
      const page = await pdf.getPage(n);
      try {
        signal.throwIfAborted();
        const bars = await readPage(page, ops, n, signal);
        if (!bars.length) return { reason: `Could not identify the measures on page ${n}. Check the scan by ear.` };
        // Bound the retained drawing data, even for a small, highly compressed PDF.
        for (const bar of bars) {
          marks += 'glyphs' in bar ? bar.glyphs.length + bar.curves.length : (bar.upper?.length ?? 0) + (bar.lower?.length ?? 0);
        }
        if (marks > 200_000) return { reason: 'For a dense PDF, scan one page at a time to compare the notes.' };
        printed.push(...bars);
        if (printed.length > count) return { reason: undefined };
      } finally {
        page.cleanup();
      }
    }
    signal.throwIfAborted();
    return printed.length === count ? { printed } : { reason: undefined };
  } catch {
    signal.throwIfAborted();
    return { reason: 'Could not compare this PDF. The original scan is still playable.' };
  }
}

/** @param {import('../music/song.js').Song} song */
export async function checkPdf(song, pdf, ops, scanPage, signal, progress) {
  const result = await readPdfBars(song.measures.length, pdf, ops, scanPage, signal, progress);
  if (!result.printed) return unchecked(song, result.reason);
  try {
    return checkPrint(song, result.printed);
  } catch {
    signal.throwIfAborted();
    return unchecked(song, 'Could not compare this PDF. The original scan is still playable.');
  }
}
