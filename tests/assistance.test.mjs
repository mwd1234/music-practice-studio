import test from 'node:test';
import assert from 'node:assert/strict';
import { assistanceFor, assistanceSummary } from '../app/js/engine/assistance.js';
import { HistoryError, readAttempt, readHistory } from '../app/js/history.js';

/** @typedef {import('../app/js/history.js').Attempt} Attempt */
/** @type {Pick<Attempt, 'from'|'to'|'hand'|'total'|'bpm'>} */
const passage = { from: 2, to: 2, hand: 'both', total: 4, bpm: 60 };
let id = 0;
/** @param {number} level @param {Partial<Attempt>} [changes] @returns {Attempt} */
function pass(level, changes = {}) {
  return {
    id: 'local:1-2-3-' + ++id, at: id, ...passage, mode: 'rhythm',
    assistance: level, hints: level < 3, correct: 4, seconds: 6, hardest: null,
    bars: [{ measure: 2, total: 4, correct: 4, wrong: 0 }],
    ...level === 0 && { run: { points: 400, best: 4, single: false } },
    ...changes,
  };
}

test('two clean timed passes at each level lead from Note Run to independent playing', () => {
  const rounds = [];
  for (let level = 0; level < 4; level++) {
    assert.deepEqual(assistanceFor(rounds, passage), { level, streak: 0, complete: false });
    rounds.unshift(pass(level));
    assert.deepEqual(assistanceFor(rounds, passage), { level, streak: 1, complete: false });
    rounds.unshift(pass(level));
  }
  assert.deepEqual(assistanceFor(readHistory(rounds), passage), { level: 3, streak: 2, complete: true });
});

test('fade progress is specific to the passage, number of steps and hand', () => {
  const saved = [pass(2), pass(2)];
  for (const change of [{ from: 1 }, { to: 3 }, { hand: /** @type {const} */ ('left') }, { total: 5 }]) {
    assert.equal(assistanceFor(saved, { ...passage, ...change }).level, 0);
  }
  const ordinary = pass(3, { assistance: undefined });
  const manual = pass(3, { mode: 'manual', assistance: undefined, rating: 'clean', total: 1, correct: 1, bars: [] });
  const single = pass(0, { assistance: undefined, run: { points: 400, best: 4, single: true } });
  const rounds = readHistory([saved[0], ordinary, manual, single, pass(2, { hand: 'right' })]);
  assert.deepEqual(assistanceFor(rounds, passage), { level: 2, streak: 1, complete: false });
  assert.deepEqual(assistanceFor([pass(1), ...saved], passage), { level: 1, streak: 1, complete: false });
});

test('changing speed, missing the beat and correcting wrong notes break a pair without dropping a level', () => {
  const saved = [pass(1), pass(1)];
  const slower = { ...passage, bpm: 55 };
  assert.deepEqual(assistanceFor(saved, slower), { level: 2, streak: 0, complete: false });
  assert.equal(assistanceFor([pass(2)], slower).streak, 0);
  const correct = pass(2, { bpm: 55 });
  const corrected = pass(2, { hardest: 2, bars: [{ measure: 2, total: 4, correct: 4, wrong: 1 }] });
  const late = pass(2, { hardest: 2, correct: 3, bars: [{ measure: 2, total: 4, correct: 3, wrong: 0 }] });
  for (const interrupted of [correct, corrected, late]) {
    const rounds = [interrupted, pass(2), ...saved];
    assert.deepEqual(assistanceFor(rounds, passage), { level: 2, streak: 0, complete: false });
    assert.equal(assistanceFor([pass(2), ...rounds], passage).streak, 1);
  }
});

test('history compares clean tempos by level without treating older hints-off rounds as independent', () => {
  const rounds = [
    pass(3, { bpm: 72, assistance: undefined }), pass(0), pass(1, { bpm: 68 }),
    pass(3, { bpm: 48 }), pass(3, { bpm: 56 }),
    pass(3, { bpm: 70, hardest: 2, bars: [{ measure: 2, total: 4, correct: 4, wrong: 1 }] }),
  ];
  assert.deepEqual(assistanceSummary(readHistory(rounds)).map(r => [r.rounds, r.clean, r.best]),
    [[1, 1, 60], [1, 1, 68], [0, 0, 0], [3, 2, 56]]);
});

test('history rejects invalid levels, contradictory hints and ineligible round types', () => {
  for (const level of [-1, 4, 0.5, '1', null, false]) {
    assert.throws(() => readAttempt({ ...pass(1), assistance: level }), HistoryError);
  }
  for (const invalid of [
    pass(1, { mode: 'learn' }), pass(3, { hints: true }), pass(2, { hints: false }),
    pass(0, { run: undefined }), pass(0, { assistance: 1 }),
    pass(0, { run: { points: 400, best: 4, single: true } }),
  ]) assert.throws(() => readAttempt(invalid), HistoryError);
});
