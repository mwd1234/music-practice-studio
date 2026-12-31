// Choose the material from earlier days. Today's rounds can move the player
// through the plan without changing the assignment underneath them.
import { FIRST_KEY, LAST_KEY } from '../music/pitch.js';
import { focusFor, passage, playable, practiceTempo } from './adaptive.js';
import { calendarDay, retention } from './retention.js';
import { weaknesses } from './weakness.js';

/** @typedef {import('../music/song.js').Score} Score
 * @typedef {import('../music/song.js').Hand} Side
 * @typedef {import('../history.js').Attempt} Attempt
 * @typedef {import('../history.js').Plan} Plan
 * @typedef {'warm'|'clean'|'link'|'both'|'phrase'|'time'|'recall'} Goal
 * @typedef {{goal:Goal, minutes:number, plan:Plan, count:number, target:number}} Activity
 */

// A single out-of-range note can make a whole hand unplayable. Still support
// the other hand, and don't start in a rest or on the continuation of a tie.
/** @param {Score} score */
function playableBars(score) {
  const bars = score.measures.map(() => ({ left: 0, right: 0 }));
  for (const { measure, hand, midi } of score.notes) {
    const bar = bars[measure];
    if (midi < FIRST_KEY || midi > LAST_KEY) bar[hand] = -1;
    else if (bar[hand] !== -1) bar[hand]++;
  }
  return bars;
}

/** Look back over the last two days of practice.
 * @param {Attempt[]} earlier Newest first */
function lately(earlier) {
  /** @type {Map<number, number>} */
  const first = new Map();
  for (const a of earlier) for (const b of a.bars) first.set(b.measure, a.at);
  for (const [measure, , , , , , at] of earlier.at(-1)?.checkpoint?.clocks ?? []) first.set(measure, at);
  /** @type {Map<number, {counts: Map<number, number>, fresh: boolean}>} */
  const days = new Map();
  for (const a of earlier) {
    if (!a.bars.length) continue;
    const key = calendarDay(a.at);
    if (!days.has(key)) {
      if (days.size === 2) break;
      days.set(key, { counts: new Map(), fresh: false });
    }
    const day = days.get(key);
    for (const { measure } of a.bars) {
      day.counts.set(measure, (day.counts.get(measure) ?? 0) + 1);
      if (first.get(measure) === a.at) day.fresh = true;
    }
  }
  const [last, previous] = [...days.values()];
  if (!previous) return { seen: first, stalled: false, repeated: -1 };
  // The day's focus is part of every task, so it is the measure played most often.
  const main = ({ counts }) => [...counts].sort((a, b) => b[1] - a[1])[0][0];
  return { seen: first, stalled: !last.fresh && !previous.fresh, repeated: main(last) === main(previous) ? main(last) : -1 };
}

/** @param {ReturnType<typeof playableBars>} bars @param {Attempt[]} earlier
 * @param {ReturnType<typeof lately>} recent */
function choose(bars, earlier, { seen, stalled, repeated }) {
  const usable = (i, hand) => hand === 'both'
    ? bars[i]?.right > 0 || bars[i]?.left > 0 : bars[i]?.[hand] > 0;
  const previous = earlier[0]?.plan;
  if (previous && previous.stage < 3 && usable(previous.focus, previous.startHand)) {
    return { focus: previous.focus, preferred: previous.startHand, reason: 'resume' };
  }
  // Introduce new measures in score order. After two days without one, don't let
  // a stubborn difficulty hold up the rest of the piece. It comes back tomorrow.
  const visited = new Map(seen);
  for (const a of [...earlier].reverse()) {
    for (const b of a.bars) visited.set(b.measure, a.at);
    if (a.mode === 'manual' && a.plan && !visited.has(a.plan.focus)) visited.set(a.plan.focus, a.at);
  }
  const unseen = [...bars.keys()].find(i => usable(i, 'both') && !visited.has(i));
  if (stalled && unseen !== undefined) return { focus: unseen, reason: 'new' };
  // Keep difficulties hand-specific. A clean pass retires older misses.
  for (const hand of new Set(earlier.slice(0, 24).map(a => a.hand))) {
    const focus = focusFor(earlier, { from: 0, to: bars.length - 1 }, hand);
    if (!usable(focus, hand) || focus === repeated) continue;
    const latest = earlier.filter(a => a.hand === hand)
      .find(a => a.bars.some(b => b.measure === focus))?.bars.find(b => b.measure === focus);
    if (latest && (latest.wrong || latest.correct < latest.total)) {
      return { focus, preferred: hand, reason: 'review' };
    }
  }
  if (unseen !== undefined) return { focus: unseen, reason: earlier.length ? 'new' : 'start' };
  // Then revisit the least recent one.
  let focus = -1;
  for (const i of bars.keys()) {
    if (usable(i, 'both') && (focus === -1 || visited.get(i) < visited.get(focus))) focus = i;
  }
  return { focus, reason: 'revisit' };
}

/** @param {Activity} task @param {Attempt} a */
function matches(task, a) {
  if (task.count === task.target) return false;
  const { from, to, hand } = passage(task.plan);
  if (task.goal === 'recall') return a.review && a.from === from && a.to === to && a.hand === hand;
  if (a.review) return false;
  if (a.from > from || a.to < to || (a.hand !== 'both' && a.hand !== hand)) return false;
  if (task.goal === 'time') {
    // A missed or unattended timed pass must not complete the plan.
    return a.mode === 'rhythm' && a.bars.some(b => b.measure === task.plan.focus && b.correct > 0);
  }
  if (a.mode === 'rhythm') return false;
  if (a.mode === 'manual') return task.goal !== 'clean' || a.rating === 'clean';
  const played = a.bars.filter(b => b.measure >= from && b.measure <= to);
  return played.length === to - from + 1 && (task.goal !== 'clean' || played.every(b => b.correct === b.total && !b.wrong));
}

/** @param {Score} score @param {import('./retention.js').Review} review @returns {Activity} */
export function reviewTask(score, { measure, hand, bpm }) {
  return { goal: 'recall', count: 0, target: 1, minutes: 1, plan: {
    from: measure, to: measure, hand, startHand: hand, focus: measure,
    mode: 'learn', stage: 0, streak: 0, bpm: practiceTempo(score, bpm),
  } };
}

/** Rounds arrive newest first. Use calendar boundaries in the player's time
 * zone so daylight saving changes don't move the next plan by an hour.
 * @param {Score} score @param {Attempt[]} rounds
 */
export function dailyPlan(score, rounds, minutes = 15, now = Date.now()) {
  const day = new Date(now);
  const start = day.setHours(0, 0, 0, 0);
  const end = day.setDate(day.getDate() + 1);
  const full = rounds.filter(a => a.at <= now && !a.run?.single && a.to < score.measures.length);
  const earlier = full.filter(a => a.at < start);
  const today = full.filter(a => a.at >= start && a.at < end);
  const seconds = today.reduce((n, a) => n + a.seconds, 0);
  const bars = playableBars(score);
  const recent = lately(earlier);
  const usual = choose(bars, earlier, recent);
  const moveOn = usual.reason === 'resume' || (recent.stalled && usual.reason === 'new');
  const insight = moveOn ? undefined : weaknesses([{ id: score.song.id, rounds: earlier }], start - 1)
    .find(w => w.focus !== recent.repeated && playable(score, w, w.hand));
  const { focus, preferred, reason } = insight
    ? { focus: insight.focus, preferred: insight.hand, reason: 'coach' } : usual;
  /** @type {Activity[]} */
  const tasks = [];
  if (focus < 0) return { tasks, reason, focus, completed: 0, seconds, insight };

  /** @type {Side} */
  const side = preferred === 'left' || preferred === 'right' ? preferred : bars[focus].right > 0 ? 'right' : 'left';
  const other = side === 'right' ? 'left' : 'right';
  const short = minutes === 5, long = minutes === 30;
  const first = bars[focus - 1]?.[side] > 0 ? focus - 1 : focus;
  const last = bars[focus + 1]?.[side] > 0 ? focus + 1 : focus;
  // Longer sessions leave room for a four-measure phrase. Only add bars
  // with playable attacks, including a hand change in simple studies.
  let from = first, to = last;
  const canExtend = b => b?.left >= 0 && b.right >= 0 && b.left + b.right > 0;
  if (long && bars.slice(from, to + 1).every(canExtend)) {
    while (to - from < 3 && canExtend(bars[to + 1])) to++;
    while (to - from < 3 && canExtend(bars[from - 1])) from--;
  }
  const phrase = bars.slice(from, to + 1);
  const together = minutes === 30 && phrase.some(b => b[other] > 0) && phrase.every(b => b[other] >= 0);
  const timed = earlier.find(a => a.mode === 'rhythm' && a.hand === side && a.from <= focus && a.to >= focus);
  // Slow down after a difficult round, but not day after day below half the written tempo.
  const slower = tempo => Math.max(tempo - 5, Math.min(tempo, score.bpm / 2));
  const bpm = practiceTempo(score, insight ? slower(insight.bpm + 5)
    : !timed ? score.bpm * 0.7 : timed.hardest === null ? timed.bpm + 5 : slower(timed.bpm));
  /** @param {Goal} goal */
  function add(goal, duration, stage = 0, target = 1) {
    const mode = goal === 'time' ? 'rhythm' : 'learn';
    const range = stage === 1 ? { from: first, to: last } : { from, to };
    tasks.push({ goal, minutes: duration, target, count: 0,
      plan: { ...range, focus, hand: together ? 'both' : side, startHand: side, mode, stage, streak: 0, bpm } });
  }
  const link = !short && first !== last;
  const warm = short ? 1 : long ? 4 : 2;
  const finish = short ? 2 : long ? 7 : 4;
  const connect = link ? long ? 7 : 5 : 0;
  const combine = together || from !== first || to !== last ? 6 : 0;
  // Spend the first minutes on spaced recall before any demonstration.
  // Base the queue on yesterday so the list stays put as checks finish.
  const reviews = retention(score, rounds, now, start - 1).due.slice(0, warm);
  for (const review of reviews) tasks.push(reviewTask(score, review));
  if (reviews.length < warm) add('warm', warm - reviews.length);
  add('clean', minutes - warm - finish - connect - combine, 0, short ? 1 : 2);
  if (insight && insight.mode === 'learn') {
    const task = tasks.at(-1);
    Object.assign(task.plan, { from: insight.from, to: insight.to, hand: insight.hand,
      startHand: insight.hand, stage: 2 });
  }
  if (link) add('link', connect, 1, long ? 2 : 1);
  if (combine) add(together ? 'both' : 'phrase', combine, 2);
  add('time', finish, 0, long ? 2 : 1);
  if (insight?.mode === 'rhythm') Object.assign(tasks.at(-1).plan, { hand: insight.hand, startHand: insight.hand });

  // Credit each round once. A deliberate phrase pass takes priority over an
  // isolated bar within that phrase, even if the player went out of order.
  for (const a of today.reverse()) {
    const options = tasks.filter(t => matches(t, a));
    const task = options.sort((x, y) => y.plan.stage - x.plan.stage)[0];
    if (task) task.count++;
  }
  const completed = tasks.filter(t => t.count === t.target).length;
  return { tasks, reason, focus, completed, seconds, insight };
}
