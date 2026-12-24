// Finger numbers are a practice overlay. Never edit the source score to add a
// suggestion. A saved choice follows its hand, bar, onset and key even if the
// scanner or a correction renumbers surrounding notes.
import { isBlackKey } from '../music/pitch.js';
import { TPQ } from '../music/song.js';

/** @typedef {import('../music/song.js').Score} Score
 * @typedef {import('../music/song.js').ScoreNote} Note
 * @typedef {Record<string,number>} Choices
 * @typedef {{key:string, finger:number|null}} Edit
 * @typedef {{notes:Note[], fingers:number[], cost:number, prev?:Shape}} Shape
 */

/** @param {Score} score @param {Note} n */
export const fingerKey = (score, n) =>
  [n.hand, n.measure, n.tick - score.measures[n.measure].tick, n.midi].join('/');

export class FingeringError extends Error {}
const isFinger = value => Number.isInteger(value) && value >= 1 && value <= 5;
const keyPattern = /^(left|right)\/\d{1,7}\/\d{1,10}\/\d{1,3}$/;

export function readChoices(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)
    || Object.keys(data).length > 20000 || Object.entries(data).some(([key, n]) => !keyPattern.test(key) || !isFinger(n))) {
    throw new FingeringError('The saved finger numbers could not be read.');
  }
  return /** @type {Choices} */ (data);
}

/** Apply one edit to the latest version, preserving concurrent edits to other notes.
 * @param {Choices} previous @param {Edit} edit @returns {Choices}
 */
export function changeFinger(previous, edit) {
  if (typeof edit?.key !== 'string' || !keyPattern.test(edit.key) || !(edit.finger === null || isFinger(edit.finger))) {
    throw new FingeringError('Choose a finger from 1 to 5.');
  }
  const choices = { ...previous };
  if (edit.finger === null) delete choices[edit.key];
  else choices[edit.key] = edit.finger;
  if (Object.keys(choices).length > 20000) throw new FingeringError('Too many finger choices for one piece.');
  return choices;
}

// Measure sideways movement in white-key widths, including black keys halfway
// between their neighbors. Work in thumb-to-little-finger order on either hand.
const keyPosition = midi => Math.floor(midi / 12) * 7 + [0, .5, 1, 1.5, 2, 3, 3.5, 4, 4.5, 5, 5.5, 6][midi % 12];
const span = (a, b) => Math.abs(keyPosition(a) - keyPosition(b));
// Conservative maximums in white keys. A thumb can open further than two
// adjacent long fingers. Keep octaves on the outside fingers.
const reachByPair = [[4, 5, 6, 7], [2, 3, 5], [2, 3], [2]];
const stretch = (lo, hi) => reachByPair[lo - 1][hi - lo - 1];

/** Enumerate the at most ten ordered ways to play the currently held keys.
 * @param {Note[]} notes @param {Map<number,number>} fixed @returns {Shape[]}
 */
function shapes(notes, fixed) {
  const result = [];
  if (notes.length > 5 || Math.abs(notes[0].midi - notes.at(-1).midi) > 12) return result;
  function assign(fingers, cost) {
    const i = fingers.length;
    if (i === notes.length) {
      result.push({ notes, fingers, cost });
      return;
    }
    const note = notes[i], pinned = fixed.get(note.id);
    for (let f = (fingers.at(-1) ?? 0) + 1; f <= 6 - notes.length + i; f++) {
      if (pinned && pinned !== f) continue;
      // Prefer the longer fingers on raised black keys. Allow the thumb and
      // fifth where the shape requires them, e.g. an octave.
      let extra = isBlackKey(note.midi) && (f === 1 || f === 5) ? .9 : 0;
      if (i) {
        const gap = span(notes[i - 1].midi, note.midi);
        const previous = fingers[i - 1];
        if (fingers.some((g, j) => span(notes[j].midi, note.midi) > stretch(g, f))) continue;
        const reach = gap - (f - previous);
        extra += reach ** 2 * (previous === 1 && reach > 0 ? .4 : 1);
      }
      assign([...fingers, f], cost + extra);
    }
  }
  assign([], 0);
  return result;
}

// Favor a stable hand position. A thumb crossing costs less than stretching
// past the reach of neighboring fingers. Crossing after 3 or 4 fits long runs.
function motion(a, f, b, g) {
  if (a.midi === b.midi) return f === g ? 0 : 3;
  const gap = span(a.midi, b.midi);
  const direction = Math.sign(b.midi - a.midi) * (a.hand === 'right' ? 1 : -1);
  const distance = direction * (g - f);
  if (distance > 0) {
    // On a leap, release and move the hand. A natural change in finger
    // direction is still preferable to a crossing or sliding the same finger.
    const thumb = Math.min(f, g) === 1;
    const reach = Math.min(4, gap) - distance;
    const shift = gap > stretch(Math.min(f, g), Math.max(f, g)) ? 1.5 : 0;
    return Math.min(4.7, shift + reach ** 2 * (thumb && reach > 0 ? .24 : .9));
  }
  if (Math.min(f, g) === 1 && distance < 0 && gap <= 1.5) {
    return 1.7 + [0, 0, .8, 0, .35, 2][Math.max(f, g)];
  }
  return 4 + Math.min(3, Math.abs(3 - distance) * .4);
}

/** @param {Shape} a @param {Shape} b @param {number} tick */
function movement(a, b, tick) {
  let cost = 0;
  for (let i = 0; i < b.notes.length; i++) {
    const note = b.notes[i];
    const same = a.notes.findIndex(n => n.midi === note.midi);
    if (same >= 0) {
      if (a.fingers[same] !== b.fingers[i]) {
        if (note.tick < tick) return Infinity; // a still-held or tied key
        cost += 3;
      }
      continue;
    }
    let best = Infinity;
    for (let j = 0; j < a.notes.length; j++) {
      best = Math.min(best, motion(a.notes[j], a.fingers[j], note, b.fingers[i]));
    }
    cost += best;
  }
  return cost / b.notes.length;
}

/** Find the least movement across each phrase, rather than assigning a finger
 * to a pitch in isolation. Respect written and personal choices even when
 * a wide chord, dense polyphony or conflicting marks leave no safe suggestion.
 * @param {Score} score @param {Choices} choices @param {boolean} suggest
 * @returns {Map<number,number>} note ID to finger
 */
export function planFingers(score, choices = {}, suggest = true) {
  const result = new Map();
  for (const n of score.notes) {
    const pinned = choices[fingerKey(score, n)] ?? n.finger;
    if (isFinger(pinned)) result.set(n.id, pinned);
  }
  if (!suggest || result.size === score.notes.length) return result;
  for (const hand of ['left', 'right']) {
    /** @type {Shape[]} */
    let paths = [];
    let end = 0;
    /** @type {Map<number, Note>} */
    const down = new Map();
    // A unison in simultaneous voices needs only one physical finger.
    /** @type {[Note, Note][]} */
    const unisons = [];
    function finish() {
      let best = paths.sort((a, b) => a.cost - b.cost)[0];
      while (best) {
        best.notes.forEach((note, i) => result.set(note.id, best.fingers[i]));
        best = best.prev;
      }
      paths = [];
    }
    for (const step of score.steps) {
      const strikes = step.notes.filter(note => note.hand === hand);
      if (!strikes.length) continue;
      for (const [key, note] of down) if (note.endTick <= step.tick) down.delete(key);
      if (step.tick - end >= TPQ) finish();
      for (const note of strikes) {
        const existing = down.get(note.midi);
        if (existing?.tick === step.tick) {
          unisons.push([existing, note]);
          if (result.has(note.id) && !result.has(existing.id)) result.set(existing.id, result.get(note.id));
          if (note.endTick > existing.endTick) down.set(note.midi, { ...existing, endTick: note.endTick });
        } else down.set(note.midi, note);
        end = Math.max(end, note.endTick);
      }
      const held = [...down.values()].sort((a, b) => hand === 'right' ? a.midi - b.midi : b.midi - a.midi);
      // If a large chord couldn't be assigned, don't retrospectively invent
      // a shape for its remaining tied notes as the other keys lift.
      if (!paths.length && held.some(note => note.tick < step.tick && !result.has(note.id))) continue;
      const next = shapes(held, result);
      if (paths.length) {
        for (const shape of next) {
          let minimum = Infinity;
          for (const prev of paths) {
            const cost = prev.cost + movement(prev, shape, step.tick);
            if (cost < minimum) { minimum = cost; shape.prev = prev; }
          }
          shape.cost += minimum;
        }
      }
      const reachable = next.filter(shape => Number.isFinite(shape.cost));
      if (!reachable.length) finish();
      else paths = reachable;
    }
    finish();
    for (const [first, second] of unisons) {
      if (result.has(first.id) && !result.has(second.id)) result.set(second.id, result.get(first.id));
    }
  }
  return result;
}
