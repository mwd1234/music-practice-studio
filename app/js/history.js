// Store completed rounds only. Keep totals for measures and recurring skills
// without keeping a recording or a list of individual strikes.
import { skillKinds } from './engine/weakness.js';
import { checkpoint, CLOCK_LIMIT, intervals } from './engine/retention.js';

/** @typedef {import('./engine/practice.js').PracticeHand} Hand
 * @typedef {'learn'|'rhythm'|'manual'} Mode
 * @typedef {{measure:number, total:number, correct:number, wrong:number}} BarResult
 * @typedef {{points:number, best:number, single:boolean}} Run
 * @typedef {{from:number, to:number, focus:number, hand:Hand, startHand:Hand, stage:number, streak:number, bpm:number, mode:Mode}} Plan
 * @typedef {{id:string, at:number, from:number, to:number, hand:Hand, mode:Mode, bpm:number, hints:boolean,
 *   total:number, correct:number, hardest:number|null, seconds:number, bars:BarResult[],
 *   rating?:'clean'|'tricky', plan?:Plan, run?:Run, assistance?:number,
 *   review?:true, skills?:import('./engine/weakness.js').Skill[],
 *   checkpoint?:import('./engine/retention.js').Checkpoint}} Attempt
 */

export const HISTORY_LIMIT = 200;
const BAR_LIMIT = 32_768;
export class HistoryError extends Error {}

const between = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const count = n => between(n, 0, 10_000_000);
const validRange = ({ from, to, hand, bpm, mode }) => count(from) && between(to, from, 10_000_000)
  && ['left', 'right', 'both'].includes(hand) && between(bpm, 1, 10_000)
  && ['learn', 'rhythm', 'manual'].includes(mode);

function invalid() {
  throw new HistoryError('The practice record is incomplete or has an invalid format.');
}

/** Rebuild each record from known fields before it can be saved or displayed.
 * @param {any} data @returns {Attempt} */
export function readAttempt(data) {
  if (!data || !validRange(data)) invalid();
  const { id, at, from, to, hand, mode, bpm, hints, total, correct, hardest, seconds, bars, rating, plan } = data;
  if (typeof id !== 'string' || !/^local:\d{1,10}(?:-\d{1,10}){3}$/.test(id)
      || !between(at, 1, 8_640_000_000_000_000) || typeof hints !== 'boolean' || !count(seconds)
      || !count(total) || !total || !between(correct, 0, total)
      || (hardest !== null && !between(hardest, from, to))
      || !Array.isArray(bars) || bars.length > 4096) invalid();

  /** @type {Attempt} */
  const entry = { id, at, from, to, hand, mode, bpm, hints, total, correct, hardest, seconds, bars: [] };
  if (mode === 'manual') {
    if (!['clean', 'tricky'].includes(rating) || total !== 1 || correct !== Number(rating === 'clean') || bars.length) invalid();
    entry.rating = rating;
  } else {
    const seen = new Set();
    let steps = 0, successes = 0;
    for (const bar of bars) {
      if (!bar || !between(bar.measure, from, to) || seen.has(bar.measure)
          || !count(bar.total) || !between(bar.correct, 0, bar.total) || !count(bar.wrong)) invalid();
      seen.add(bar.measure);
      steps += bar.total;
      successes += bar.correct;
      entry.bars.push({ measure: bar.measure, total: bar.total, correct: bar.correct, wrong: bar.wrong });
    }
    if (steps !== total || successes !== correct) invalid();
  }
  if (data.run !== undefined) {
    const { points, best, single } = data.run ?? {};
    if (mode !== 'rhythm' || !between(points, 0, total * 100) || !between(best, 0, correct)
        || typeof single !== 'boolean' || (single && plan !== undefined)) invalid();
    entry.run = { points, best, single };
  }
  if (data.assistance !== undefined) {
    const level = data.assistance;
    // Only the first level uses the falling-note view. The final level
    // has no target lights. Top-note runs never represent a full pass.
    if (!between(level, 0, 3) || mode !== 'rhythm' || entry.run?.single
        || (level === 0) !== !!entry.run || hints !== (level < 3)) invalid();
    entry.assistance = level;
  }
  if (data.review !== undefined) {
    if (data.review !== true || mode === 'manual' || entry.run?.single) invalid();
    entry.review = true;
  }
  if (data.skills !== undefined) {
    if (mode === 'manual' || entry.run?.single || !Array.isArray(data.skills)
        || !between(data.skills.length, 1, skillKinds.length)) invalid();
    // A timed step can earn credit after a correction. A self-paced step
    // with any wrong key has already lost its first-try credit.
    const errorLimit = total - correct + (mode === 'rhythm'
      ? entry.bars.reduce((n, bar) => n + bar.wrong, 0) : 0);
    const seen = new Set();
    entry.skills = data.skills.map(item => {
      if (!item || !skillKinds.includes(item.kind) || seen.has(item.kind)
          || !between(item.total, 1, total) || !between(item.errors, 0, item.total)) invalid();
      const { kind, total: opportunities, errors, focus, from: first } = item;
      seen.add(kind);
      if ((kind === 'early' || kind === 'late' || kind.endsWith('Part')) && mode !== 'rhythm') invalid();
      if (hand !== 'both' && (kind === 'together' || kind.endsWith('Part') ||
          kind.startsWith(hand === 'left' ? 'right' : 'left'))) invalid();
      if (!errors) return { kind, total: opportunities, errors };
      const location = entry.bars.find(bar => bar.measure === focus);
      if (errors > errorLimit || !location?.total || (!location.wrong && location.correct === location.total)
          || !between(first, Math.max(from, focus - 1), focus) || !entry.bars.some(bar => bar.measure === first && bar.total)
          || (first !== focus && !kind.endsWith('Leap'))) invalid();
      return { kind, total: opportunities, errors, focus, from: first };
    });
  }
  if (plan !== undefined) {
    if (!plan || !validRange(plan) || !['left', 'right', 'both'].includes(plan.startHand) || !between(plan.focus, plan.from, plan.to)
        || !between(plan.stage, 0, 3) || !between(plan.streak, 0, 2)) invalid();
    const { from, to, hand, startHand, focus, stage, streak, bpm, mode } = plan;
    entry.plan = { from, to, hand, startHand, focus, stage, streak, bpm, mode };
  }
  return entry;
}

/** A checkpoint belongs to the whole log, never to a submitted attempt.
 * Store it on the oldest result so existing JSON and IndexedDB arrays work.
 * @param {any} data @returns {import('./engine/retention.js').Checkpoint} */
function readCheckpoint(data, oldest) {
  if (!data || !between(data.through, 1, oldest) || !Array.isArray(data.clocks)
      || !between(data.clocks.length, 1, CLOCK_LIMIT)) invalid();
  const seen = new Set();
  /** @type {import('./engine/retention.js').Clock[]} */
  const clocks = Array.from(data.clocks, row => {
    if (!Array.isArray(row) || row.length !== 8) invalid();
    const [measure, hand, solo, total, stage, days, at, bpm] = row;
    if (!count(measure) || !['left', 'right', 'both'].includes(hand)
        || !between(solo, 0, 1) || (solo && hand === 'both')
        || !between(total, 1, 10_000_000) || !between(stage, 0, intervals.length)
        || !between(days, 1, intervals[stage - 1] ?? 1)
        || !between(at, 1, data.through) || !between(bpm, 1, 10_000)) invalid();
    const id = measure + '/' + hand + '/' + solo;
    if (seen.has(id)) invalid();
    seen.add(id);
    return [measure, hand, solo, total, stage, days, at, bpm];
  });
  return { through: data.through, clocks };
}

/** @param {unknown} data @returns {Attempt[]} */
export function readHistory(data) {
  if (!Array.isArray(data) || data.length > HISTORY_LIMIT) throw new HistoryError('Could not read practice history.');
  const rounds = data.map(readAttempt);
  if (new Set(rounds.map(r => r.id)).size !== rounds.length ||
      rounds.reduce((n, round) => n + round.bars.length, 0) > BAR_LIMIT) invalid();
  rounds.sort((a, b) => b.at - a.at);
  const oldest = rounds.at(-1);
  for (const raw of data) {
    if (raw.checkpoint === undefined) continue;
    if (raw.id !== oldest.id) invalid();
    oldest.checkpoint = readCheckpoint(raw.checkpoint, oldest.at);
  }
  return rounds;
}

/** A retried request must not overwrite or count the same round twice. Keep
 * whole rounds, trimming the oldest first for unusually long scores.
 * @param {Attempt[]} history @param {Attempt} attempt @returns {Attempt[]} */
export function withAttempt(history, attempt) {
  const entry = readAttempt(attempt);
  const saved = history.at(-1)?.checkpoint;
  // A delayed retry before the summarized boundary cannot be replayed in order.
  if ((saved && entry.at < saved.through) || history.some(round => round.id === entry.id)) return history;
  const rounds = [entry, ...history];
  if (saved) {
    const { checkpoint: _, ...oldest } = rounds.at(-1);
    rounds[rounds.length - 1] = oldest;
  }
  rounds.sort((a, b) => b.at - a.at);
  let bars = 0;
  const cut = rounds.findIndex((r, i) => i >= HISTORY_LIMIT || (bars += r.bars.length) > BAR_LIMIT);
  const next = checkpoint(saved, cut < 0 ? [] : rounds.splice(cut));
  if (next) rounds[rounds.length - 1] = { ...rounds.at(-1), checkpoint: next };
  return rounds;
}
