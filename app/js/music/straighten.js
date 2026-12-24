// Align a photographed grand staff for the two readers. The original pixels
// stay untouched, and the inverse transform keeps highlights on the original.
/** @typedef {{width:number, height:number, data:Uint8ClampedArray}} Raster
 * @typedef {import('./printed-bars.js').Box} Box
 */

const TILE = 48;

// A bright percentile in a small patch estimates the paper under a shadow.
// Use several samples per row so even a patch containing a stem or barline
// measures paper. Composite transparent pixels on white.
/** @param {Raster} image */
function luminance({ width, height, data }) {
  const gray = new Uint8ClampedArray(width * height);
  const columns = Math.ceil(width / TILE), rows = Math.ceil(height / TILE);
  const paper = new Uint8Array(columns * rows);
  const counts = new Uint16Array(256);
  for (let i = 0; i < gray.length; i++) {
    const p = i * 4;
    const light = (data[p] + 2 * data[p + 1] + data[p + 2]) * 0.25;
    gray[i] = 255 - (255 - light) * data[p + 3] / 255;
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      counts.fill(0);
      const endX = Math.min(width, (c + 1) * TILE), endY = Math.min(height, (r + 1) * TILE);
      let total = 0;
      for (let y = r * TILE; y < endY; y += 3) {
        for (let x = c * TILE; x < endX; x += 3) {
          counts[gray[y * width + x]]++;
          total++;
        }
      }
      let level = 255, remaining = total * 0.15;
      while (remaining > counts[level]) remaining -= counts[level--];
      paper[r * columns + c] = Math.max(64, level);
    }
  }
  return { gray, paper, columns, rows };
}

// Sample the centers of thin strokes in sparse columns. At the right tilt,
// staff lines in different columns all vote for the same horizontal rows.
function findTilt(width, height, { gray, paper, columns }) {
  const stride = Math.ceil(width / 160);
  const samples = Math.ceil(width / stride);
  const xs = [], ys = [];
  let faint = 0, shaded = 0;
  for (let x = 0; x < width; x += stride) {
    let start = -1, darkest = 255;
    for (let y = 0; y < height; y++) {
      const bg = paper[Math.floor(y / TILE) * columns + Math.floor(x / TILE)];
      const ink = gray[y * width + x];
      if (ink < bg * 0.84) {
        if (start < 0) start = y;
        darkest = Math.min(darkest, ink);
      } else if (start >= 0) {
        if (y - start <= Math.max(4, width / 100)) {
          xs.push(x / width - 0.5);
          ys.push((start + y - 1) / 2);
          if (darkest > bg * 0.6) faint++;
          if (bg < 225) shaded++;
        }
        start = -1;
        darkest = 255;
      }
    }
  }
  // Refuse sparse pages and dense noise before searching for an angle.
  if (xs.length < samples * 4 || xs.length > samples * height / 6) return null;
  // Express the search as the rise, in pixels, across the page. This gives
  // subpixel precision at any resolution and limits deskew to about ±7°.
  const range = Math.ceil(width * 0.13);
  const bins = new Float32Array(height + 2 * range + 4);
  function support(rise) {
    bins.fill(0);
    for (let i = 0; i < xs.length; i++) {
      const row = ys[i] - xs[i] * rise + range;
      const k = Math.floor(row);
      bins[k] += 1 - (row - k);
      bins[k + 1] += row - k;
    }
    let score = 0;
    for (const n of bins) if (n > samples * 0.12) score += n * n;
    return score;
  }
  let best = 0, score = support(0);
  function search(from, to, step) {
    for (let i = from; i <= to; i += step) {
      const value = support(i);
      if (value > score) { score = value; best = i; }
    }
  }
  search(-range, range, 2);
  search(best - 2, best + 2, 0.125);
  if (Math.abs(best) > range) return null;
  if (Math.abs(best) < 0.5) best = 0;
  support(best);
  // Text baselines and page edges can also vote strongly for an angle.
  // Require two groups of five evenly spaced, long horizontal lines.
  const peaks = [];
  for (let i = 1; i < bins.length - 1; i++) {
    if (bins[i] < bins[i - 1] || bins[i] <= bins[i + 1]) continue;
    if (bins[i - 1] + bins[i] + bins[i + 1] > samples * 0.40) peaks.push(i);
  }
  let staves = 0;
  for (let i = 0; i + 4 < peaks.length; i++) {
    const spacing = (peaks[i + 4] - peaks[i]) / 4;
    if (spacing < 6 || spacing > width / 16) continue;
    if ([1, 2, 3].some(j => Math.abs(peaks[i + j] - peaks[i] - spacing * j) > Math.max(1, spacing * 0.1))) continue;
    staves++;
    i += 4;
  }
  if (staves < 2) return null;
  return { angle: Math.atan(best / width), shaded: shaded > xs.length * 0.02, faint: faint > xs.length * 0.25 };
}

// Interpolate between patches to avoid artificial seams across the stave.
function brighten(width, height, { gray, paper, columns, rows }, faint) {
  const line = new Float32Array(columns);
  for (let y = 0; y < height; y++) {
    const row = Math.max(0, y / TILE - 0.5), first = Math.floor(row);
    const next = Math.min(first + 1, rows - 1);
    for (let i = 0; i < columns; i++) {
      const a = paper[first * columns + i];
      line[i] = a + (paper[next * columns + i] - a) * (row - first);
    }
    for (let x = 0; x < width; x++) {
      const col = Math.max(0, x / TILE - 0.5), left = Math.floor(col);
      const bg = line[left] + (line[Math.min(columns - 1, left + 1)] - line[left]) * (col - left);
      const p = y * width + x;
      gray[p] = 255 - (1 - gray[p] / bg) * (faint ? 540 : 290);
    }
  }
}

/** @param {Raster} image
 * @returns {{image:Raster, angle:number, box:(bounds:Box) => Box}}
 */
export function straighten(image) {
  const { width, height, data } = image;
  const original = { image, angle: 0, box: bounds => bounds };
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 100 || height < 80 ||
      Math.max(width, height) > 4096 || width * height > 8_000_000 || data?.length !== width * height * 4) return original;
  const light = luminance(image);
  const tilt = findTilt(width, height, light);
  if (!tilt || !(tilt.angle || tilt.shaded || tilt.faint)) return original;
  if (tilt.shaded || tilt.faint) brighten(width, height, light, tilt.faint);

  const { gray } = light;
  const cos = Math.cos(tilt.angle), sin = Math.sin(tilt.angle);
  const cx = (width - 1) / 2, cy = (height - 1) / 2;
  const output = new Uint8ClampedArray(data.length).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = cx + cos * (x - cx) - sin * (y - cy);
      const v = cy + cos * (y - cy) + sin * (x - cx);
      if (u < 0 || v < 0 || u > width - 1 || v > height - 1) continue;
      const a = Math.floor(u), b = Math.floor(v), p = b * width + a;
      const dx = a < width - 1 ? 1 : 0, dy = b < height - 1 ? width : 0;
      const top = gray[p] + (gray[p + dx] - gray[p]) * (u - a);
      const bottom = gray[p + dy] + (gray[p + dx + dy] - gray[p + dy]) * (u - a);
      const k = 4 * (y * width + x);
      output[k] = output[k + 1] = output[k + 2] = top + (bottom - top) * (v - b);
    }
  }

  /** @param {Box} bounds */
  function box({ left, right, top, bottom }) {
    const xs = [], ys = [];
    for (const x of [left, right]) for (const y of [top, bottom]) {
      xs.push(0.5 + cos * (x - 0.5) - sin * (y - 0.5) * height / width);
      ys.push(0.5 + cos * (y - 0.5) + sin * (x - 0.5) * width / height);
    }
    const clamp = n => Math.max(0, Math.min(1, n));
    return { left: clamp(Math.min(...xs)), right: clamp(Math.max(...xs)),
      top: clamp(Math.min(...ys)), bottom: clamp(Math.max(...ys)) };
  }
  return { image: { width, height, data: output }, angle: tilt.angle * 180 / Math.PI, box };
}
