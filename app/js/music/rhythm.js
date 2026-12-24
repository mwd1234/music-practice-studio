// Turning lengths of time into written notes and rests.

import { TPQ, NOTE_TYPES } from './song.js';

/** Every single written value, longest first. */
const VALUES = Object.entries(NOTE_TYPES).flatMap(([type, quarters]) => [1, 0].map(dots => ({
  type: /** @type {import('./song.js').NoteType} */ (type), dots, ticks: quarters * TPQ * (dots ? 1.5 : 1),
}))).sort((a, b) => b.ticks - a.ticks);
const TRIPLETS = VALUES.filter(v => !v.dots).map(v => ({ type: v.type, tuplet: /** @type {[number, number]} */ ([3, 2]), ticks: v.ticks * 2 / 3 }));

/**
 * Written values that add up to a length, to be tied together if there are several.
 * @param {number} ticks
 * @returns {Omit<import('./song.js').SongEvent, 'notes'>[]}
 */
export function spellLength(ticks) {
  const exact = [...VALUES, ...TRIPLETS].find(v => v.ticks === ticks);
  if (exact) return [strip(exact)];
  const parts = [];
  let left = ticks;
  while (left > 0) {
    const value = VALUES.find(v => v.ticks <= left) ?? TRIPLETS.find(v => v.ticks <= left);
    if (!value) throw new Error('This piece has a rhythm that is too fine to write.');
    parts.push(strip(value));
    left -= value.ticks;
  }
  return parts;
}

const strip = ({ type, dots = 0, tuplet = undefined }) => ({ type, ...(dots && { dots }), ...(tuplet && { tuplet }) });
