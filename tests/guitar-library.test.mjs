import test from 'node:test';
import assert from 'node:assert/strict';
import { GuitarError, mergeGuitar, readGuitar } from '../app/js/guitar-progress.js';
import { workout } from '../app/js/engine/guitar-progress.js';

const score = 'strum-run:v1/g-c-d/basic/2/50/tap';
const course = { at: 10, lesson: 'first-fret', best: { 'open-strings': 75 }, strummed: ['e-major'] };
const calibration = { down: { gap: 16, brightness: -.25 }, up: { gap: 19, brightness: .4 } };

test('a delayed course save keeps each best score, lesson position and explicit calibration reset', () => {
  const server = readGuitar({ course, scores: { [score]: 800 }, calibration: { at: 20, value: null } });
  const browser = {
    course: { at: 9, lesson: 'open-strings', best: { 'open-strings': 60, 'first-fret': 100 }, strummed: ['d-major'] },
    scores: { [score]: 900 }, calibration: { at: 0, value: calibration },
  };
  const merged = mergeGuitar(server, browser);
  assert.deepEqual(merged.course, { ...course, strummed: ['e-major', 'd-major'], best: { 'open-strings': 75, 'first-fret': 100 } });
  assert.equal(merged.scores[score], 900);
  assert.equal(merged.calibration.value, null);
  assert.deepEqual(mergeGuitar(merged, browser), merged);
  assert.equal(server.scores[score], 800);
});

test('history merges daily blocks and individual runs only once, while adaptive tempo can go down', () => {
  const day = '2026-11-20';
  const daily = workout({ runs: [], pairs: {}, speeds: {} }, day);
  const run = { id: 'a', day, mode: 'mic', bpm: 55, seconds: 35, total: 32, clean: 30, changes: 7, pattern: 'basic' };
  const history = {
    days: [day], runs: [run], pairs: { 'Am-C': '111' }, speeds: { 'Am-C': 55 }, updated: { 'speeds/Am-C': 10 },
    daily: { ...daily, done: [0] }, stars: { pulse: 3 },
  };
  const update = { history: { ...history, days: [day, '2026-11-19'], runs: [{ ...run, id: 'b' }, run],
    speeds: { 'Am-C': 50 }, updated: { 'speeds/Am-C': 12 }, daily: { ...daily, done: [1] }, stars: { pulse: 2, lift: 1 } } };
  const saved = mergeGuitar(readGuitar({ history }), update);
  assert.deepEqual(saved.history.daily.done, [0, 1]);
  assert.deepEqual(saved.history.stars, { pulse: 3, lift: 1 });
  assert.equal(saved.history.speeds['Am-C'], 50);
  assert.deepEqual(saved.history.runs.map(r => r.id), ['b', 'a']);
  assert.deepEqual(mergeGuitar(saved, update), saved);
  assert.deepEqual(mergeGuitar(saved, { history }), saved);
});

test('only guitar records can enter a backup or merge', () => {
  for (const data of [
    null, { audio: [0] }, { scores: { 'strum-run:v1/user-song/basic/2/50/tap': 10 } },
    { course: { ...course, best: { 'first-fret': 120 } } },
    { calibration: { value: { ...calibration, audio: [] }, at: 5 } },
    { corrections: { value: [{ audio: [] }], at: 0 } }, { history: { runs: [{}] } },
  ]) assert.throws(() => mergeGuitar({}, data), GuitarError);
});
