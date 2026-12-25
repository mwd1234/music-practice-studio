// One small account-scoped key per unsent practice round. A tab can be
// closed after the last note, before the server acknowledges the save.
import { accountKey } from './account-key.js';
import { readAttempt } from './history.js';

/** @param {string|null} owner @param {() => Omit<Storage,'clear'>} [storage] */
export function pendingRounds(owner, storage = () => localStorage) {
  const prefix = accountKey('pending.round.', owner);
  function drop(id) {
    try { storage().removeItem(prefix + id); } catch { /* Retry is idempotent. */ }
  }
  function stage(piece, attempt) {
    if (!owner || piece.startsWith('session:')) return false;
    try {
      const data = readAttempt(attempt);
      storage().setItem(prefix + data.id, JSON.stringify({ piece, attempt: data }));
      return true;
    } catch { return false; }
  }
  function list(piece = undefined) {
    const result = [];
    if (!owner) return result;
    try {
      const store = storage();
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (!key?.startsWith(prefix)) continue;
        try {
          const data = JSON.parse(store.getItem(key));
          if (typeof data?.piece !== 'string' || (piece && data.piece !== piece)) continue;
          const attempt = readAttempt(data.attempt);
          if (key === prefix + attempt.id) result.push({ piece: data.piece, attempt });
        } catch { /* Ignore a damaged entry and continue with the others. */ }
      }
    } catch { /* In-memory fallback in the player's log. */ }
    return result;
  }
  return { stage, drop, list, clear(piece) { for (const entry of list(piece)) drop(entry.attempt.id); } };
}
