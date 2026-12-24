import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileSong } from '../app/js/music/song.js';
import { createPractice } from '../app/js/engine/practice.js';
import { CLOCK_LIMIT, retention } from '../app/js/engine/retention.js';
import { HISTORY_LIMIT, HistoryError, readHistory, withAttempt } from '../app/js/history.js';

const score = compileSong(JSON.parse(readFileSync(new URL('../app/songs/first-steps.json', import.meta.url), 'utf8')));
const at = day => new Date(2026, 2, 7 + day, 12).getTime();
let sequence = 0;
const id = () => 'local:1-1-2-' + ++sequence;

/** @typedef {import('../app/js/history.js').Attempt} Attempt
 * @param {Attempt['hand']} [hand] @returns {Attempt} */
function play(day, measure = 0, hand = 'right', clean = true) {
  const { total } = createPractice(score, { from: measure, to: measure, hand });
  const correct = total - Number(!clean);
  return { id: id(), at: at(day), hand, from: measure, to: measure, mode: 'learn', hints: false,
    total, correct, hardest: clean ? null : measure, seconds: 5, bpm: 60, review: true,
    bars: [{ measure, total, correct, wrong: total - correct }] };
}

/** @returns {Attempt[]} */
function filler(day, count = HISTORY_LIMIT) {
  return Array.from({ length: count }, () => ({
    id: id(), at: at(day), hand: 'right', from: 1, to: 1, mode: 'manual', hints: true,
    total: 1, correct: 1, hardest: null, seconds: 5, bpm: 50, rating: 'clean', bars: [],
  }));
}

/** @param {Attempt[]} rounds @returns {Attempt[]} */
const log = rounds => rounds.reduce(withAttempt, []);

test('memory survives a full log, shared JSON and IndexedDB clones without retaining old rounds', () => {
  const old = [play(0, 0, 'both'), play(1), play(4, 0, 'both'), play(11), play(25),
    play(25, 2, 'left'), play(26, 2, 'both'), play(26, 4, 'left'), play(26, 4), play(27, 4, 'both')];
  const history = log([...old, ...filler(28)]);
  const expected = retention(score, old.toReversed(), at(40));
  assert.equal(history.length, HISTORY_LIMIT);
  assert.ok(history.every(r => r.mode === 'manual'));
  assert.equal(history.filter(r => r.checkpoint).length, 1);
  for (const data of [JSON.parse(JSON.stringify(history)), structuredClone(history)]) {
    const rounds = readHistory(data);
    assert.deepEqual(rounds, history);
    assert.deepEqual(retention(score, rounds, at(40)), expected);
    const failed = play(40, 0, 'right', false);
    const newer = withAttempt(rounds, failed);
    assert.deepEqual(retention(score, newer, at(40)), retention(score, [failed, ...old.toReversed()], at(40)));
    assert.deepEqual(retention(score, newer, at(40), at(39)), expected, 'daily cutoff ignores today’s attempts');
    assert.deepEqual(rounds, history, 'adding a result leaves previous snapshots untouched');
    assert.equal(withAttempt(newer, failed), newer, 'retries are idempotent');
    assert.equal(withAttempt(newer, old[0]), newer, 'no stale retry before the saved boundary');
  }
});

test('equal timestamps replay oldest first on either side of the checkpoint boundary', () => {
  const clean = play(0), missed = play(0, 0, 'right', false);
  for (const count of [0, HISTORY_LIMIT - 1, HISTORY_LIMIT]) {
    const next = rounds => retention(score, log([...rounds, ...filler(0, count)]), at(1)).next;
    assert.equal(next([clean, missed]).stage, 0);
    assert.equal(next([missed, clean]).stage, 1);
  }
});

test('the bar limit also folds whole rounds, skipping simplified games and stale note counts', () => {
  const learned = play(0);
  const bars = Array.from({ length: 4096 }, (_, measure) => ({ measure, total: 1, correct: 1, wrong: 0 }));
  const games = Array.from({ length: 8 }, (_, d) => ({
    ...play(d + 1), to: 4095, bars, total: bars.length, correct: bars.length,
    mode: /** @type {const} */ ('rhythm'), review: undefined, run: { points: 0, best: 0, single: true },
  }));
  const history = readHistory(log([learned, ...games]));
  assert.equal(history.length, 8);
  assert.deepEqual(retention(score, history, at(9)), retention(score, [learned], at(9)));
  const edited = { ...score, steps: score.steps.slice(1) };
  assert.deepEqual(retention(edited, history, at(9)).scheduled, []);
});

test('only a validated log can supply a bounded checkpoint, never a submitted round', () => {
  const history = log([play(0), ...filler(1)]);
  const oldest = history.at(-1);
  const { clocks, through } = oldest.checkpoint;
  assert.equal(withAttempt([], oldest)[0].checkpoint, undefined);
  assert.throws(() => readHistory([{ ...history[0], checkpoint: oldest.checkpoint }, oldest]), HistoryError);
  for (const bad of [null, { through: at(2), clocks }, { through, clocks: [] },
    { through, clocks: [clocks[0], clocks[0]] }, { through, clocks: new Array(CLOCK_LIMIT + 1) }]) {
    assert.throws(() => readHistory([{ ...oldest, checkpoint: bad }]), HistoryError);
  }
  for (const [index, value] of [-1, 'other', 2, 0, 6, 15, at(1), 0].entries()) {
    /** @type {unknown[]} */
    const row = clocks[0].slice();
    row[index] = value;
    assert.throws(() => readHistory([{ ...oldest, checkpoint: { through, clocks: [row] } }]), HistoryError);
  }
});
