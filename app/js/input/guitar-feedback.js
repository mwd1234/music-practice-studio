// Learn only from explicit labels in Free play. Match nearby sounds that
// fooled the same detector. A correction for Em mustn't relabel every Em.
import { lessons } from '../music/guitar.js';
import { classifyStroke } from './guitar-calibration.js';

/** @typedef {import('./guitar-calibration.js').Direction} Direction */
/** @typedef {{direction:Direction, gap:number, brightness:number}} Sweep */
/** @typedef {{source:string|null, tones:number[], chord:string|null, stroke:Direction|null, sweep:Sweep|null}} Correction */

const chords = new Set(lessons.map(l => l.chord).filter(Boolean));
const direction = value => value === 'down' || value === 'up';
export const maxCorrections = 32;

// Keep only relative peak strengths over three octaves, measured after
// the pick attack. Require two distinct pitch classes for a chord example.
export function chordSignature(levels, top) {
  const tones = Array.from(levels.subarray(36, 72), level => Math.round(100 * level / top));
  return usable(tones) ? tones : null;
}

function usable(tones) {
  if (!Array.isArray(tones) || tones.length !== 36 ||
    !tones.every(n => Number.isInteger(n) && n >= 0 && n <= 100) || !tones.includes(100)) return false;
  const first = tones.indexOf(100);
  return tones.some((n, i) => n >= 8 && (first - i) % 12 !== 0);
}

function valid(item) {
  if (!item || !usable(item.tones) || !(item.source === null || chords.has(item.source))) return false;
  if (!(item.chord === null || chords.has(item.chord)) || !(item.chord || item.source)) return false;
  if (!item.stroke) return item.stroke === null && !!item.chord && item.sweep === null;
  const sweep = item.sweep;
  return direction(item.stroke) && direction(sweep?.direction) &&
    Number.isFinite(sweep.gap) && sweep.gap > 0 && sweep.gap <= 80 &&
    Number.isFinite(sweep.brightness) && Math.abs(sweep.brightness) <= 30;
}

/** @returns {Correction[]} */
export function readCorrections(value) {
  return Array.isArray(value) ? value.slice(-maxCorrections).filter(valid) : [];
}

/** @returns {Correction|null} */
export function correctionFor({ chord: source, tones, evidence }, chord, stroke) {
  // Copy only the measurements needed for the label being taught.
  const sweep = stroke && evidence ? {
    direction: evidence.direction, gap: evidence.gap, brightness: evidence.brightness,
  } : null;
  const item = { source, tones, chord, stroke, sweep };
  return valid(item) ? item : null;
}

/** @param {Correction[]} corrections */
export function recognize(hit, profile, corrections) {
  const raw = hit.chord ? classifyStroke(hit.evidence, profile) : null;
  let chord = hit.chord, stroke = raw;
  const { tones, evidence } = hit;
  // A high cosine similarity tolerates gain changes. Treat the chord and
  // sweep as independent labels. An upstroke must not retrain a downstroke.
  if (tones && corrections.length) {
    const scale = Math.hypot(...tones);
    let bestChord = .955, bestStroke = .955;
    for (const item of corrections) {
      if (item.source !== hit.chord) continue;
      const match = item.tones.reduce((sum, n, i) => sum + n * tones[i], 0) /
        (scale * Math.hypot(...item.tones));
      if (item.chord && match >= bestChord) {
        bestChord = match;
        chord = item.chord;
      }
      if (!item.stroke || !evidence || item.sweep.direction !== evidence.direction) continue;
      // Require a comparable sweep speed and change in brightness too.
      const distance = Math.hypot((item.sweep.gap - evidence.gap) / 7,
        (item.sweep.brightness - evidence.brightness) / .65);
      const similarity = match - distance * .045;
      if (similarity >= bestStroke) {
        bestStroke = similarity;
        stroke = item.stroke;
      }
    }
  }
  return { chord, stroke, raw, learned: chord !== hit.chord || stroke !== raw };
}
