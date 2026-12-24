// Self-paced practice. Only attacks count, so rests, pedal tails and the continuing
// heads of ties never ask for another press. The caller supplies one press per
// fresh strike, whether it comes from a screen or a piano.
import { FIRST_KEY, LAST_KEY } from '../music/pitch.js';
import { createSkillCounter } from './weakness.js';

/**
 * @typedef {import('../music/song.js').ScoreNote} ScoreNote
 * @typedef {import('../music/song.js').Hand|'both'} PracticeHand
 * @typedef {{measure: number, total: number, correct: number, wrong: number}} MeasureResult
 * @typedef {{kind: 'wrong', nearest: ScoreNote, distance: number}
 *   | {kind: 'partial'|'advance'|'complete'|'ignored'}} Match
 */

// Count distinct attacks after hand filtering. A chord is one step and a
// measure of rests or tied continuations has no steps to grade.
/** @param {{step: {measure: number}}[]} steps @returns {Map<number, MeasureResult>} */
export function measureTotals(steps) {
  const bars = new Map();
  for (const { step: { measure } } of steps) {
    if (!bars.has(measure)) bars.set(measure, { measure, total: 0, correct: 0, wrong: 0 });
    bars.get(measure).total++;
  }
  return bars;
}

/**
 * @param {import('../music/song.js').Score} score
 * @param {{from?: number, to?: number, hand?: PracticeHand}} [options] Inclusive measure indices.
 */
export function createPractice(score, { from = 0, to = score.measures.length - 1, hand = 'both' } = {}) {
  const steps = score.steps
    .filter(step => step.measure >= from && step.measure <= to)
    .map(step => ({ step, targets: step.notes.filter(note => hand === 'both' || note.hand === hand) }))
    .filter(({ targets }) => targets.length);

  let completed = 0, firstTry = 0, mistakes = 0;
  let remaining = steps[0]?.targets ?? [];
  const bars = measureTotals(steps);
  const skills = createSkillCounter();
  /** Measure with the most wrong presses, earliest on ties. @type {number|null} */
  let hardest = null;

  /** @param {number} midi @returns {Match} */
  function press(midi) {
    const current = steps[completed];
    if (!current) return { kind: 'ignored' };
    const bar = bars.get(current.step.measure);
    if (!remaining.some(note => note.midi === midi)) {
      // A second tap of a correct chord tone neither advances nor penalizes.
      if (current.targets.some(note => note.midi === midi)) return { kind: 'ignored' };
      mistakes++;
      bar.wrong++;
      if (hardest === null || bar.wrong > bars.get(hardest).wrong) hardest = bar.measure;

      const nearest = remaining.reduce((a, b) => Math.abs(a.midi - midi) <= Math.abs(b.midi - midi) ? a : b);
      return { kind: 'wrong', nearest, distance: nearest.midi - midi };
    }

    // A unison written on both staves still has only one physical key.
    remaining = remaining.filter(note => note.midi !== midi);
    if (remaining.length) return { kind: 'partial' };
    skills.observe(current.targets, mistakes > 0);
    if (mistakes === 0) { firstTry++; bar.correct++; }
    mistakes = 0;
    completed++;
    remaining = steps[completed]?.targets ?? [];
    return { kind: completed === steps.length ? 'complete' : 'advance' };
  }

  return {
    press,
    total: steps.length,
    outOfRange: steps.some(({ targets }) => targets.some(n => n.midi < FIRST_KEY || n.midi > LAST_KEY)),
    get current() { return steps[completed]?.step ?? null; },
    get targets() { return steps[completed]?.targets ?? []; },
    get remaining() { return remaining; },
    get completed() { return completed; },
    get done() { return completed === steps.length; },
    get firstTry() { return firstTry; },
    get mistakes() { return mistakes; },
    get hardest() { return hardest; },
    get skills() { return completed === steps.length ? skills.summary() : undefined; },
    get bars() { return Array.from(bars.values(), bar => ({ ...bar })); },
  };
}
