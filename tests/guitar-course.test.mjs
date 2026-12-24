import test from 'node:test';
import assert from 'node:assert/strict';
import { guitarPitch, LAST_FRET, lessons, STRING_COUNT, stringName } from '../app/js/music/guitar.js';
import { partner, transitionTip } from '../app/js/music/guitar-changes.js';

test('every chord has a first partner and every pair has a switching tip in both directions', () => {
  const symbols = lessons.map(l => l.chord).filter(Boolean);
  for (const first of symbols) {
    assert.ok(symbols.includes(partner(first)));
    assert.notEqual(partner(first), first);
    for (const second of symbols) {
      if (first === second) continue;
      const tip = transitionTip(first, second);
      assert.ok(tip.length > 0);
      assert.equal(tip, transitionTip(second, first));
    }
  }
});

test('standard tuning uses sounding octaves and rises one semitone per fret', () => {
  const strings = [6, 5, 4, 3, 2, 1];
  assert.equal(STRING_COUNT, strings.length);
  assert.deepEqual(strings.map(stringName), ['E', 'A', 'D', 'G', 'B', 'E']);
  assert.deepEqual(strings.map(string => guitarPitch(string)), [40, 45, 50, 55, 59, 64]);
  assert.equal(guitarPitch(1, 3), 67);
  assert.equal(guitarPitch(3, 4), guitarPitch(2));
  assert.equal(guitarPitch(6, 5), guitarPitch(5));
});

test('rejects positions outside the practice board', () => {
  for (const string of [0, 1.5, 7, NaN]) {
    assert.throws(() => guitarPitch(string), RangeError);
    assert.throws(() => stringName(string), RangeError);
  }
  for (const fret of [-1, 0.5, LAST_FRET + 1, NaN]) {
    assert.throws(() => guitarPitch(1, fret), RangeError);
  }
});

test('each lesson has its own progress key and playable finger assignments', () => {
  assert.equal(new Set(lessons.map(lesson => lesson.id)).size, lessons.length);
  for (const { id, steps } of lessons) {
    assert.ok(id && steps.length);
    for (const { string, fret, finger } of steps) {
      assert.ok(Number.isInteger(guitarPitch(string, fret)), id);
      assert.ok(Number.isInteger(finger) && finger >= 0 && finger <= 4, id);
      assert.equal(finger === 0, fret === 0, id);
    }
  }
});

test('begins on open strings from thick to thin and teaches a full octave of C major', () => {
  assert.deepEqual(lessons[0].steps.map(step => step.string), [6, 5, 4, 3, 2, 1]);
  assert.ok(lessons[0].steps.every(step => step.fret === 0));
  const scale = lessons.find(lesson => lesson.id === 'c-major');
  assert.deepEqual(scale.steps.map(step => guitarPitch(step.string, step.fret)), [48, 50, 52, 53, 55, 57, 59, 60]);
});

test('lead guitar uses one octave of E minor pentatonic and connects notes on the same string', () => {
  const scale = lessons.find(lesson => lesson.id === 'lead');
  assert.deepEqual(scale.steps.map(step => guitarPitch(step.string, step.fret)), [40, 43, 45, 47, 50, 52]);
  const riff = lessons.find(lesson => lesson.id === 'riff-drill');
  assert.deepEqual(riff.steps.map(s => s.move).filter(Boolean), ['hammer', 'slideUp', 'slideDown', 'pull']);
  for (const { steps } of lessons) {
    for (const [index, step] of steps.entries()) {
      if (!step.move) continue;
      const start = steps[index - 1];
      assert.equal(start.string, step.string);
      assert.notEqual(start.fret, step.fret);
      assert.equal(start.fret < step.fret, ['hammer', 'slideUp'].includes(step.move));
      if (step.move.startsWith('slide')) assert.equal(start.finger, step.finger);
    }
  }
});

test('open chords use the taught fingering and omit muted strings', () => {
  // Fret and finger numbers from thickest to thinnest. An x skips the string.
  const shapes = {
    Em: ['022000', '023000'],
    Am: ['x02210', 'x02310'],
    D: ['xx0232', 'xx0132'],
    G: ['320003', '210003'],
    C: ['x32010', 'x32010'],
    A: ['x02220', 'x01230'],
    E: ['022100', '023100'],
  };
  for (const [chord, [shape, fingering]] of Object.entries(shapes)) {
    const { steps } = lessons.find(lesson => lesson.chord === chord);
    const sounding = [...shape].flatMap((fret, i) => fret === 'x' ? [] : [[6 - i, Number(fret), Number(fingering[i])]]);
    assert.deepEqual(steps.map(step => [step.string, step.fret, step.finger]), sounding, chord);
    const fingers = steps.map(step => step.finger).filter(Boolean);
    assert.equal(new Set(fingers).size, fingers.length, chord);
  }
});
