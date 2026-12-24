// Keep the original passage and hands while a smaller section is in focus.
// A plan is the next step to take, so a completed round can resume anywhere.
import { createPractice } from './practice.js';

/** @typedef {import('../history.js').Plan} Plan
 * @typedef {import('../history.js').Attempt} Attempt
 * @typedef {import('../music/song.js').Score} Score
 * @typedef {import('./practice.js').PracticeHand} Hand
 * @typedef {{from:number, to:number}} Range
 */

/** @param {Score} score @param {number} focus */
export function around(score, focus) {
  const from = Math.max(0, Math.min(focus - 1, score.measures.length - 4));
  return { from, to: Math.min(from + 3, score.measures.length - 1) };
}

/** @param {Score} score @param {number} value */
export function practiceTempo(score, value) {
  return Math.min(Math.round(score.bpm * 2), Math.max(10, Math.round(score.bpm * 0.35), Math.round(value)));
}

/** @param {Plan} plan */
export function passage({ from, to, focus, hand, startHand, stage }) {
  if (stage === 0) return { from: focus, to: focus, hand: startHand };
  if (stage === 1) return { from: Math.max(from, focus - 1), to: Math.min(to, focus + 1), hand: startHand };
  return { from, to, hand };
}

/** @param {Score} score @param {Range} range @param {Hand} hand */
export function playable(score, { from, to }, hand) {
  if (from < 0 || to >= score.measures.length || from > to) return false;
  const p = createPractice(score, { from, to, hand });
  return !!p.total && !p.outOfRange;
}

/** @param {Score} score @param {Range} range @param {Hand} hand
 * @param {number} focus @param {number} bpm @param {Plan['mode']} [mode]
 * @param {Hand} [first] @returns {Plan|null}
 */
export function makePlan(score, { from, to }, hand, focus, bpm, mode = 'learn', first) {
  if (!playable(score, { from, to }, hand)) return null;
  const notes = score.notes.filter(n => n.measure >= from && n.measure <= to && (hand === 'both' || hand === n.hand));
  // A pickup, tied sustain or entirely silent bar needs a nearby new attack.
  if (!notes.some(n => n.measure === focus)) {
    focus = (notes.find(n => n.measure > focus) ?? notes.at(-1)).measure;
  }
  const sides = new Set(notes.filter(n => n.measure === focus).map(n => n.hand));
  const startHand = hand !== 'both' ? hand
    : first === 'both' || (first && sides.has(first)) ? first : sides.has('right') ? 'right' : 'left';
  return { from, to, focus, hand, startHand, bpm: practiceTempo(score, bpm), mode, stage: 0, streak: 0 };
}

// Skip redundant stages (short loops, one-hand music, neighboring rests).
/** @param {Score} score @param {Plan} plan */
export function nextStage(score, plan) {
  const before = passage(plan);
  for (let stage = plan.stage + 1; stage < 3; stage++) {
    const after = passage({ ...plan, stage });
    if (score.notes.some(n => n.measure >= after.from && n.measure <= after.to &&
      (after.hand === 'both' || after.hand === n.hand) &&
      (n.measure < before.from || n.measure > before.to || (before.hand !== 'both' && n.hand !== before.hand)))) {
      return stage;
    }
  }
  return 3;
}

/** @param {Score} score @param {Plan} plan
 * @param {Pick<Attempt,'mode'|'bpm'|'hardest'>} round @returns {Plan} */
export function advancePlan(score, plan, { mode, bpm, hardest }) {
  const current = { ...plan, mode, bpm: practiceTempo(score, bpm) };
  if (hardest !== null) {
    if (mode !== 'learn') current.bpm = practiceTempo(score, bpm - 5);
    if (plan.stage > 0 && mode !== 'manual') {
      return makePlan(score, plan, plan.hand, hardest, current.bpm, mode, plan.startHand) ?? { ...current, streak: 0 };
    }
    return { ...current, streak: 0 };
  }
  // A self-rating and a scored round, or two speeds, cannot be combined.
  if (plan.mode !== mode || plan.bpm !== bpm || !plan.streak) return { ...current, streak: 1 };
  return { ...current, stage: nextStage(score, plan), streak: 0 };
}

/** @param {Score} score @param {Attempt[]} attempts @returns {Plan|null} */
export function resumePlan(score, attempts) {
  const last = attempts[0];
  if (!last) return null;
  const p = last.plan;
  if (p) {
    const target = passage(p);
    if (p.stage === 3 || !playable(score, p, p.hand) || !playable(score, target, target.hand)) return null;
    return { ...p, bpm: practiceTempo(score, p.bpm) };
  }
  if (last.hardest === null) return null;
  return makePlan(score, last, last.hand, last.hardest, last.bpm - (last.mode === 'rhythm' ? 5 : 0), last.mode);
}

/** Prefer unresolved, recurring difficulties in the selected part and hand.
 * Older misses no longer count after that hand has a clean pass.
 * @param {Attempt[]} attempts @param {Range} range @param {Hand} hand
 */
export function focusFor(attempts, { from, to }, hand) {
  const weight = new Map(), resolved = new Set();
  for (const [i, a] of attempts.slice(0, 24).entries()) {
    if (a.hand !== hand || a.mode === 'manual') continue;
    for (const { measure, total, correct, wrong } of a.bars) {
      if (measure < from || measure > to || resolved.has(measure)) continue;
      if (total === correct && !wrong) { resolved.add(measure); continue; }
      const severity = (total - correct + Math.min(wrong, total)) / total;
      weight.set(measure, (weight.get(measure) ?? 0) + (1 + severity) / (1 + i * 0.25));
    }
  }
  return [...weight.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? from;
}
