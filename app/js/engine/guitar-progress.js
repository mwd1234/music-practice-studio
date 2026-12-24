// Calendar days use the player's clock. Stepping by date (not milliseconds)
// keeps a practice streak intact through daylight-saving changes.
import { lessons } from '../music/guitar.js';
import { patterns, progressions } from '../music/strum-drills.js';

export function localDay(date = new Date(), offset = 0) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

export function streak(days, date = new Date()) {
  const active = new Set(days);
  const start = active.has(localDay(date)) ? 0 : -1;
  let count = 0;
  while (active.has(localDay(date, start - count))) count++;
  return count;
}

const chords = lessons.flatMap(l => l.chord ? [l.chord] : []);
export function pairFor(id) {
  const pair = id?.split('-');
  if (pair?.length === 2 && pair[0] !== pair[1] && pair.every(c => chords.includes(c))) return pair;
}

export const challenges = [
  { id: 'pulse', title: 'Find the pulse', group: 'g-c-d', pattern: 'basic', bpm: 40, cue: 'Land a downstroke on each click.' },
  { id: 'lift', title: 'Catch the offbeat', group: 'd-g-a', pattern: 'lift', bpm: 45, cue: 'Brush up after beats 2 and 4.' },
  { id: 'change', title: 'Stick the landing', group: 'a-d-e', pattern: 'basic', bpm: 50, cue: 'Land every change on beat one.', mic: true },
  { id: 'four', title: 'Four shapes', group: 'g-d-em-c', pattern: 'lift', bpm: 55, cue: 'Finish each upstroke as you change shape.', mic: true },
  { id: 'eighths', title: 'Keep it moving', group: 'em-c-g-d', pattern: 'alternate', bpm: 60, cue: 'Strum on the clicks and between them.', mic: true },
  { id: 'skip', title: 'Leave a little space', group: 'c-g-am-em', pattern: 'skip', bpm: 70, cue: 'Miss the strings on beat three.', mic: true },
];

export const starsFor = accuracy => accuracy >= .95 ? 3 : accuracy >= .85 ? 2 : accuracy >= .7 ? 1 : 0;
export const unlocked = (stars, i) => challenges.slice(0, i).every(c => stars[c.id] > 0);
export const starCount = stars => challenges.reduce((n, c) => n + (stars[c.id] || 0), 0);
export const level = stars => 1 + Math.floor(starCount(stars) / 3);

// Count a change at the first stroke of a new shape. Continuing the same
// chord across a bar line doesn't count as a change, even in a song.
export function switches(steps, results, clean = 'onTime') {
  const changes = [];
  for (let i = 1; i < steps.length; i++) {
    const from = steps[i - 1].chord, to = steps[i].chord;
    if (from !== to) changes.push({ pair: from + '-' + to, hit: results[i] === clean });
  }
  return changes;
}

// Keep only recent evidence for each direction so old misses can age out.
export function trackChanges(history, changes) {
  for (const { pair, hit } of changes) {
    history[pair] = ((history[pair] || '') + (hit ? '1' : '0')).slice(-8);
  }
}

export function rankedPairs(history) {
  return Object.entries(history).map(([id, hits]) => {
    const clean = hits.replaceAll('0', '').length;
    return { id, clean, total: hits.length, accuracy: clean / hits.length };
  }).sort((a, b) => a.accuracy - b.accuracy || b.total - a.total);
}

export function focusFor(data, requested = '') {
  const group = pairFor(requested) ? requested : rankedPairs(data.pairs)[0]?.id ?? 'Am-C';
  const key = pairFor(group).sort().join('-');
  return { group, key, pattern: 'basic', bpm: data.speeds[key] || 40 };
}

export function nextSpeed(bpm, changes) {
  return Math.max(40, Math.min(70, bpm + (changes.filter(c => c.hit).length >= 3 ? 5 : -5)));
}

export function metrics(runs) {
  const sum = key => runs.reduce((n, r) => n + r[key], 0);
  const seconds = sum('seconds');
  return {
    count: runs.length,
    accuracy: runs.length ? Math.round(100 * sum('clean') / sum('total')) : null,
    rate: seconds ? (60 * sum('changes') / seconds).toFixed(1) : null,
    best: Math.max(0, ...runs.filter(r => r.clean / r.total >= .85).map(r => r.bpm)),
  };
}

// Five two-minute blocks. Tempos are multiples of ten, so each block
// ends on the last beat of a complete bar even when the group repeats.
export function workout(data, day) {
  const pair = focusFor(data);
  const recent = data.runs.filter(r => r.mode === 'mic').slice(0, 12);
  const pace = Math.max(40, Math.min(70, Math.floor(metrics(recent).best / 10) * 10));
  const trouble = patterns.map(({ id }) => {
    const runs = recent.filter(r => r.pattern === id);
    return { id, accuracy: metrics(runs).accuracy };
  }).filter(p => p.accuracy !== null).sort((a, b) => a.accuracy - b.accuracy)[0];
  const pattern = trouble && trouble.id !== 'basic' && trouble.accuracy < 85 ? trouble.id : pace < 60 ? 'lift' : 'alternate';
  const groups = progressions.filter(p => pairFor(pair.group).every(c => p.chords.includes(c)));
  const pool = groups.length ? groups : progressions;
  const group = pool[Number(day.slice(-2)) % pool.length].id;
  const slow = Math.max(40, pace - 10);
  return { day, done: [], tasks: [
    { title: 'Warm up', group: pair.key === 'E-Em' ? 'Am-C' : 'Em-E', pattern: 'basic', bpm: slow },
    { title: 'Clean changes', group: pair.group, pattern: 'basic', bpm: Math.floor(pair.bpm / 10) * 10 },
    { title: 'Set the rhythm', group, pattern: 'basic', bpm: pace },
    { title: 'Work the pattern', group: pair.group, pattern, bpm: slow },
    { title: 'Put it together', group, pattern, bpm: pace },
  ] };
}

export function validWorkout(plan, day) {
  return plan?.day === day && Array.isArray(plan.done) && new Set(plan.done).size === plan.done.length &&
    plan.done.every(i => Number.isInteger(i) && i >= 0 && i < 5) &&
    Array.isArray(plan.tasks) && plan.tasks.length === 5 && plan.tasks.every(t =>
      typeof t?.title === 'string' && typeof t.group === 'string' && (pairFor(t.group) || progressions.some(p => p.id === t.group)) &&
      patterns.some(p => p.id === t.pattern) && [40, 50, 60, 70].includes(t.bpm));
}
