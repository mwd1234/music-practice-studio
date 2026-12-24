import test from 'node:test';
import assert from 'node:assert/strict';
import { guitarPitch, lessons } from '../app/js/music/guitar.js';
import { createRound, guitarPreview, tuningOffset } from '../app/js/engine/guitar.js';

const lowE = { string: 6, fret: 0, finger: 0 };
const openA = { string: 5, fret: 0, finger: 0 };

test('a strum needs the right chord in one attack, and a chord cannot complete a pick target', () => {
  for (const { chord, steps } of lessons.filter(l => l.chord)) {
    const round = createRound(steps, chord);
    assert.equal(round.strike(steps[0]), 'ignored');
    assert.equal(round.strike({ midi: guitarPitch(steps[0].string, steps[0].fret) }), 'ignored');
    assert.equal(round.strike({ chord: null }), 'wrong');
    assert.equal(round.strike({ chord: chord === 'Em' ? 'Am' : 'Em' }), 'wrong');
    assert.equal(round.index, 0);
    assert.equal(round.mistakes, 2);
    assert.equal(round.strike({ chord }), 'correct');
    assert.ok(round.complete);
    assert.deepEqual(round.results, ['corrected']);
    assert.equal(round.strike({ chord }), 'ignored');
    assert.equal(createRound(steps).strike({ chord }), 'ignored');
  }
});

test('guitar previews spread only the sounding strings of each shape across one downstroke', () => {
  const single = guitarPreview([lowE]);
  assert.deepEqual(single.notes.map(n => n.midi), [40]);
  assert.equal(single.notes[0].start, 0);
  for (const { steps } of lessons.filter(l => l.chord)) {
    const { notes, duration } = guitarPreview(steps);
    assert.deepEqual(notes.map(n => n.midi), steps.map(s => guitarPitch(s.string, s.fret)));
    assert.equal(notes[0].start, 0);
    for (const [i, note] of notes.entries()) {
      assert.ok(!i || notes[i - 1].start < note.start);
      assert.ok(note.start < 0.15 && note.end === duration);
      assert.ok(note.velocity > 0 && note.velocity < single.notes[0].velocity);
    }
  }
});

test('each lesson can be completed using either input', () => {
  for (const { title, steps } of lessons) {
    const taps = createRound(steps), mic = createRound(steps);
    for (const step of steps) {
      assert.equal(taps.strike(step), 'correct', title);
      assert.equal(mic.strike({ midi: guitarPitch(step.string, step.fret) }), 'correct', title);
    }
    assert.ok(taps.complete && mic.complete, title);
    assert.equal(mic.accuracy, 100, title);
    assert.equal(taps.bestStreak, steps.length, title);
  }
});

test('taps must match the string and fret, but the mic can only check pitch', () => {
  const round = createRound([openA, openA, lowE]);
  assert.equal(round.strike({ string: 6, fret: 5 }), 'wrong', 'same A on another string');
  assert.equal(round.strike({ string: 5, fret: 1 }), 'wrong');
  assert.equal(round.index, 0);
  assert.ok(round.missed);
  assert.equal(round.strike({ midi: 45 }), 'correct');
  assert.equal(round.index, 1, 'a repeated target needs another strike');
  assert.equal(round.missed, false);
  assert.equal(round.strike(openA), 'correct');
  assert.equal(round.strike({ midi: 64 }), 'wrong', 'high E instead of low E');
  assert.equal(round.strike({ midi: 40 }), 'correct');
  assert.ok(round.complete);
  assert.equal(round.strike(openA), 'ignored');
  assert.equal(round.mistakes, 3);
  assert.deepEqual(round.results, ['corrected', 'clean', 'corrected']);
  assert.equal(round.accuracy, 33);
});

test('a miss breaks the streak immediately and only finished steps count toward accuracy', () => {
  const round = createRound([lowE, openA, lowE, openA]);
  assert.equal(round.accuracy, 0);
  round.strike(lowE);
  round.strike(openA);
  assert.equal(round.streak, 2);
  round.strike(openA);
  assert.equal(round.streak, 0);
  assert.equal(round.accuracy, 100);
  round.strike(lowE);
  assert.equal(round.streak, 0);
  assert.equal(round.accuracy, 67);
  round.strike(openA);
  assert.equal(round.streak, 1);
  assert.equal(round.bestStreak, 2);
  assert.equal(round.accuracy, 75);
  round.results.pop();
  assert.ok(round.complete, 'changing a results snapshot cannot reopen a round');
});

test('empty rounds and invalid readings do not count as attempts', () => {
  const empty = createRound([]);
  assert.ok(empty.complete);
  assert.equal(empty.strike(lowE), 'ignored');
  const round = createRound([lowE]);
  for (const input of [{ midi: null }, { midi: NaN }, { midi: 40.5 }, { string: 7, fret: 0 }, { string: 2, fret: -1 }]) {
    assert.equal(round.strike(input), 'ignored');
  }
  assert.equal(round.mistakes, 0);
  assert.equal(round.index, 0);
});

test('the tuner measures from the selected string, retaining semitone and octave differences', () => {
  assert.equal(tuningOffset(6, 40, 0), 0);
  assert.equal(tuningOffset(6, 40, 12), 12);
  assert.equal(tuningOffset(5, 44, 19), -81);
  assert.equal(tuningOffset(1, 65, -16), 84);
  assert.equal(tuningOffset(6, 64, 0), 2400);
  assert.equal(tuningOffset(2, null, 0), null);
  assert.equal(tuningOffset(3, 55, NaN), null);
  assert.equal(tuningOffset(0, 40, 0), null);
});
