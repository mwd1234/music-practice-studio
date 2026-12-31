import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrefs, DEFAULTS } from '../app/js/prefs.js';

function browser() {
  const items = new Map();
  return { items, full: false,
    getItem: key => items.get(key) ?? null,
    setItem(key, value) { if (this.full) throw new Error('QuotaExceededError'); items.set(key, value); } };
}
const limits = { measures: 40, duration: 100 };

test('a tab that was open first does not undo settings changed in a newer one', () => {
  const storage = browser(), older = createPrefs(storage), newer = createPrefs(storage);
  newer.set({ volume: 30, song: 'fur-elise' });
  newer.setSong('fur-elise', { bpm: 48, loop: { from: 3, to: 7 } });
  newer.setSong('first-steps', { bpm: 90 });
  older.setSong('first-steps', { position: 4 }); // saved as the older tab closes
  const next = createPrefs(storage);
  assert.equal(next.get().volume, 30);
  assert.equal(next.get().song, 'fur-elise');
  assert.deepEqual(next.song('fur-elise', limits), { bpm: 48, loop: { from: 3, to: 7 } });
  assert.deepEqual(next.song('first-steps', limits), { bpm: 90, position: 4 });
  assert.equal(older.get().volume, DEFAULTS.volume); // and never changes under the player
});

test('a removed piece stays forgotten and a temporary one is never saved', () => {
  const storage = browser(), older = createPrefs(storage), newer = createPrefs(storage);
  older.setSong('local:1-2-3-4', { bpm: 60 });
  newer.setSong('session:1', { bpm: 50 });
  newer.forget('local:1-2-3-4');
  older.set({ names: false });
  assert.deepEqual(createPrefs(storage).song('local:1-2-3-4', limits), {});
  assert.equal(newer.song('session:1', limits).bpm, 50);
  assert.ok(![...storage.items.values()].join().includes('session:'));
});

test('settings last for the visit when they cannot be saved, and are all kept once they can', () => {
  const storage = browser(), prefs = createPrefs(storage);
  storage.full = true;
  prefs.set({ volume: 12 });
  prefs.setSong('first-steps', { bpm: 70 });
  assert.equal(prefs.get().volume, 12);
  storage.full = false;
  prefs.set({ names: false });
  const next = createPrefs(storage);
  assert.equal(next.get().volume, 12);
  assert.equal(next.get().names, false);
  assert.equal(next.song('first-steps', limits).bpm, 70);
  const none = createPrefs(null);
  none.set({ volume: 5 });
  assert.equal(none.get().volume, 5);
});
