import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileSong } from '../app/js/music/song.js';
import { advancePlan, around, focusFor, makePlan, passage, resumePlan } from '../app/js/engine/adaptive.js';

const score = compileSong(JSON.parse(readFileSync(new URL('../app/songs/first-steps.json', import.meta.url), 'utf8')));
const phrase = { from: 4, to: 7 };
const start = makePlan(score, phrase, 'both', 5, 55);
const pass = plan => advancePlan(score, plan, { mode: plan.mode, bpm: plan.bpm, hardest: null });

test('two clean passes per stage reconnect a measure and finish with the original hands and phrase', () => {
  assert.deepEqual(passage(start), { from: 5, to: 5, hand: 'right' });
  const next = pass(start);
  assert.equal(start.streak, 0);
  assert.equal(next.streak, 1);
  const connected = pass(next);
  assert.deepEqual(passage(connected), { from: 4, to: 6, hand: 'right' });
  const joined = pass(pass(connected));
  assert.deepEqual(passage(joined), { ...phrase, hand: 'both' });
  assert.equal(pass(pass(joined)).stage, 3);
});

test('switching tempo or mode and playing a wrong key reset clean passes', () => {
  const first = pass(start);
  const timed = advancePlan(score, first, { mode: 'rhythm', bpm: 55, hardest: null });
  assert.equal(timed.stage, 0);
  assert.equal(timed.streak, 1);
  const slower = advancePlan(score, timed, { mode: 'rhythm', bpm: 45, hardest: null });
  assert.equal(slower.stage, 0);
  const missed = advancePlan(score, slower, { mode: 'rhythm', bpm: 45, hardest: 5 });
  assert.equal(missed.bpm, 40);
  assert.equal(pass(missed).stage, 0);
  const connect = pass(pass(missed));
  const isolated = advancePlan(score, connect, { mode: 'rhythm', bpm: 40, hardest: 6 });
  assert.deepEqual(passage(isolated), { from: 6, to: 6, hand: 'right' });
  assert.deepEqual(passage({ ...isolated, stage: 2 }), { ...phrase, hand: 'both' });
});

test('a one-bar loop never spills into other measures or repeats redundant stages', () => {
  const loop = { from: 4, to: 4 };
  const one = makePlan(score, loop, 'left', 4, 60);
  assert.equal(pass(pass(one)).stage, 3);
  const two = makePlan(score, loop, 'both', 4, 60);
  assert.equal(pass(pass(two)).stage, 2);
  assert.equal(makePlan(score, { from: 0, to: 1 }, 'left', 0, 40), null);
  assert.equal(makePlan(score, { from: 0, to: 3 }, 'left', 0, 40).focus, 2);
  assert.deepEqual(around(score, 0), { from: 0, to: 3 });
  assert.deepEqual(around(score, 7), { from: 4, to: 7 });
});

test('self-reported trouble slows down without inventing a problem note', () => {
  const next = advancePlan(score, { ...start, stage: 2, bpm: 22 }, { mode: 'manual', bpm: 22, hardest: 5 });
  assert.equal(next.stage, 2);
  assert.equal(next.streak, 0);
  assert.equal(next.bpm, 21);
});

/** @returns {import('../app/js/history.js').Attempt} */
function attempt(measure, wrong = 1) {
  return { id: 'local:0-0-0-0', at: 1, ...phrase, mode: 'learn', hand: 'both', bpm: 55,
    total: 1, correct: wrong ? 0 : 1, hardest: wrong ? measure : null, hints: false, seconds: 5,
    bars: [{ measure, total: 1, correct: wrong ? 0 : 1, wrong }] };
}
test('focus suggestions favor recurring errors and retire them after a clean pass in that hand', () => {
  const results = [attempt(6), attempt(5), attempt(5)];
  assert.equal(focusFor(results, phrase, 'both'), 5);
  assert.equal(focusFor([attempt(5, 0), ...results], phrase, 'both'), 6);
  assert.equal(focusFor(results, phrase, 'left'), 4);
  assert.deepEqual(resumePlan(score, results), { ...start, focus: 6 });
  assert.deepEqual(resumePlan(score, [{ ...attempt(5), plan: pass(start) }]), pass(start));
  assert.equal(resumePlan(score, [{ ...attempt(5), plan: { ...start, to: 25 } }]), null);
  assert.equal(resumePlan(score, [{ ...attempt(5), plan: { ...start, stage: 3 } }]), null);
});
