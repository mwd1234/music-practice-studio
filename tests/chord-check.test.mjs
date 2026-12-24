import test from 'node:test';
import assert from 'node:assert/strict';
import { checkStrike, chordPrompt } from '../app/js/engine/chord-check.js';
import { neighbor } from '../app/js/music/fifths.js';

const c = chordPrompt(0, false, 0, 0);
const play = (heard, uncertain = []) => checkStrike(c, { heard, uncertain });

test('the guide names the exact register, spelling and inversion it asks the player to use', () => {
  assert.deepEqual(c.midis, [60, 64, 67]);
  assert.deepEqual(c.labels, ['C4', 'E4', 'G4']);
  assert.deepEqual(chordPrompt(-7, false, 0, 0).labels, ['C♭4', 'E♭4', 'G♭4']);
  assert.deepEqual(chordPrompt(7, false, 4, 0).labels, ['G♯3', 'B♯3', 'D♯4']);
  assert.deepEqual(chordPrompt(-1, false, 0, 1).labels, ['A3', 'C4', 'F4']);
  assert.equal(chordPrompt(0, true, 4, 0).name, 'E minor');
  assert.equal(chordPrompt(0, false, 6, 0).name, 'B diminished');
});

test('the same scale degree and inversion reach all twelve roots without drifting outside the keyboard', () => {
  for (const minor of [false, true]) for (let degree = 0; degree < 7; degree++) {
    for (let inversion = 0; inversion < 3; inversion++) {
      let fifths = -7;
      const roots = new Set();
      for (let i = 0; i < 12; i++) {
        const prompt = chordPrompt(fifths, minor, degree, inversion);
        roots.add(prompt.root % 12);
        assert.ok(prompt.midis.every(n => n >= 48 && n <= 72));
        assert.ok(checkStrike(prompt, { heard: prompt.midis, uncertain: [] }).correct);
        fifths = neighbor(fifths, 1);
      }
      assert.equal(roots.size, 12);
    }
  }
});

test('only one complete clear strike passes, including after a retry', () => {
  assert.equal(play([64, 67, 60]).correct, true);
  assert.equal(play([60, 67]).correct, false);
  assert.match(play([60, 67]).detail, /E4/);
  assert.equal(play([64]).correct, false);
  const result = play([60, 67], [64]);
  assert.equal(result.ambiguous, true);
  assert.equal(result.correct, false);
  assert.deepEqual(result.status, ['heard', 'uncertain', 'heard']);
  assert.equal(play([], []).ambiguous, true);
  assert.equal(play(c.midis, [63]).correct, false);
  assert.equal(play(c.midis).correct, true);
});

test('the feedback distinguishes wrong keys, extra notes, and a full octave displacement', () => {
  const wrong = play([60, 63, 67]);
  assert.match(wrong.detail, /E4.*D♯4/);
  assert.equal(wrong.correct, false);
  assert.equal(play([60, 64, 67, 69]).correct, false);
  assert.match(play([48, 52, 55]).detail, /up to C4/);
  assert.match(play([72, 76, 79]).detail, /down to C4/);
  assert.equal(play([64, 67, 72]).correct, false);
});
