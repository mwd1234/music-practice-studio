// One pass at a steady pace. Times passed to press() and advance() are seconds
// heard since the start of the first selected measure. The count-in is negative.
import { FIRST_KEY, LAST_KEY } from '../music/pitch.js';
import { measureTotals } from './practice.js';
import { createSkillCounter } from './weakness.js';

/** @typedef {'onTime'|'early'|'late'} Timing */
/** @typedef {import('../music/song.js').ScoreNote} Note */
/** @typedef {{measure: number, beat: number, missing: Note[], matched: Note[], doubtful?: Note[]}} MissedStep */
/** @typedef {{kind: 'missed'|'uncertain', measure: number}} Miss */
/** @typedef {Miss | {kind: 'ignored'} | {kind: 'partial'|'wrong', measure: number}
 *   | {kind: Timing, measure: number, offsetMs: number}} Feedback */

const WINDOW = 0.30; // Accept a recognizable early or late attack.
const ON_TIME = 0.10;

/**
 * @param {import('../music/song.js').Score} score
 * @param {{from?: number, to?: number, hand?: import('./practice.js').PracticeHand, rate?: number, single?:boolean}} [options]
 *   Inclusive measures. Rate is the selected speed divided by the written speed.
 */
export function createRhythm(score, { from = 0, to = score.measures.length - 1, hand = 'both', rate = 1, single = false } = {}) {
  if (!Number.isFinite(rate) || rate <= 0) throw new RangeError('Practice speed must be positive.');
  const origin = score.measures[from].start;
  const steps = score.steps
    .filter(s => s.measure >= from && s.measure <= to)
    .map(step => ({
      step, time: (step.start - origin) / rate,
      notes: step.notes.filter(n => hand === 'both' || n.hand === hand),
    }))
    .filter(s => s.notes.length);
  // Keep each attack in its written position. This optional game exercise
  // asks for one distinct pitch even when the score has a chord.
  if (single) for (const s of steps) {
    s.notes = [s.notes.reduce((a, b) => a.midi >= b.midi ? a : b)];
  }

  // Split the space between nearby attacks at the midpoint. Each strike belongs
  // to at most one step, even when a pitch repeats or the last step was missed.
  const targets = steps.map(({ step, time, notes }, i) => {
    const opens = Math.max(time - WINDOW, ((steps[i - 1]?.time ?? -Infinity) + time) / 2);
    const closes = Math.min(time + WINDOW, (time + (steps[i + 1]?.time ?? Infinity)) / 2);
    return { step, time, notes, opens, closes };
  });
  const endTime = Math.max((score.measures[to].end - origin) / rate, targets.at(-1)?.closes ?? 0);
  const counts = { onTime: 0, early: 0, late: 0, missed: 0, wrong: 0 };
  const bars = measureTotals(steps);
  const skills = createSkillCounter();
  const problems = new Map();
  let completed = 0, offsetSum = 0, chordOffset = 0, flagged = false;
  let points = 0, streak = 0, best = 0;
  let remaining = targets[0]?.notes ?? [];
  /** Expected pitches only, for the current result. Never added to history.
   * @type {MissedStep[]} */
  const misses = [];
  /** @type {MissedStep[]} */
  const unclear = [];
  /** Tentative keys belong to just one attack, including a future attack
   * seen while the previous step's mic grace period is still open.
   * @type {Map<number, Set<number>>} */
  const pending = new Map();
  /** @type {number|null} */
  let hardest = null;

  // Give each difficult step one vote for review. Corrections, partial chords
  // and extra presses cannot make one step count as several missed steps.
  function flag(measure) {
    if (flagged) return;
    flagged = true;
    streak = 0;
    const count = (problems.get(measure) ?? 0) + 1;
    problems.set(measure, count);
    if (hardest === null || count > problems.get(hardest)) hardest = measure;
  }

  /** @param {Timing|'missed'|'uncertain'} result */
  function close(result) {
    const { step: { measure, beat }, notes } = targets[completed];
    if (result === 'missed' || result === 'uncertain') {
      const matched = notes.filter(n => !remaining.includes(n));
      if (result === 'uncertain') {
        unclear.push({ measure, beat, missing: remaining, matched });
      } else {
        const doubtful = remaining.filter(n => pending.get(completed)?.has(n.midi));
        const missing = remaining.filter(n => !doubtful.includes(n));
        misses.push({ measure, beat, missing, matched, ...(doubtful.length ? { doubtful } : {}) });
      }
    }
    if (!single && result !== 'uncertain') skills.observe(notes, flagged, result, remaining, pending.get(completed));
    pending.delete(completed);
    if (result === 'uncertain') {
      // No credit and no penalty. Keep the streak, but don't extend it.
      bars.get(measure).total--;
    } else {
      if (result !== 'onTime') flag(measure);
      else bars.get(measure).correct++;
      // Score whole steps, never individual chord tones. A correction can
      // earn timing credit, but a wrong key always breaks the clean streak.
      if (!flagged) {
        best = Math.max(best, ++streak);
        points += 100;
      } else if (result !== 'missed') points += 40;
      counts[result]++;
    }
    completed++;
    remaining = targets[completed]?.notes ?? [];
    chordOffset = 0;
    flagged = false;
  }

  /** Look up the target at the mic's estimated attack time without closing
   * windows. This keeps a later, clearer reading eligible for full credit. */
  function indexAt(elapsed) {
    if (!Number.isFinite(elapsed)) return -1;
    let i = completed;
    while (i < targets.length && elapsed >= targets[i].closes) i++;
    return targets[i] && elapsed >= targets[i].opens ? i : -1;
  }

  /** @param {number[]} midis @param {number} elapsed */
  function uncertain(midis, elapsed) {
    const i = indexAt(elapsed);
    if (i < 0) return;
    const keys = pending.get(i) ?? new Set();
    for (const note of targets[i].notes) if (midis.includes(note.midi)) keys.add(note.midi);
    if (keys.size) pending.set(i, keys);
  }

  /** @param {number} elapsed @returns {Miss|null} Most recent expiry, even after a stalled frame. */
  function advance(elapsed) {
    /** @type {Miss|null} */
    let miss = null;
    while (completed < targets.length && elapsed >= targets[completed].closes) {
      const keys = pending.get(completed);
      const kind = keys && remaining.every(n => keys.has(n.midi)) ? 'uncertain' : 'missed';
      miss = { kind, measure: targets[completed].step.measure };
      close(kind);
    }
    return miss;
  }

  /** @param {number} midi @param {number} elapsed @returns {Feedback} */
  function press(midi, elapsed) {
    if (!Number.isFinite(elapsed)) return { kind: 'ignored' };
    const miss = advance(elapsed);
    const target = targets[completed];
    if (!target || elapsed < target.opens) return miss ?? { kind: 'ignored' };
    const { measure } = target.step;
    if (!remaining.some(n => n.midi === midi)) {
      if (target.notes.some(n => n.midi === midi)) return { kind: 'ignored' };
      counts.wrong++;
      bars.get(measure).wrong++;
      flag(measure);
      return { kind: 'wrong', measure };
    }

    // A unison takes one strike. Judge the furthest attack of a chord so that
    // an early note and a late note cannot cancel each other out.
    remaining = remaining.filter(n => n.midi !== midi);
    const offset = elapsed - target.time;
    if (Math.abs(offset) > Math.abs(chordOffset)) chordOffset = offset;
    if (remaining.length) return { kind: 'partial', measure };

    const offsetMs = Math.round(chordOffset * 1000) || 0;
    offsetSum += offsetMs;
    const room = chordOffset < 0 ? target.time - target.opens : target.closes - target.time;
    const tolerance = Math.min(ON_TIME, room * 0.65);
    const kind = Math.abs(chordOffset) <= tolerance + 1e-6 ? 'onTime' : chordOffset < 0 ? 'early' : 'late';
    close(kind);
    return { kind, measure, offsetMs };
  }

  function stats() {
    const played = completed - counts.missed - unclear.length;
    // Signed mean across completed hits only. Positive means playing late.
    const averageMs = played ? Math.round(offsetSum / played) || 0 : null;
    return { total: targets.length - unclear.length, ...counts, averageMs, hardest };
  }

  return {
    press, uncertain, advance, endTime,
    targets,
    // Mic frames can arrive before the grace period of an earlier attack
    // expires. Look ahead without closing any windows or changing the grade.
    // Keep the full chord available even after some keys have been matched.
    /** @param {number} elapsed @returns {Note[]} */
    notesAt(elapsed) {
      return targets[indexAt(elapsed)]?.notes ?? [];
    },
    get misses() { return misses; },
    get unclear() { return unclear; },
    get run() { return { points, streak, best, single }; },
    finish() { advance(endTime); return stats(); },
    total: targets.length,
    outOfRange: targets.some(t => t.notes.some(n => n.midi < FIRST_KEY || n.midi > LAST_KEY)),
    get stats() { return stats(); },
    get skills() { return completed === targets.length && !unclear.length ? skills.summary() : undefined; },
    get bars() { return Array.from(bars.values(), bar => ({ ...bar })); },
    get completed() { return completed; },
    get done() { return completed === targets.length; },
    get time() { return targets[completed]?.time ?? null; },
    get current() { return targets[completed]?.step ?? null; },
    get remaining() { return remaining; },
  };
}
