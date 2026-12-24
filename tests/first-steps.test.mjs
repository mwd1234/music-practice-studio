import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileSong, TPQ } from '../app/js/music/song.js';

const score = compileSong(JSON.parse(readFileSync(new URL('../app/songs/first-steps.json', import.meta.url), 'utf8')));

test('First Steps starts on middle C and stays in one three-finger position per hand', () => {
  assert.equal(score.notes[0].midi, 60);
  const keys = { left: [52, 50, 48], right: [60, 62, 64] };
  for (const note of score.notes) {
    assert.equal(note.midi, keys[note.hand][note.finger - 1], `Measure ${note.measure + 1}, ${note.hand} finger ${note.finger}`);
    assert.ok([1, 2, 4].includes((note.endTick - note.tick) / TPQ));
    assert.equal(note.pedalEnd, note.end, 'adjacent notes should sound separately');
  }
});

test('First Steps teaches each pattern alone, combines them in time and ends on two Cs', () => {
  const [right, left, together] = score.song.sections.map(({ from, to }) =>
    score.steps.filter(step => step.measure + 1 >= from && step.measure + 1 <= to));
  for (const [hand, solo] of Object.entries({ right, left })) {
    assert.deepEqual(solo.map(step => step.notes.map(n => n.hand)), Array(5).fill([hand]));
    assert.deepEqual(solo.map(step => step.notes[0].finger), [1, 2, 3, 2, 1]);
    const pattern = notes => notes.map(n => [n.midi, (n.endTick - n.tick) / TPQ]);
    assert.deepEqual(pattern(together.slice(0, solo.length).map(step => step.notes.find(n => n.hand === hand))),
      pattern(solo.map(step => step.notes[0])));
  }
  assert.equal(together.length, 10);
  for (const { notes } of together.slice(0, -1)) {
    assert.deepEqual(notes.map(n => n.hand), ['left', 'right']);
    assert.equal(notes[0].finger, notes[1].finger);
  }
  assert.deepEqual(together.at(-1).notes.map(n => [n.midi, n.endTick - n.tick]), [[48, 4 * TPQ], [60, 4 * TPQ]]);
});
