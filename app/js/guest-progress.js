// Read an explicit selection of guest records without starting a lesson,
// migrating a cache, changing browser data or talking to a server.
import { readFifths } from './fifths-progress.js';
import { fifthsKey } from './account-key.js';
import { mergeGuitar, scoreKey } from './guitar-progress.js';
import { patterns } from './music/strum-drills.js';

export const guitarKeys = {
  course: 'guitar-practice:v1', history: 'guitar-history:v1',
  calibration: 'strum-run:calibration:v1', corrections: 'strum-run:corrections:v1',
};

// Very old runs predate UUIDs. Give them repeatable IDs so that retrying a
// partially completed copy never awards the same practice twice. Number
// identical runs oldest first because new rounds are prepended.
function legacyRuns(runs) {
  const seen = new Map();
  return [...runs].reverse().map(run => {
    if (run.id) return run;
    const fields = [patterns.findIndex(p => p.id === run.pattern), run.bpm,
      run.seconds, run.total, run.clean, run.changes];
    const prefix = run.day.replaceAll('-', '') + (run.mode === 'mic' ? 'a' : 'b')
      + fields.map(n => Math.floor(n).toString(16)).join('-');
    const count = (seen.get(prefix) || 0) + 1;
    seen.set(prefix, count);
    return { ...run, id: prefix + '-' + count };
  }).reverse();
}

/** @param {Pick<Storage, 'getItem'|'key'|'length'>} storage */
export function browserGuitar(storage, includeDevice = false) {
  let change = {};
  for (const [key, name] of Object.entries(guitarKeys)) {
    if (!includeDevice && key !== 'history' && key !== 'course') continue;
    try {
      const value = JSON.parse(storage.getItem(name));
      if (!value) continue;
      const entry = key === 'course' ? { ...value, at: 0 }
        : key === 'history' ? { ...value, updated: {}, runs: legacyRuns(value.runs) }
        : { value, at: 0 };
      change = mergeGuitar(change, { [key]: entry });
    } catch { /* Skip a damaged item and preserve other progress. */ }
  }
  for (let i = 0; i < storage.length; i++) {
    const name = storage.key(i);
    if (!name || !scoreKey(name)) continue;
    const points = Number(storage.getItem(name));
    if (Number.isSafeInteger(points) && points > 0) (change.scores ??= {})[name] = points;
  }
  return change;
}

/** @param {Pick<Storage, 'getItem'|'key'|'length'>} [storage]
 * @returns {{guitar?:object, fifths?:import('./fifths-progress.js').FifthsProgress}} */
export function guestProgress(storage) {
  const result = {};
  try {
    storage ??= localStorage;
    const guitar = browserGuitar(storage);
    if (Object.keys(guitar).length) result.guitar = guitar;
    const saved = storage.getItem(fifthsKey);
    if (saved) {
      const fifths = readFifths(JSON.parse(saved));
      if (fifths.completed.length || fifths.played?.length || fifths.best.some(n => n !== null)) result.fifths = fifths;
    }
  } catch { /* Browser storage may be blocked or the study record damaged. */ }
  return result;
}
