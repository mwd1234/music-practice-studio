// Calendar dates, not elapsed hours. A review stays on its intended local
// date through daylight-saving changes and travel across a clock change.
import { FIRST_KEY, LAST_KEY } from '../music/pitch.js';

/** @typedef {import('../music/song.js').Score} Score
 * @typedef {import('../engine/practice.js').PracticeHand} Hand
 * @typedef {import('../history.js').Attempt} Attempt
 * @typedef {{measure:number, hand:Hand, stage:number, due:number, last:number, bpm:number}} Review
 * @typedef {[measure:number, hand:Hand, solo:number, total:number, stage:number, days:number, at:number, bpm:number]} Clock
 * @typedef {{through:number, clocks:Clock[]}} Checkpoint
 * @typedef {Map<string, {review:Review, total:number, solo:number, at:number}>} Memory */
export const intervals = [1, 3, 7, 14, 14];
// At most five possible schedules for every measure in a 4,096-bar pass.
// Tuples keep even this extreme case within the shared library's 4 MB cap.
export const CLOCK_LIMIT = 5 * 4096;
export function calendarDay(time = Date.now()) {
  const d = new Date(time);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
}

/** Count attacks by hand. A rest or tied continuation creates no assignment.
 * @param {Score} score */
function parts(score) {
  const bars = score.measures.map(() => ({ left: 0, right: 0, both: 0 }));
  for (const step of score.steps) {
    const bar = bars[step.measure];
    for (const hand of new Set(step.notes.map(n => n.hand))) bar[hand]++;
    bar.both++;
  }
  for (const note of score.notes) {
    if (note.midi < FIRST_KEY || note.midi > LAST_KEY) {
      bars[note.measure][note.hand] = bars[note.measure].both = 0;
    }
  }
  return bars;
}

const key = (measure, hand, solo = 0) => measure + '/' + hand + '/' + solo;

/** Use the same progression for live practice and rounds leaving the log.
 * @param {Memory} memory @param {Attempt} r @param {Attempt['bars'][number]} b
 * @param {Hand} hand */
function remember(memory, r, b, hand, solo = 0) {
  const id = key(b.measure, hand, solo);
  const prior = memory.get(id);
  const old = prior?.total === b.total ? prior.review : undefined;
  const clean = b.correct === b.total && !b.wrong;
  if (!old && !clean) return; // No test until the measure has been learned.
  const day = calendarDay(r.at);
  const recall = !r.hints && (r.review || r.assistance === 3);
  let stage = old?.stage ?? 0, due = old?.due;
  if (!clean) {
    stage = 0;
    due = day + 1;
  } else if (!stage) {
    stage = 1;
    due = day + intervals[0];
  } else if (day >= due && old.last < day && recall) {
    stage = Math.min(intervals.length, stage + 1);
    due = day + intervals[stage - 1];
  } else if (day >= due) {
    // A warmed-up or assisted success can't prove independent recall.
    due = day + 1;
  }
  const review = { hand, measure: b.measure, stage, due, last: day, bpm: r.bpm };
  memory.set(id, { review, total: b.total, solo, at: r.at });
  if (hand === 'both' && clean) {
    memory.delete(key(b.measure, 'left'));
    memory.delete(key(b.measure, 'right'));
  }
}

/** Library writes have no score. Keep both interpretations of “both hands”
 * until the sheet tells us whether this measure actually uses both hands.
 * On one-staff measures, a full pass and practice of that hand share a clock.
 * @param {Checkpoint|undefined} saved @param {Attempt[]} rounds
 * @param {ReturnType<typeof parts>} [bars] */
function replay(saved, rounds, cutoff, bars) {
  /** @type {Memory} */
  const memory = new Map();
  for (const [measure, hand, solo, total, stage, days, at, bpm] of saved?.clocks ?? []) {
    if (at > cutoff) continue;
    const bar = bars?.[measure];
    if (bars && (!bar || bar[hand] !== total || Number(!bar.left || !bar.right) !== solo)) continue;
    const last = calendarDay(at);
    const review = { measure, hand, stage, due: last + days, last, bpm };
    memory.set(key(measure, hand, bars ? 0 : solo), { review, at, total, solo });
  }
  // Stored newest first. Reverse before a stable sort so equal timestamps
  // replay in insertion order, including across the checkpoint boundary.
  const full = rounds.filter(r => r.at <= cutoff && r.mode !== 'manual' && !r.run?.single
    && (!bars || r.to < bars.length)).reverse().sort((a, b) => a.at - b.at);
  for (const r of full) {
    for (const b of r.bars) {
      if (!b.total) continue;
      if (!bars) {
        remember(memory, r, b, r.hand);
        if (r.hand !== 'right') remember(memory, r, b, 'left', 1);
        if (r.hand !== 'left') remember(memory, r, b, 'right', 1);
        continue;
      }
      const bar = bars[b.measure];
      if (!bar || bar[r.hand] !== b.total) continue; // revised score
      const hand = r.hand !== 'both' ? r.hand : bar.left && bar.right ? 'both' : bar.left ? 'left' : 'right';
      remember(memory, r, b, hand);
    }
  }
  return memory;
}

/** @param {Checkpoint|undefined} saved @param {Attempt[]} trimmed
 * @returns {Checkpoint|undefined} */
export function checkpoint(saved, trimmed) {
  if (!trimmed.length) return saved;
  const through = trimmed[0].at;
  const entries = [...replay(saved, trimmed, through).values()];
  if (!entries.length) return;
  if (entries.length > CLOCK_LIMIT) {
    entries.sort((a, b) => b.at - a.at);
    entries.length = CLOCK_LIMIT;
  }
  return { through, clocks: entries.map(({ review: r, total, solo, at }) =>
    [r.measure, r.hand, solo, total, r.stage, r.due - r.last, at, r.bpm]) };
}

/** Each measure has a clock for each playable hand. A successful whole
 * performance supersedes older isolated practice of the same material.
 * @param {Score} score @param {Attempt[]} rounds
 * @param {number} [cutoff] Last practice timestamp to include, e.g. yesterday for a daily plan. */
export function retention(score, rounds, now = Date.now(), cutoff = now) {
  const today = calendarDay(now);
  const bars = parts(score);
  const memory = replay(rounds.at(-1)?.checkpoint, rounds, Math.min(now, cutoff), bars);

  let earned = 0, playable = 0;
  for (const [i, bar] of bars.entries()) {
    if (!bar.left && !bar.right) continue;
    playable++;
    const level = hand => memory.get(key(i, hand))?.review.stage ?? 0;
    const single = Math.max(level('left'), level('right'));
    earned += bar.left && bar.right ? Math.max(level('both'), single * 0.5) : single;
  }
  const scheduled = [...memory.values()].map(item => item.review)
    .sort((a, b) => a.due - b.due || a.stage - b.stage || a.measure - b.measure);
  const due = scheduled.filter(item => item.due <= today);
  const mastery = playable ? Math.floor(100 * earned / (playable * intervals.length)) : 0;
  return { mastery, playable, scheduled, due, next: scheduled[0] };
}
