import { getGuitar, setGuitar } from './guitar-store.js';
import { localDay, challenges, pairFor, trackChanges, validWorkout, workout } from './engine/guitar-progress.js';
import { patterns } from './music/strum-drills.js';

export function historyData() {
  const data = { days: [], stars: {}, speeds: {}, pairs: {}, runs: [], daily: null };
  try {
    const saved = getGuitar('history');
    if (Array.isArray(saved?.days)) data.days = saved.days.filter(d => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d));
    for (const { id } of challenges) {
      const stars = saved?.stars?.[id];
      if ([1, 2, 3].includes(stars)) data.stars[id] = stars;
    }
    for (const [pair, value] of Object.entries(saved?.pairs ?? {})) {
      if (pairFor(pair) && typeof value === 'string' && /^[01]{1,8}$/.test(value)) data.pairs[pair] = value;
    }
    for (const [pair, value] of Object.entries(saved?.speeds ?? {})) {
      if (pairFor(pair) && [40, 45, 50, 55, 60, 65, 70].includes(Number(value))) data.speeds[pair] = Number(value);
    }
    if (Array.isArray(saved?.runs)) data.runs = saved.runs.filter(r =>
      ['mic', 'tap'].includes(r?.mode) && typeof r.day === 'string' && patterns.some(p => p.id === r.pattern) &&
      [r.bpm, r.seconds, r.total, r.clean, r.changes].every(n => Number.isFinite(n) && n >= 0) &&
      r.seconds > 0 && r.total > 0 && r.clean <= r.total).slice(0, 100);
    if (validWorkout(saved?.daily, localDay())) data.daily = saved.daily;
  } catch { /* A blocked store still allows practice. */ }
  return data;
}

export function saveHistory(data) {
  try { setGuitar('history', data); return true; }
  catch { return false; }
}

export function today(data) {
  data.daily ??= workout(data, localDay());
  return data.daily;
}

export function markPracticeDay(data = historyData()) {
  data.days = [...new Set([localDay(), ...data.days])];
  return saveHistory(data);
}

export function recordRun(data, { mode, bpm, seconds, pattern, clean, total, changes }) {
  if (mode === 'mic') trackChanges(data.pairs, changes);
  if (mode !== 'follow') {
    data.runs.unshift({ id: crypto.randomUUID(), day: localDay(), mode, bpm, seconds, pattern, clean, total,
      changes: mode === 'mic' ? changes.filter(c => c.hit).length : 0 });
    data.runs.length = Math.min(data.runs.length, 100);
  }
  return markPracticeDay(data);
}
