import test from 'node:test';
import assert from 'node:assert/strict';
import { accountKey } from '../app/js/account-key.js';
import { guestProgress } from '../app/js/guest-progress.js';
import { mergeGuitar, readGuitar } from '../app/js/guitar-progress.js';
import { createCalibrationStore } from '../app/js/input/calibration-store.js';
import { calibrationKeys } from '../app/js/input/profile.js';

function browser() {
  const items = new Map(), reads = [];
  return {
    get length() { return items.size; },
    key(i) { return [...items.keys()][i]; },
    getItem(key) { reads.push(key); return items.get(key) ?? null; },
    setItem(key, value) { items.set(key, value); },
    removeItem(key) { items.delete(key); },
    items, reads,
  };
}

const day = '2026-11-20';
const run = { day, mode: 'tap', pattern: 'basic', bpm: 55, seconds: 35, total: 32, clean: 30, changes: 0 };
const history = { days: [day], stars: {}, speeds: {}, pairs: {}, daily: null, runs: [run, run] };
const course = { lesson: 'first-fret', best: { 'open-strings': 80 }, strummed: [] };
const score = 'strum-run:v1/g-c-d/basic/2/50/tap';

test('a guest copy includes earned marks and runs only, leaves browser data intact and can be retried', () => {
  const storage = browser();
  storage.setItem('piano.fifths.v1', JSON.stringify({ completed: [1], played: [3], best: [0, 5] }));
  storage.setItem('guitar-practice:v1', JSON.stringify(course));
  storage.setItem('guitar-history:v1', JSON.stringify(history));
  storage.setItem(score, '1250');
  for (const key of ['strum-run:calibration:v1', 'strum-run:corrections:v1', 'piano.micCalibration',
    'unrelated', 'guitar-library:v1', accountKey(score, 'second'), accountKey('piano.fifths.v1', 'second')]) {
    storage.setItem(key, '512');
  }
  const before = new Map(storage.items);
  const { guitar, fifths } = guestProgress(storage);
  assert.deepEqual(storage.reads.sort(), ['piano.fifths.v1', 'guitar-practice:v1', 'guitar-history:v1', score].sort());
  assert.deepEqual(fifths.completed, [1]);
  assert.deepEqual(fifths.played, [3]);
  assert.deepEqual(fifths.best.slice(0, 2), [0, 5]);
  const checked = readGuitar(guitar);
  assert.deepEqual(checked.course, { ...course, at: 0 });
  assert.deepEqual(checked.scores, { [score]: 1250 });
  assert.equal(new Set(checked.history.runs.map(r => r.id)).size, 2);
  assert.deepEqual(mergeGuitar(checked, guestProgress(storage).guitar), checked);
  assert.deepEqual(storage.items, before);
});

test('an empty lesson and damaged or unrelated settings do not create cloud progress', () => {
  const storage = browser();
  storage.setItem('piano.fifths.v1', JSON.stringify({ completed: [], best: [null] }));
  storage.setItem('guitar-practice:v1', JSON.stringify({ ...course, recording: true }));
  storage.setItem('guitar-history:v1', '{');
  assert.deepEqual(guestProgress(storage), {});
  storage.setItem(score, '400');
  storage.setItem('piano.fifths.v1', 'null');
  assert.deepEqual(guestProgress(storage), { guitar: { scores: { [score]: 400 } } });
});

test('browser keys and microphone profiles remain separate after switching accounts and returning to guest', async () => {
  const storage = browser();
  const open = owner => createCalibrationStore(null, () => storage, owner);
  const settings = cents => ({ enabled: true, profile: {
    cents, noise: .001, keys: calibrationKeys.map(m => [m, 1000, 400, 200, 100, 50, 0, 0, 0, 0, 0]),
  } });
  await open(null).save(settings(7));
  assert.equal(open('first').current, null);
  await open('first').save(settings(-3));
  assert.equal(open('second').current, null);
  await open('second').save(settings(1));
  assert.deepEqual(open('first').current, settings(-3));
  await open('first').save(null);
  assert.deepEqual(open('second').current, settings(1));
  assert.deepEqual(open(null).current, settings(7));
  assert.deepEqual(guestProgress(storage), {});
  for (const key of ['guitar-library:v1', 'piano.fifths.v1', 'piano-practice', 'piano-practice:daily-minutes']) {
    assert.equal(accountKey(key, null), key);
    assert.equal(new Set([key, accountKey(key, 'first'), accountKey(key, 'second')]).size, 3);
  }
});
