// Per-player cache. Keep a just-finished round available while the library
// commits it, even if the player closes the result or switches pieces.
import { macBeta, savedHere } from './studio-mode.js';
import * as library from './library.js';
import { withAttempt } from './history.js';

/** @typedef {import('./history.js').Attempt} Attempt */
export function createPracticeLog() {
  const cache = new Map();
  function log(id) {
    if (!cache.has(id)) cache.set(id, {
      rounds: [], pending: Promise.resolve(), failed: [], version: 0, unavailable: false,
    });
    return cache.get(id);
  }

  /** @param {string} id @returns {Attempt[]} */
  const recent = id => log(id).rounds;
  const temporary = id => id.startsWith('session:');
  const limited = id => temporary(id) || log(id).unavailable || !!log(id).failed.length;
  function location(id) {
    const store = log(id);
    if (temporary(id)) return 'This session only';
    if (library.synced && library.pending(id).length) return 'Rounds waiting to sync. Reconnect and reopen History to retry.';
    if (store.failed.length) return macBeta ? 'Some rounds will only last for this session.' : 'Some rounds could only be kept in this tab.';
    if (store.unavailable) return macBeta ? 'History unavailable. Showing this session’s rounds.' : 'History unavailable. Showing rounds already in this tab.';
    return library.synced ? 'Saved to your account' : library.shared() ? savedHere : macBeta ? 'This session' : 'This browser';
  }

  async function refresh(id) {
    if (temporary(id)) return;
    const store = log(id), version = ++store.version;
    await store.pending;
    if (version !== store.version) return;
    try {
      // Oldest first. If one still can't be saved, stop and show what there is.
      for (const attempt of [...store.failed].reverse()) {
        try { await library.addAttempt(id, attempt); } catch { break; }
        store.failed = store.failed.filter(round => round.id !== attempt.id);
      }
      if (version !== store.version) return;
      const rounds = await library.listHistory(id);
      if (version !== store.version) return;
      store.rounds = store.failed.reduce(withAttempt, rounds);
      store.unavailable = false;
    } catch {
      if (version === store.version) store.unavailable = true;
    }
  }

  /** @param {string} id @param {Omit<Attempt, 'id'|'at'>} data */
  function record(id, data) {
    const store = log(id);
    const attempt = { ...data, at: Date.now(), id: library.newId() };
    store.version++;
    try { store.rounds = withAttempt(store.rounds, attempt); }
    catch { store.unavailable = true; return; }
    if (temporary(id)) return;
    library.stageRound(id, attempt);
    store.pending = store.pending.then(() => library.addAttempt(id, attempt)).catch(() => {
      store.failed = withAttempt(store.failed, attempt);
    });
  }

  async function clear(id) {
    const store = log(id);
    store.version++;
    await store.pending;
    if (!temporary(id)) await library.clearHistory(id);
    cache.delete(id);
  }

  return { recent, record, location, limited, refresh, clear, forget: id => cache.delete(id) };
}
