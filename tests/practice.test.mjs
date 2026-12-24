import test from 'node:test';
import assert from 'node:assert/strict';
import { compileSong } from '../app/js/music/song.js';
import { createPractice } from '../app/js/engine/practice.js';

/** @param {...string} pitches @returns {import('../app/js/music/song.js').SongEvent} */
const q = (...pitches) => ({ type: 'quarter', notes: pitches.map(pitch => ({ pitch })) });
const keys = notes => notes.map(note => note.midi);

const score = compileSong({
  format: 'piano-practice/song', version: 1, title: 'Practice', id: 'practice', tempo: { bpm: 80 },
  measures: [
    { time: [2, 4], voices: [
      { staff: 'upper', events: [q('C4', 'E4'), q('C4')] },
      { staff: 'lower', events: [q('C3'), q()] },
    ] },
    { voices: [
      { staff: 'upper', events: [q(), { type: 'quarter', notes: [{ pitch: 'Bb3', tie: 'start' }] }] },
      { staff: 'lower', events: [q('C3'), q()] },
    ] },
    { voices: [
      { staff: 'upper', events: [{ type: 'quarter', notes: [{ pitch: 'Bb3', tie: 'stop' }] }, q('Bb3')] },
      { staff: 'lower', events: [q('F3'), q()] },
    ] },
    { voices: [{ staff: 'upper', events: [{ type: 'measure' }] }] },
    { voices: [
      { staff: 'upper', events: [q('Eb4'), q('C8')] },
      { staff: 'lower', events: [q('D#4'), q('A0')] },
    ] },
    { voices: [
      { staff: 'upper', events: [q('C#8'), q()] },
      { staff: 'lower', events: [q('C3'), q()] },
    ] },
  ],
});

test('a chord accepts keys in any order and the next repeated note needs a fresh strike', () => {
  const p = createPractice(score, { to: 0 });
  assert.equal(p.total, 2);
  assert.equal(p.current, score.steps[0]);
  assert.deepEqual(keys(p.targets), [48, 60, 64]);
  assert.equal(p.press(64).kind, 'partial');
  assert.equal(p.press(64).kind, 'ignored');
  assert.equal(p.press(60).kind, 'partial');
  assert.deepEqual(keys(p.remaining), [48]);
  assert.deepEqual(keys(p.targets), [48, 60, 64]);
  assert.equal(p.completed, 0);
  assert.equal(p.press(48).kind, 'advance');
  assert.equal(p.completed, 1);
  assert.deepEqual(keys(p.remaining), [60]);
  assert.equal(p.press(60).kind, 'complete');
  assert.ok(p.done);
  assert.equal(p.press(60).kind, 'ignored');
  assert.equal(p.current, null);
  assert.equal(p.firstTry, 2);
  assert.equal(p.hardest, null);
  assert.deepEqual(p.remaining, []);
  assert.deepEqual(p.targets, []);
});

test('wrong notes point to the nearest missing key and cost at most one clean step', () => {
  const p = createPractice(score, { to: 1 });
  assert.deepEqual(p.press(59), { kind: 'wrong', nearest: score.steps[0].notes[1], distance: 1 });
  p.press(60);
  assert.deepEqual(p.press(65), { kind: 'wrong', nearest: score.steps[0].notes[2], distance: -1 });
  assert.deepEqual(keys(p.remaining), [48, 64]);
  assert.equal(p.mistakes, 2);
  p.press(64);
  p.press(48);
  assert.equal(p.mistakes, 0);
  assert.equal(p.firstTry, 0);
  p.press(60);
  assert.equal(p.firstTry, 1);
  p.press(49);
  p.press(50);
  assert.equal(p.hardest, 0, 'ties keep the earlier measure');
  p.press(51);
  p.press(48);
  assert.equal(p.press(58).kind, 'complete');
  assert.equal(p.firstTry, 2);
  assert.equal(p.hardest, 1);
});

test('a hand practices only its attacks within the inclusive range, skipping rests and ties', () => {
  const p = createPractice(score, { from: 1, to: 3, hand: 'right' });
  assert.equal(p.total, 2);
  assert.equal(p.current.measure, 1);
  assert.equal(p.press(58).kind, 'advance');
  assert.equal(p.current.measure, 2);
  assert.equal(p.current.beat, 2);
  assert.equal(p.press(58).kind, 'complete');

  const left = createPractice(score, { hand: 'left', to: 0 });
  assert.deepEqual(keys(left.targets), [48]);
  assert.deepEqual(keys(left.current.notes), [48, 60, 64], 'the original score includes both hands');
  assert.equal(left.press(60).kind, 'wrong');
  assert.equal(left.press(48).kind, 'complete');
});

test('one strike satisfies a unison even with two different spellings', () => {
  const p = createPractice(score, { from: 4, to: 4 });
  assert.deepEqual(keys(p.remaining), [63, 63]);
  assert.equal(p.press(63).kind, 'advance');
  assert.deepEqual(keys(p.remaining), [21, 108]);
  assert.equal(p.outOfRange, false);
});

test('an empty selection has no targets and never consumes a key', () => {
  for (const range of [{ from: 3, to: 3 }, { from: 2, to: 1 }, { from: 6 }]) {
    const p = createPractice(score, range);
    assert.equal(p.total, 0);
    assert.ok(p.done);
    assert.equal(p.current, null);
    assert.deepEqual(p.bars, []);
    assert.equal(p.press(60).kind, 'ignored');
  }
});

test('history counts chords once, tracks wrong strikes separately and skips unplayed measures', () => {
  const p = createPractice(score, { hand: 'right', to: 3 });
  for (const key of [60, 60, 61, 62, 64, 60, 58, 58]) p.press(key);
  assert.ok(p.done);
  assert.deepEqual(p.bars, [
    { measure: 0, total: 2, correct: 1, wrong: 2 },
    { measure: 1, total: 1, correct: 1, wrong: 0 },
    { measure: 2, total: 1, correct: 1, wrong: 0 },
  ]);
  p.bars[0].correct = 20;
  assert.equal(p.bars.reduce((sum, bar) => sum + bar.correct, 0), p.firstTry);
});

test('only unreachable pitches in the selected hand and range are flagged', () => {
  assert.equal(createPractice(score).outOfRange, true);
  assert.equal(createPractice(score, { hand: 'left' }).outOfRange, false);
  assert.equal(createPractice(score, { to: 4 }).outOfRange, false);
});
