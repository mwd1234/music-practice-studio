// A second visual reading of upright piano staves in photos and scanned PDFs.
// Chord positions and hollow/filled heads can corroborate an existing scan.
// They do not independently establish accidentals, voicing or timing.

/** @typedef {{top:number, bottom:number, space:number}} Staff
 *  @typedef {{x:number, steps:number[], confidence:number, open:boolean|null, clear:boolean, beamToNext?:boolean}} PixelChord
 *  @typedef {{x:number, y:number, direction:number}} Stem
 *  @typedef {{upper:PixelChord[]|null, lower:PixelChord[]|null, space:number, first:boolean}} Evidence
 *  @typedef {{page:number, left:number, right:number, top:number, bottom:number,
 *    upper:number[] | null, lower:number[] | null, evidence?:Evidence}} PixelBar
 */

// Keep faint staff lines and stems, but exclude the gray halo that rotation,
// shadows and JPEG compression leave around the edges of noteheads.
const DARK = 2;

// Collapse thick printed lines to their midpoints.
function runs(first, end, filled) {
  const result = [];
  let start = -1;
  for (let i = first; i <= end; i++) {
    if (i < end && filled(i)) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      result.push((start + i - 1) / 2);
      start = -1;
    }
  }
  return result;
}

/** @returns {Staff[]} */
function staves(rows, width) {
  const lines = runs(0, rows.length, y => rows[y] >= width * 0.45);
  const result = [];
  for (let i = 0; i + 4 < lines.length; i++) {
    const top = lines[i], bottom = lines[i + 4], space = (bottom - top) / 4;
    if (space < 7 || space > width / 16) continue;
    if ([1, 2, 3].some(j => Math.abs(lines[i + j] - top - j * space) > space * 0.13)) continue;
    result.push({ top, bottom, space });
    i += 4;
  }
  return result;
}

// Grand staff barlines cross the entire gap between the two staves.
function barlines(ink, width, upper, lower) {
  const top = Math.ceil(upper.top), bottom = Math.floor(lower.bottom);
  const lines = runs(0, width, x => {
    let count = 0;
    for (let y = top; y <= bottom; y++) if (ink[y * width + x]) count++;
    return count >= (bottom - top + 1) * 0.94;
  });
  const boundaries = [];
  for (const x of lines) {
    if (x - boundaries.at(-1) < upper.space * 1.5) continue; // double bar
    boundaries.push(x);
  }
  if (boundaries.length < 2 || boundaries.at(-1) - boundaries[0] < width * 0.4) return [];
  return boundaries;
}

/** @param {Staff} staff @returns {PixelChord[] | null} */
function positions(ink, width, staff, from, to, left, right) {
  const { space, bottom } = staff;
  const found = [];
  const side = Math.round(space * 0.15);
  function stem(x, y, direction) {
    if (!ink[Math.round(y + direction * space) * width + x]) return false;
    // At least two staff spaces long and narrow on both sides along part of
    // its length. This filters out the thick strokes of time signatures.
    let stroke = 0, thin = 0;
    for (let i = 1; i <= 28; i++) {
      const p = Math.round(y + direction * space * i / 5) * width + x;
      if (ink[p]) {
        if (i <= 10) stroke++;
        if (ink[p - side] !== DARK && ink[p + side] !== DARK) thin++;
      }
      if (i === 10 && stroke < 9) return false;
    }
    return thin >= 4;
  }

  // Both open and filled heads have ink at upper left and lower right.
  // Probe between the staff lines so they cannot count as notes.
  function shape(x, y, joinedSide = 0) {
    const at = (dx, dy) => ink[Math.round(y + dy * space) * width + Math.round(x + dx * space)] === DARK ? 1 : 0;
    let score = 0;
    for (const sign of [-1, 1]) {
      let inside = 0, outside = 0;
      for (const dy of [0.18, 0.26, 0.32]) {
        for (const dx of [0.22, 0.32, 0.42]) inside += at(sign * dx, sign * dy);
        outside += at(sign * 0.82, sign * dy) + at(sign * 0.82, -sign * dy);
      }
      if (sign === joinedSide) outside = 0;
      if (inside < 5 || outside > 2) return 0;
      // The corners outside the ellipse distinguish a single note from
      // the space between two notes sharing a stem.
      score += inside - 1.5 * outside - at(sign * 0.52, sign * 0.37) - 0.5 * at(sign * 0.40, sign * 0.43);
    }
    return score;
  }
  // Allow for variations in typeface and subpixel placement.
  function strength(x, y, direction, joined = false) {
    let best = 0;
    for (const offset of [0.53, 0.63, 0.73]) {
      const cx = x + direction * space * offset;
      const side = joined ? -direction : 0;
      best = Math.max(best, shape(cx, y - 0.075 * space, side), shape(cx, y + 0.075 * space, side));
    }
    return best;
  }
  for (let step = Math.ceil((bottom - to) * 2 / space); step <= (bottom - from) * 2 / space; step++) {
    const y = bottom - step * space / 2;
    for (let x = Math.ceil(left); x < right; x++) {
      for (const direction of [-1, 1]) {
        if (!stem(x, y, direction)) continue;
        // A head on the boundary of two staves belongs to the one its
        // stem points into. Otherwise both hands could count the same note.
        const anchor = y + direction * space * 0.15;
        if (anchor < from || anchor > to) continue;
        const center = x + direction * space * 0.62;
        if (center < left + 0.45 * space || center > right - 0.45 * space) continue;
        let score = strength(x, y, direction), displaced = null;
        // In a second, one head moves across the stem. Allow adjoining ink
        // only when the other side also has a strong head of the same kind.
        const otherX = x - direction * space * 0.62;
        const joined = strength(x, y, direction, true);
        if (joined >= 13.5 && otherX > left + 0.45 * space && otherX < right - 0.45 * space) {
          for (const delta of [-1, 1]) {
            const otherY = y - delta * space / 2;
            const partner = strength(x, otherY, -direction, true);
            if (partner < 13.5 || otherY < from || otherY > to) continue;
            const open = hollow(ink, width, center, y, space);
            if (open === null || open !== hollow(ink, width, otherX, otherY, space)) continue;
            score = Math.min(joined, partner);
            displaced = step + delta;
            break;
          }
        }
        if (score >= 10) found.push({ x: center, step, score, displaced, direction });
        if (found.length > 500) return null;
      }
    }
  }
  if (!found.length) return null;
  /** @type {PixelChord[]} */
  const chords = [];
  /** @type {Stem[]} */
  const stems = [];
  found.sort((a, b) => a.x - b.x);
  for (let i = 0; i < found.length;) {
    let end = i + 1;
    while (end < found.length && found[end].x - found[i].x < space * 0.8) end++;
    const candidates = found.slice(i, end);
    const heads = readChord(candidates);
    const x = heads.reduce((sum, h) => sum + h.x, 0) / heads.length;
    const steps = heads.flatMap(h => h.displaced == null ? [h.step] : [h.step, h.displaced]).sort((a, b) => a - b);
    const shapes = heads.map(h => hollow(ink, width, h.x, bottom - h.step * space / 2, space));
    const open = shapes.every(v => v === shapes[0]) ? shapes[0] : null;
    const clear = heads.every(h => clearLead(ink, width, h.x, bottom - h.step * space / 2, space, left));
    // The weakest head sets the confidence of a chord. A close runner-up
    // on a neighboring step makes a single head too ambiguous to repair.
    let confidence = open === null ? 0.5 : 1;
    for (const head of heads) {
      confidence = Math.min(confidence, head.score / 18);
      const rival = candidates.some(c => Math.abs(c.step - head.step) === 1 && c.score >= head.score - 1 &&
        !steps.includes(c.step * 2 - head.step));
      if (rival) confidence = Math.min(confidence, 0.6);
    }
    // A beam at the opposite end of a filled note's stem can look like
    // a second, weaker hollow note. Keep the stronger filled reading.
    const stemX = x - heads[0].direction * space * 0.62;
    const last = chords.at(-1);
    if (last && Math.abs(stems.at(-1).x - stemX) < 0.15 * space && Math.abs(last.steps[0] - steps[0]) >= 4) {
      if (last.open === false && open !== false && confidence < last.confidence) { i = end; continue; }
      if (last.open !== false && open === false && confidence > last.confidence) {
        chords.pop();
        stems.pop();
      }
    }
    chords.push({ x, steps, confidence, open, clear });
    const direction = heads[0].direction;
    const near = direction < 0 ? steps.at(-1) : steps[0];
    stems.push({ x: Math.round(stemX), y: bottom - near * space / 2, direction });
    i = end;
  }
  for (let i = 1; i < chords.length; i++) {
    if (chords[i - 1].open === false && chords[i].open === false &&
        singleBeam(ink, width, space, stems[i - 1], stems[i])) chords[i - 1].beamToNext = true;
  }
  return chords;
}

// A single beam is one thick, nearly straight stroke joining the two stems.
// Look across the whole gap so a partial second beam also rules out eighths.
/** @param {Stem} a @param {Stem} b */
function singleBeam(ink, width, space, a, b) {
  const dx = b.x - a.x;
  if (a.direction !== b.direction || dx < 1.5 * space || dx > 14 * space) return false;
  const inset = Math.max(2, Math.round(space * 0.22));
  function beamAt(x) {
    const head = a.y + (b.y - a.y) * (x - a.x) / dx;
    let center, run = 0;
    for (let d = Math.round(space * 1.25); d <= space * 6; d++) {
      const y = Math.round(head) + a.direction * d;
      if (ink[y * width + x] === DARK) { run++; continue; }
      if (run >= space * 0.30) {
        // A staff rule touching a sloped beam adds a pixel or two.
        if (center !== undefined || run > Math.ceil(space * 0.85)) return null;
        center = y - a.direction * (run + 1) / 2;
      }
      run = 0;
    }
    return run >= space * 0.30 ? null : center;
  }
  // Only independent pairs qualify. A sixteenth might share its outer
  // beam here and its inner one with the following note.
  if (beamAt(a.x - inset) !== undefined || beamAt(b.x + inset) !== undefined) return false;
  const centers = [];
  for (let x = a.x + inset; x <= b.x - inset; x++) {
    const center = beamAt(x);
    if (center == null) return false;
    centers.push(center);
  }
  const slope = (centers.at(-1) - centers[0]) / (centers.length - 1);
  if (Math.abs(slope) > 0.5 ||
      centers.some((y, i) => Math.abs(y - centers[0] - i * slope) > space * 0.2)) return false;
  for (const stem of [a, b]) {
    const end = centers[0] + slope * (stem.x - a.x - inset);
    const length = Math.round((end - stem.y) * stem.direction);
    if (length < 2 * space) return false;
    let filled = 0;
    for (let d = 0; d <= length; d++) {
      const p = (Math.round(stem.y) + stem.direction * d) * width + stem.x;
      if (ink[p] || ink[p - 1] || ink[p + 1]) filled++;
    }
    if (filled < length * 0.94) return false;
  }
  return true;
}

// Probe the diagonal aperture of a half note, above and below any staff
// rule crossing the middle. Broken or partially filled heads stay unknown.
function hollow(ink, width, x, y, space) {
  let white = 0;
  for (const sign of [-1, 1]) {
    for (const dy of [0.10, 0.14, 0.18, 0.22]) {
      const row = Math.round(y + sign * dy * space) * width;
      for (const dx of [-0.21, -0.10, 0, 0.10, 0.21]) {
        if (ink[row + Math.round(x + (dx - sign * 0.9 * dy) * space)] !== DARK) white++;
      }
    }
  }
  return white >= 16 ? true : white <= 3 ? false : null;
}

// A flat, sharp or natural has vertical ink to the left of its head.
// Conservatively abstain for nearby stems and other markings as well.
function clearLead(ink, width, x, y, space, left) {
  for (let col = Math.ceil(Math.max(x - 2.25 * space, left)); col < x - 0.75 * space; col++) {
    let run = 0;
    for (let row = Math.ceil(y - space); row < y + space; row++) {
      run = ink[row * width + col] ? run + 1 : 0;
      if (run > space * 0.55) return false;
    }
  }
  return true;
}

// A stacked third can look like a single head halfway between the two notes.
// Keep the strongest reading per position, then maximize the combined score
// without overlapping heads. Seconds in a chord are displaced horizontally.
function readChord(candidates) {
  const chord = candidates.sort((a, b) => a.step - b.step || b.score - a.score)
    .filter((h, i, all) => i === 0 || all[i - 1].step !== h.step);
  const scores = [0];
  const adjacent = i => i > 0 && chord[i].step - chord[i - 1].step === 1;
  for (const [i, head] of chord.entries()) {
    scores.push(Math.max(scores[i], head.score + scores[adjacent(i) ? i - 1 : i]));
  }
  const heads = [];
  for (let i = chord.length - 1; i >= 0; i--) {
    if (scores[i + 1] > scores[i]) {
      heads.push(chord[i]);
      if (adjacent(i)) i--;
    }
  }
  return heads.reverse();
}

/** @param {{width:number, height:number, data:ArrayLike<number>}} image
 *  @param {number} page One-based page number
 *  @param {boolean} [details] Include chord centers and staff spacing in pixels
 *  @returns {PixelBar[]}
 */
export function inspectPixels({ width, height, data }, page, details = false) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 100 || height < 80 ||
    Math.max(width, height) > 4096 || width * height > 8_000_000 || data?.length !== width * height * 4) return [];
  const ink = new Uint8Array(width * height);
  const rows = new Uint32Array(height);
  for (let y = 0; y < height; y++) {
    for (let i = y * width; i < (y + 1) * width; i++) {
      const p = 4 * i;
      const light = data[p] + data[p + 1] + data[p + 2];
      if (data[p + 3] > 128 && light < 570) {
        ink[i] = light < 480 ? DARK : 1;
        rows[y]++;
      }
    }
  }
  const found = staves(rows, width);
  if (found.length % 2 || found.length > 48) return [];
  const bars = [];
  for (let i = 0; i < found.length; i += 2) {
    const upper = found[i], lower = found[i + 1], space = upper.space;
    const gap = (lower.top - upper.bottom) / space;
    if (Math.abs(space - lower.space) > space * 0.1 || gap < 2 || gap > 20) return [];
    const lines = barlines(ink, width, upper, lower);
    if (!lines.length) return [];
    const top = Math.max(i ? (found[i - 1].bottom + upper.top) / 2 : 0, upper.top - space * 4);
    const next = found[i + 2];
    const bottom = Math.min(next ? (lower.bottom + next.top) / 2 : height, lower.bottom + space * 4);
    const middle = (upper.bottom + lower.top) / 2;
    for (let j = 1; j < lines.length; j++) {
      const left = lines[j - 1], right = lines[j];
      const start = left + space * (j === 1 ? 3 : 0.3); // leave room for clefs
      const end = right - space * 0.3;
      const high = positions(ink, width, upper, top, middle, start, end);
      const low = positions(ink, width, lower, middle, bottom, start, end);
      bars.push({
        page, left: left / width, right: right / width, top: top / height, bottom: bottom / height,
        upper: high?.flatMap(c => c.steps) ?? null,
        lower: low?.flatMap(c => c.steps) ?? null,
        ...(details && { evidence: { upper: high, lower: low, space, first: j === 1 } }),
      });
    }
  }
  return bars;
}
