// Read from the source twice. Downscaling the first binary mask could carry
// a shadow or a merged chord straight through both checks.
import { straighten } from '../music/straighten.js';
import { inspectPixels } from '../music/printed-pixels.js';
import { matchImages } from '../music/image-check.js';

export const SIZES = [2300, 2448];

/** @param {HTMLCanvasElement} canvas @param {number} page @param {boolean} [clean] */
export function readImage(canvas, page, clean = false) {
  const ctx = canvas.getContext('2d');
  const raw = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const { image, box } = straighten(raw);
  const bars = inspectPixels(image, page, true).map(bar => ({ ...bar, ...box(bar) }));
  // Only a temporary photo canvas may be changed. Put the corrected image
  // into it for recognition if staff lines were actually found.
  const cleaned = clean && image !== raw && !!bars.length;
  if (cleaned) {
    raw.data.set(image.data);
    ctx.putImageData(raw, 0, 0);
  }
  return { bars, cleaned };
}

/** @param {(size:number)=>HTMLCanvasElement} draw @param {number} scanSize @param {AbortSignal} signal */
export async function readPhoto(draw, scanSize, signal) {
  const readings = [];
  let needsCleanup = false;
  /** @type {Blob|undefined} */
  let cleaned;
  for (const size of SIZES) {
    signal.throwIfAborted();
    const canvas = draw(size);
    try {
      const pass = readImage(canvas, 1, true);
      readings.push(pass.bars);
      if (pass.cleaned) {
        needsCleanup = true;
        if (size === scanSize) cleaned = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      }
    } finally {
      canvas.width = canvas.height = 0;
    }
    // Give the browser an opportunity to paint and handle Cancel scan.
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  signal.throwIfAborted();
  // Preserve fine beams and stems in higher-resolution originals. The
  // recognition input can be larger than either independent reading.
  if (needsCleanup && !cleaned) {
    const canvas = draw(scanSize);
    try {
      const ctx = canvas.getContext('2d');
      const raw = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const { image } = straighten(raw);
      if (image !== raw) {
        raw.data.set(image.data);
        ctx.putImageData(raw, 0, 0);
        cleaned = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      }
    } finally {
      canvas.width = canvas.height = 0;
    }
  }
  return { bars: matchImages(readings[0], readings[1]), cleaned };
}
