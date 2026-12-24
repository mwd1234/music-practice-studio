// Shared by Guitar 101, the hub and Strum Run. Static installations retain
// their original browser keys. Never scan or send unrelated browser values.
import { macBeta, paired } from './studio-mode.js';
import { sharedGuitar } from './library.js';
import { mergeGuitar, readGuitar, scoreKey } from './guitar-progress.js';

const keys = {
  course: 'guitar-practice:v1', history: 'guitar-history:v1',
  calibration: 'strum-run:calibration:v1', corrections: 'strum-run:corrections:v1',
};
const cacheKey = 'guitar-library:v1';
let progress = {}, pending = {}, sending = false, inFlight = {};

function status(text) {
  for (const label of document.querySelectorAll('[data-guitar-storage]')) label.textContent = text;
}

function changeFor(key, value, migrating = false) {
  const old = progress[key];
  const at = migrating ? 0 : Math.max(Date.now(), (old?.at || 0) + 1);
  if (key === 'course') return { course: { ...value, at: old?.lesson === value.lesson ? old.at : at } };
  if (key === 'history') {
    const updated = { ...old?.updated };
    for (const field of ['pairs', 'speeds']) {
      for (const [pair, n] of Object.entries(value[field])) {
        if (old?.[field]?.[pair] !== n) updated[field + '/' + pair] = at;
      }
    }
    // Legacy history had no identifiers. Mint each one once and cache it
    // with the pending write so a retry never counts a run twice.
    const runs = value.runs.map(run => ({ ...run, id: run.id || crypto.randomUUID() }));
    return { history: { ...value, updated, runs } };
  }
  if (scoreKey(key)) return { scores: { [key]: value } };
  return { [key]: { value, at } };
}

function migrate() {
  let change = {};
  for (const [key, name] of Object.entries(keys)) {
    try {
      const value = JSON.parse(localStorage.getItem(name));
      if (value) change = mergeGuitar(change, changeFor(key, value, true));
    } catch { /* A damaged calibration must not hide course progress. */ }
  }
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i);
    if (!name || !scoreKey(name)) continue;
    const points = Number(localStorage.getItem(name));
    if (Number.isSafeInteger(points) && points > 0) (change.scores ??= {})[name] = points;
  }
  return change;
}

function cache() {
  // A temporary tunnel address may be reused with a different library.
  if (paired) return false;
  try {
    // A page close can interrupt a request while the next change is queued.
    // Cache both until the server acknowledges the first one.
    localStorage.setItem(cacheKey, JSON.stringify({ progress, pending: mergeGuitar(inFlight, pending) }));
    return true;
  } catch { return false; }
}

async function sync() {
  if (sending) return;
  sending = true;
  try {
    do {
      const update = inFlight = pending;
      pending = {};
      try {
        const saved = await sharedGuitar(Object.keys(update).length ? update : undefined);
        progress = mergeGuitar(readGuitar(saved), pending);
      } catch {
        inFlight = {};
        pending = mergeGuitar(update, pending);
        const retry = macBeta ? 'Library unavailable. Reopen Guitar to retry saving progress.'
          : 'Sharing unavailable. Saved in this browser. Reopen Guitar to retry.';
        status(cache() ? retry
          : 'Saving unavailable. Changes last until you leave this page.');
        return;
      }
      inFlight = {};
      cache();
    } while (Object.keys(pending).length);
    status(paired ? 'Progress is saved on your laptop.'
      : macBeta ? 'Progress is saved in the Mac beta library.' : 'Progress is shared across browsers on this computer.');
  } finally { sending = false; }
}

function loadBrowserProgress() {
  try {
    const saved = JSON.parse(localStorage.getItem(cacheKey));
    if (saved) {
      progress = readGuitar(saved.progress);
      pending = readGuitar(saved.pending);
    } else {
      progress = pending = migrate();
      cache();
    }
  } catch { /* The library works even if browser storage is blocked. */ }
  window.addEventListener('storage', event => {
    if (event.key !== cacheKey || !event.newValue) return;
    try { progress = mergeGuitar(progress, JSON.parse(event.newValue).progress); }
    catch { /* Ignore a malformed cache. */ }
  });
}

if (sharedGuitar) {
  if (!paired) loadBrowserProgress();
  await sync();
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
} else {
  try {
    localStorage.getItem(keys.course);
    status(macBeta ? 'Progress is saved in this app.' : 'Progress is saved in this browser.');
  } catch { status('Saving unavailable. Changes last until you leave this page.'); }
}

export function getGuitar(key) {
  if (!sharedGuitar) return JSON.parse(localStorage.getItem(keys[key] ?? key));
  if (key === 'course' || key === 'history') return structuredClone(progress[key]);
  if (scoreKey(key)) return progress.scores?.[key];
  return progress[key]?.value;
}

export function setGuitar(key, value) {
  const reset = value === null || (key === 'corrections' && !value.length);
  if (!sharedGuitar) {
    if (reset) localStorage.removeItem(keys[key]);
    else localStorage.setItem(keys[key] ?? key, JSON.stringify(value));
    return;
  }
  const change = changeFor(key, value);
  progress = mergeGuitar(progress, change);
  pending = mergeGuitar(pending, change);
  if (reset && !paired) {
    try { localStorage.removeItem(keys[key]); } catch { /* Older browser copy. */ }
  }
  cache();
  status('Saving guitar progress…');
  void sync();
}
