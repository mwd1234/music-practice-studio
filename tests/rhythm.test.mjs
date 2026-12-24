import test from 'node:test';
import assert from 'node:assert/strict';
import { compileSong } from '../app/js/music/song.js';
import { createRhythm } from '../app/js/engine/rhythm.js';

/** @param {...string} pitches @returns {import('../app/js/music/song.js').SongEvent} */
const q = (...pitches) => ({ type: 'quarter', notes: pitches.map(pitch => ({ pitch })) });
/** @param {import('../app/js/music/song.js').SongMeasure[]} measures */
const piece = measures => compileSong({
  format: 'piano-practice/song', version: 1, id: 'rhythm', title: 'Rhythm', tempo: { bpm: 60 }, measures,
});
const phrase = piece([
  { time: [2, 4], voices: [{ staff: 'upper', events: [q('C4'), q('D4')] }] },
  { voices: [{ staff: 'upper', events: [q('E4'), q('C4')] }] },
]);

test('count-in taps are ignored until the first attack window, including a slightly early downbeat', () => {
  const r = createRhythm(phrase);
  assert.equal(r.current, phrase.steps[0]);
  assert.equal(r.time, 0);
  assert.equal(r.endTime, 4);
  assert.equal(r.press(60, -1).kind, 'ignored');
  assert.equal(r.press(61, -0.5).kind, 'ignored');
  assert.deepEqual(r.press(60, -0.08), { kind: 'onTime', measure: 0, offsetMs: -80 });
  assert.deepEqual(r.press(62, 0.82), { kind: 'early', measure: 0, offsetMs: -180 });
  assert.deepEqual(r.press(64, 2.22), { kind: 'late', measure: 1, offsetMs: 220 });
  assert.equal(r.press(60, 3.1).kind, 'onTime');
  assert.equal(r.done, true);
  assert.equal(r.time, null);
  assert.equal(r.current, null);
  assert.deepEqual(r.finish(), { total: 4, onTime: 2, early: 1, late: 1, missed: 0, wrong: 0, averageMs: 15, hardest: 0 });
});

test('missed beats expire without shifting later notes, even when frames are skipped', () => {
  const r = createRhythm(phrase);
  assert.equal(r.advance(0.2), null);
  assert.deepEqual(r.advance(2.8), { kind: 'missed', measure: 1 });
  assert.equal(r.completed, 3);
  assert.equal(r.advance(2.8), null);
  assert.equal(r.stats.averageMs, null);
  assert.equal(r.press(60, 3).kind, 'onTime');
  assert.deepEqual(r.finish(), { total: 4, onTime: 1, early: 0, late: 0, missed: 3, wrong: 0, averageMs: 0, hardest: 0 });

  const noFrames = createRhythm(phrase);
  assert.equal(noFrames.press(62, 1.02).kind, 'onTime');
  assert.deepEqual(noFrames.misses.map(s => [s.measure, s.beat]), [[0, 1]]);
  assert.deepEqual(noFrames.press(64, 2.55), { kind: 'missed', measure: 1 });
  assert.equal(noFrames.stats.missed, 2);
  const result = noFrames.finish();
  assert.equal(result.missed, 3);
  assert.equal(result.hardest, 1);
  assert.equal(result.averageMs, 20);
  assert.equal(noFrames.press(60, 3).kind, 'ignored');
  assert.deepEqual(noFrames.finish(), result);
  assert.deepEqual(noFrames.misses.map(s => [s.measure, s.beat]), [[0, 1], [1, 1], [1, 2]]);
});

test('wrong pitches allow correction and count separately from completed step timing', () => {
  const r = createRhythm(phrase);
  assert.deepEqual(r.press(61, -0.01), { kind: 'wrong', measure: 0 });
  r.press(63, 0.01);
  r.press(66, 0.03);
  assert.equal(r.completed, 0);
  assert.equal(r.press(60, 0.05).kind, 'onTime');
  assert.equal(r.stats.hardest, 0);
  assert.equal(r.press(62, 1).kind, 'onTime');
  assert.equal(r.press(64, 1.85).kind, 'early');
  assert.equal(r.press(60, 2.85).kind, 'early');
  const result = r.finish();
  assert.equal(result.wrong, 3);
  assert.equal(result.onTime, 2);
  assert.equal(result.missed, 0);
  assert.equal(result.hardest, 1, 'two troublesome steps outweigh extra strikes on one');
  assert.deepEqual(r.run, { points: 220, streak: 0, best: 1, single: false });
});

test('rhythm history includes expired steps and separates wrong keys from corrected timing', () => {
  const r = createRhythm(phrase);
  r.press(61, 0);
  r.press(63, 0.02);
  r.press(60, 0.04);
  r.press(62, 1.2);
  r.finish();
  assert.deepEqual(r.bars, [
    { measure: 0, total: 2, correct: 1, wrong: 2 },
    { measure: 1, total: 2, correct: 0, wrong: 0 },
  ]);
  r.bars[0].wrong = 10;
  assert.equal(r.bars.reduce((sum, bar) => sum + bar.wrong, 0), r.stats.wrong);
});

test('a passing chord requires each distinct key, and split attacks cannot average out', () => {
  const score = piece([{ time: [3, 4], voices: [
    { staff: 'upper', events: [q('C4', 'E4'), q('D4', 'F4'), q('F#4')] },
    { staff: 'lower', events: [q('C3'), q(), q('Gb4')] },
  ] }]);
  const r = createRhythm(score);
  assert.deepEqual(r.notesAt(-0.31), []);
  assert.deepEqual(r.notesAt(NaN), []);
  assert.deepEqual(r.notesAt(0.5), []);
  assert.deepEqual(r.notesAt(1).map(n => n.midi), [62, 65]);
  assert.equal(r.completed, 0, 'looking ahead for a mic frame cannot expire a step');
  assert.equal(r.press(64, -0.19).kind, 'partial');
  assert.deepEqual(r.notesAt(0).map(n => n.midi).sort(), [48, 60, 64]);
  assert.equal(r.press(64, -0.15).kind, 'ignored');
  assert.equal(r.press(48, 0.02).kind, 'partial');
  assert.deepEqual(r.remaining.map(n => n.midi), [60]);
  assert.deepEqual(r.press(60, 0.15), { kind: 'early', offsetMs: -190, measure: 0 });
  assert.equal(r.press(62, 1).kind, 'partial');
  assert.equal(r.advance(1.4).kind, 'missed');
  assert.equal(r.press(66, 2).kind, 'onTime', 'a shared pitch needs only one press');
  assert.deepEqual(r.finish(), { total: 3, onTime: 1, early: 1, late: 0, missed: 1, wrong: 0, averageMs: -95, hardest: 0 });
  assert.deepEqual(r.run, { points: 140, streak: 1, best: 1, single: false });
  assert.deepEqual(r.misses, [{ measure: 0, beat: 2, missing: [score.steps[1].notes[1]], matched: [score.steps[1].notes[0]] }]);
  assert.deepEqual(r.notesAt(2.01), []);
  const unison = createRhythm(score);
  unison.finish();
  assert.deepEqual(unison.misses[2].missing.map(n => n.midi), [66, 66], 'retain both spellings of a shared key');
  const topOnly = createRhythm(score, { single: true });
  topOnly.finish();
  assert.deepEqual(topOnly.misses.map(s => s.missing.map(n => n.midi)), [[64], [65], [66]]);

  const single = createRhythm(score, { single: true });
  assert.deepEqual(single.targets.map(t => t.notes.map(n => n.midi)), [[64], [65], [66]]);
  assert.equal(single.press(64, 0).kind, 'onTime');
  assert.equal(single.press(65, 1).kind, 'onTime');
  assert.equal(single.press(66, 2).kind, 'onTime');
  assert.deepEqual(single.run, { points: 300, streak: 3, best: 3, single: true });
  assert.equal(score.steps[0].notes.length, 3, 'a simplified run preserves the original score');
  assert.deepEqual(createRhythm(score, { single: true, hand: 'left' }).remaining.map(n => n.midi), [48]);
});

test('midpoints separate fast repeated notes and prevent double credit', () => {
  const fast = createRhythm(piece([{ time: [1, 4], voices: [{
    staff: 'upper', events: Array(4).fill({ type: '16th', notes: [{ pitch: 'C4' }] }),
  }] }]));
  assert.equal(fast.press(60, 0).kind, 'onTime');
  assert.equal(fast.press(60, 0).kind, 'ignored');
  assert.equal(fast.press(60, 0.1).kind, 'ignored');
  assert.deepEqual(fast.notesAt(0.1), []);
  assert.equal(fast.notesAt(0.125)[0].id, fast.targets[1].notes[0].id);
  assert.equal(fast.press(60, 0.125).kind, 'early');
  assert.equal(fast.press(60, 0.125).kind, 'ignored');
  assert.equal(fast.press(60, 0.6).kind, 'late');
  assert.equal(fast.press(60, 0.75).kind, 'onTime');
  assert.equal(fast.completed, 4);
  assert.equal(fast.stats.wrong, 0);
  assert.equal(fast.stats.missed, 0);
});

test('an ambiguous chord tone is neutral while a clear replay can still earn credit', () => {
  const score = piece([{ time: [4, 4], voices: [{
    staff: 'upper', events: [q('C4'), q('D4', 'F4'), q('E4'), q('C4')],
  }] }]);
  const r = createRhythm(score);
  r.uncertain([65], 1.02); // A pending earlier attack must stay open.
  assert.equal(r.completed, 0);
  assert.equal(r.press(60, 0.04).kind, 'onTime');
  assert.equal(r.press(62, 1).kind, 'partial');
  assert.deepEqual(r.advance(1.29), null);
  assert.deepEqual(r.advance(1.31), { kind: 'uncertain', measure: 0 });
  assert.deepEqual(r.run, { points: 100, best: 1, streak: 1, single: false });
  assert.deepEqual(r.unclear, [{
    measure: 0, beat: 2, matched: [score.steps[1].notes[0]], missing: [score.steps[1].notes[1]],
  }]);
  r.uncertain([64], 2);
  assert.equal(r.press(64, 2).kind, 'onTime');
  assert.equal(r.press(60, 3.02).kind, 'onTime');
  assert.deepEqual(r.finish(), { total: 3, onTime: 3, early: 0, late: 0, missed: 0, wrong: 0, averageMs: 20, hardest: null });
  assert.deepEqual(r.bars, [{ measure: 0, total: 3, correct: 3, wrong: 0 }]);
  assert.deepEqual(r.run, { points: 300, best: 3, streak: 3, single: false });
  assert.deepEqual(r.misses, []);
});

test('uncertainty never excuses a different missing note, a later repeat, or silence', () => {
  const score = piece([{ time: [3, 4], voices: [{
    staff: 'upper', events: [q('C4', 'E4', 'G4'), q('E4'), q('E4')],
  }] }]);
  const r = createRhythm(score);
  r.uncertain([64, 64, 52], 0);
  r.press(60, 0);
  assert.equal(r.advance(0.4).kind, 'missed');
  assert.deepEqual(r.misses[0].missing.map(n => n.midi), [67]);
  assert.deepEqual(r.misses[0].doubtful.map(n => n.midi), [64]);
  assert.deepEqual(r.misses[0].matched.map(n => n.midi), [60]);
  r.uncertain([64], NaN);
  r.uncertain([64], 0.4);
  r.uncertain([60], 1);
  assert.equal(r.finish().missed, 3);
  assert.deepEqual(r.unclear, []);
});

test('a selected hand keeps its rests, ignores tie continuations and follows tempo and speed changes', () => {
  const score = piece([
    { time: [2, 4], voices: [{ staff: 'upper', events: [q(), { type: 'quarter', notes: [{ pitch: 'D4', tie: 'start' }] }] }] },
    { time: [3, 4], directions: [{ kind: 'tempo', value: 120, at: 1 }], voices: [
      { staff: 'upper', events: [{ type: 'quarter', notes: [{ pitch: 'D4', tie: 'stop' }] }, q('C4'), q('D4')] },
      { staff: 'lower', events: [q('F3'), q(), q('E3')] },
    ] },
    { voices: [{ staff: 'lower', events: [q('G2'), q(), q()] }] },
  ]);
  const right = createRhythm(score, { hand: 'right', from: 1, to: 1, rate: 0.5 });
  assert.equal(right.total, 2);
  assert.equal(right.endTime, 4);
  assert.equal(right.time, 2);
  assert.equal(right.press(62, 0).kind, 'ignored');
  assert.equal(right.press(60, 2).kind, 'onTime');
  assert.equal(right.time, 3);
  assert.deepEqual(right.remaining.map(n => n.midi), [62]);
  assert.equal(right.press(62, 3).kind, 'onTime');
  assert.equal(right.finish().hardest, null);
  const left = createRhythm(score, { hand: 'left', from: 1, to: 1, rate: 2 });
  assert.equal(left.press(53, 0).kind, 'onTime');
  assert.equal(left.time, 0.75);
  assert.equal(left.press(52, 0.75).kind, 'onTime');
  assert.equal(left.done, true);
  assert.equal(createRhythm(score, { hand: 'right', from: 2 }).done, true);
});

test('a final short note gets a fair late window beyond the barline', () => {
  const score = piece([{ time: [1, 4], voices: [{
    staff: 'upper', events: [q('C4')],
  }] }]);
  const r = createRhythm(score, { rate: 8 });
  assert.equal(r.endTime, 0.3);
  assert.equal(r.press(60, 0.18).kind, 'late');
  assert.equal(r.finish().missed, 0);
  const silent = createRhythm(score, { rate: 8 });
  assert.equal(silent.advance(silent.endTime).kind, 'missed');
  assert.equal(silent.done, true);
  assert.throws(() => createRhythm(score, { rate: 0 }), RangeError);
});

test('only the selected pitches must fit on the keyboard, and invalid timestamps never score', () => {
  const score = piece([{ time: [1, 4], voices: [
    { staff: 'upper', events: [q('C#8')] },
    { staff: 'lower', events: [q('A0')] },
  ] }]);
  assert.equal(createRhythm(score).outOfRange, true);
  const left = createRhythm(score, { hand: 'left' });
  assert.equal(left.outOfRange, false);
  assert.equal(left.press(21, NaN).kind, 'ignored');
  assert.equal(left.press(21, Infinity).kind, 'ignored');
  assert.equal(left.press(21, 0).kind, 'onTime');
  assert.equal(left.finish().hardest, null);
});
