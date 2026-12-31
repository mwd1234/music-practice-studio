// Shared by Guitar 101, the hub and Strum Run. Static installations retain
// their original browser keys. Never scan or send unrelated browser values.
import { macBeta, paired } from './studio-mode.js';
import { sharedGuitar } from './library.js';
import { mergeGuitar, readGuitar, scoreKey } from './guitar-progress.js';
import { accountId } from './account.js';
import { accountKey } from './account-key.js';
import { browserGuitar, guitarKeys as keys } from './guest-progress.js';

const cacheKey = accountKey('guitar-library:v1', accountId);
// Guitar tone and stroke measurements are specific to this setup. They can
// still be shared by browsers using the same portable installation.
const browserOnly = key => !sharedGuitar || (accountId && (key === 'calibration' || key === 'corrections'));
const browserKey = key => accountKey(keys[key] ?? key, accountId);
let progress = {}, pending = {}, sending = false, inFlight = {};

function syncRecord(data = {}) {
  if (!accountId) return readGuitar(data);
  // Even an older retry cache must not send device measurements.
  const { calibration, corrections, ...study } = data;
  return readGuitar(study);
}

function status(text) {
  for (const label of document.querySelectorAll('[data-guitar-storage]')) {
    label.textContent = accountId && label.closest('#calPrivacy') ? 'Calibration stays in this browser.' : text;
  }
}

function changeFor(key, value) {
  const old = progress[key];
  const at = Math.max(Date.now(), (old?.at || 0) + 1);
  if (key === 'course') return { course: { ...value, at: old?.lesson === value.lesson ? old.at : at } };
  if (key === 'history') {
    const updated = { ...old?.updated };
    for (const field of ['pairs', 'speeds']) {
      for (const [pair, n] of Object.entries(value[field])) {
        const key = field + '/' + pair;
        // Always later than the saved result, even if another device's clock runs fast.
        if (old?.[field]?.[pair] !== n) updated[key] = Math.max(at, (updated[key] || 0) + 1);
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
        progress = mergeGuitar(syncRecord(saved), pending);
      } catch {
        inFlight = {};
        pending = mergeGuitar(update, pending);
        const retry = accountId ? 'Saved in this browser. Reopen Guitar to sync to your account.'
          : macBeta ? 'Library unavailable. Reopen Guitar to retry saving progress.'
          : 'Sharing unavailable. Saved in this browser. Reopen Guitar to retry.';
        status(cache() ? retry
          : 'Saving unavailable. Changes last until you leave this page.');
        return;
      }
      inFlight = {};
      cache();
    } while (Object.keys(pending).length);
    status(accountId ? 'Progress is synced to your account.' : paired ? 'Progress is saved on your laptop.'
      : macBeta ? 'Progress is saved in the Mac beta library.' : 'Progress is shared across browsers on this computer.');
  } finally { sending = false; }
}

function loadBrowserProgress() {
  try {
    const saved = JSON.parse(localStorage.getItem(cacheKey));
    if (saved) {
      progress = syncRecord(saved.progress);
      pending = syncRecord(saved.pending);
    } else if (!accountId) {
      progress = pending = browserGuitar(localStorage, true);
      cache();
    }
  } catch { /* The library works even if browser storage is blocked. */ }
  window.addEventListener('storage', event => {
    if (event.key !== cacheKey || !event.newValue) return;
    try {
      const other = JSON.parse(event.newValue);
      progress = mergeGuitar(progress, syncRecord(other.progress));
      // This tab writes the same cache. Keep what the other one is still waiting to send.
      pending = mergeGuitar(pending, syncRecord(other.pending));
    } catch { /* Ignore a malformed cache. */ }
  });
}

// The Back button can bring back a page exactly as it was, with older progress in memory.
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
if (sharedGuitar) {
  if (!paired) loadBrowserProgress();
  await sync();
} else {
  try {
    localStorage.getItem(keys.course);
    status(macBeta ? 'Progress is saved in this app.' : 'Progress is saved in this browser.');
  } catch { status('Saving unavailable. Changes last until you leave this page.'); }
}

// Another tab may have finished lessons since this one opened. Keep those too.
function addToCourse(value) {
  try {
    const { course } = browserGuitar(localStorage);
    if (!course) return value;
    const { lesson, best, strummed } = mergeGuitar({ course }, { course: { ...value, at: course.at + 1 } }).course;
    return { lesson, best, strummed };
  } catch { return value; }
}

export function getGuitar(key) {
  if (browserOnly(key)) return JSON.parse(localStorage.getItem(browserKey(key)));
  if (key === 'course' || key === 'history') return structuredClone(progress[key]);
  if (scoreKey(key)) return progress.scores?.[key];
  return progress[key]?.value;
}

export function setGuitar(key, value) {
  const reset = value === null || (key === 'corrections' && !value.length);
  if (browserOnly(key)) {
    if (reset) localStorage.removeItem(browserKey(key));
    else localStorage.setItem(browserKey(key), JSON.stringify(key === 'course' ? addToCourse(value) : value));
    return;
  }
  const change = changeFor(key, value);
  progress = mergeGuitar(progress, change);
  pending = mergeGuitar(pending, change);
  if (reset && !paired && !accountId) {
    try { localStorage.removeItem(keys[key]); } catch { /* Older browser copy. */ }
  }
  cache();
  status('Saving guitar progress…');
  void sync();
}
