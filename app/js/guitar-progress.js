// One format for browser migration, the local library and backups. Never
// accept audio, song titles, file contents or arbitrary localStorage keys.
import { lessons } from './music/guitar.js';
import { patterns, progressions } from './music/strum-drills.js';
import { challenges, pairFor, validWorkout } from './engine/guitar-progress.js';
import { validProfile } from './input/guitar-calibration.js';
import { readCorrections } from './input/guitar-feedback.js';

export class GuitarError extends Error {}
function check(ok) {
  if (!ok) throw new GuitarError('Could not read guitar progress. Check the saved data.');
}
const object = x => x && typeof x === 'object' && !Array.isArray(x);
const integer = (n, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const date = d => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d);
const pattern = id => patterns.some(p => p.id === id);
const lesson = id => lessons.some(l => l.id === id);
const time = n => integer(n, 8640000000000000);

function fields(value, names) {
  check(object(value) && Object.keys(value).every(key => names.includes(key)));
}

export function scoreKey(key) {
  const parts = key.split('/');
  const [version, group, rhythm, rounds, pace, mode] = parts;
  return parts.length === 6 && ((version === 'strum-run:v2' && mode === 'mic') ||
    (version === 'strum-run:v1' && mode === 'tap')) &&
    (progressions.some(p => p.id === group) || !!pairFor(group)) && pattern(rhythm) &&
    ['1', '2', '4', '2min'].includes(rounds) && /^(40|45|50|55|60|65|70)$/.test(pace);
}

function validateHistory(h) {
  fields(h, ['days', 'stars', 'runs', 'pairs', 'speeds', 'daily', 'updated']);
  check(Array.isArray(h.days) && h.days.length <= 3650 && h.days.every(date));
  check(object(h.stars) && object(h.pairs) && object(h.speeds) && object(h.updated));
  for (const [id, n] of Object.entries(h.stars)) check(challenges.some(c => c.id === id) && integer(n, 3));
  for (const [id, hits] of Object.entries(h.pairs)) check(pairFor(id) && typeof hits === 'string' && /^[01]{1,8}$/.test(hits));
  for (const [id, n] of Object.entries(h.speeds)) check(pairFor(id) && [40, 45, 50, 55, 60, 65, 70].includes(n));
  for (const [key, n] of Object.entries(h.updated)) {
    check(/^(pairs|speeds)\//.test(key) && pairFor(key.split('/')[1]) && key.split('/').length === 2 && time(n));
  }
  check(Array.isArray(h.runs) && h.runs.length <= 100);
  for (const run of h.runs) {
    fields(run, ['id', 'day', 'mode', 'pattern', 'bpm', 'seconds', 'total', 'clean', 'changes']);
    check(typeof run.id === 'string' && /^[a-f0-9-]{1,48}$/.test(run.id) && date(run.day) &&
      ['mic', 'tap'].includes(run.mode) && pattern(run.pattern) &&
      [run.bpm, run.seconds, run.total, run.clean, run.changes].every(n => Number.isFinite(n) && n >= 0 && n <= 100000) &&
      run.seconds > 0 && run.bpm > 0 && run.total > 0 && run.clean <= run.total);
  }
  if (h.daily !== null) {
    fields(h.daily, ['day', 'done', 'tasks']);
    check(date(h.daily.day) && validWorkout(h.daily, h.daily.day));
    h.daily.tasks.forEach((task, index) => {
      fields(task, ['title', 'group', 'pattern', 'bpm']);
      check(task.title === ['Warm up', 'Clean changes', 'Set the rhythm', 'Work the pattern', 'Put it together'][index]);
    });
  }
}

export function readGuitar(value = {}) {
  fields(value, ['course', 'history', 'scores', 'calibration', 'corrections']);
  const { course, history, scores, calibration, corrections } = value;
  if (course !== undefined) {
    fields(course, ['lesson', 'best', 'strummed', 'at']);
    check(lesson(course.lesson) && object(course.best) && time(course.at));
    for (const [id, n] of Object.entries(course.best)) check(lesson(id) && integer(n, 100));
    check(Array.isArray(course.strummed) && course.strummed.length <= lessons.length &&
      course.strummed.every(id => lessons.some(l => l.id === id && l.chord)));
  }
  if (history !== undefined) validateHistory(history);
  if (scores !== undefined) {
    check(object(scores));
    for (const [key, n] of Object.entries(scores)) check(scoreKey(key) && integer(n));
  }
  if (calibration !== undefined) {
    fields(calibration, ['at', 'value']);
    check(time(calibration.at));
    if (calibration.value !== null) {
      fields(calibration.value, ['down', 'up']);
      check(validProfile(calibration.value));
      for (const stroke of Object.values(calibration.value)) fields(stroke, ['gap', 'brightness']);
    }
  }
  if (corrections !== undefined) {
    fields(corrections, ['at', 'value']);
    check(time(corrections.at) && Array.isArray(corrections.value) &&
      readCorrections(corrections.value).length === corrections.value.length);
    for (const item of corrections.value) {
      fields(item, ['source', 'tones', 'chord', 'stroke', 'sweep']);
      if (item.sweep) fields(item.sweep, ['direction', 'gap', 'brightness']);
    }
  }
  return value;
}

const union = (a, b) => [...new Set([...a, ...b])];
const newer = (a, b) => a.at >= b.at ? a : b;
function best(a, b) {
  const merged = { ...a };
  for (const [key, n] of Object.entries(b)) merged[key] = Math.max(merged[key] ?? 0, Number(n));
  return merged;
}

function mergeHistory(a, b) {
  const h = structuredClone(a);
  h.days = union(a.days, b.days).sort().reverse().slice(0, 3650);
  h.stars = best(a.stars, b.stars);
  const known = new Set(a.runs.map(r => r.id));
  h.runs = [...b.runs.filter(r => !known.has(r.id)), ...a.runs]
    .sort((x, y) => y.day.localeCompare(x.day)).slice(0, 100);
  // Adaptive tempo may decrease. Compare only observations of the same pair.
  for (const field of ['pairs', 'speeds']) {
    for (const [id, value] of Object.entries(b[field])) {
      const key = field + '/' + id;
      if (a[field][id] === undefined || (a.updated[key] ?? 0) < (b.updated[key] ?? 0)) {
        h[field][id] = value;
        h.updated[key] = b.updated[key] ?? 0;
      }
    }
  }
  if (b.daily && (!a.daily || a.daily.day < b.daily.day)) h.daily = b.daily;
  else if (b.daily && a.daily?.day === b.daily.day) {
    const same = i => ['group', 'pattern', 'bpm'].every(k => a.daily.tasks[i][k] === b.daily.tasks[i][k]);
    h.daily.done = union(a.daily.done, b.daily.done.filter(same));
  }
  return h;
}

// Partial updates are retryable. Settings include explicit resets with a
// timestamp so migrating an older browser cannot undo a reset.
export function mergeGuitar(saved, change) {
  const next = { ...saved, ...readGuitar(change) };
  if (saved.course && change.course) {
    const a = saved.course, b = change.course;
    next.course = { ...newer(a, b), best: best(a.best, b.best), strummed: union(a.strummed, b.strummed) };
  }
  if (saved.history && change.history) next.history = mergeHistory(saved.history, change.history);
  if (saved.scores && change.scores) next.scores = best(saved.scores, change.scores);
  for (const key of ['calibration', 'corrections']) {
    if (saved[key] && change[key]) next[key] = newer(saved[key], change[key]);
  }
  return next;
}
