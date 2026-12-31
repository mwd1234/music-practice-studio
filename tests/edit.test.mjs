import test from 'node:test';
import assert from 'node:assert/strict';
import { addNote, removeNote } from '../app/js/music/edit.js';
import { compileSong, TPQ } from '../app/js/music/song.js';

/** @param {import('../app/js/music/song.js').SongMeasure[]} measures @returns {import('../app/js/music/song.js').Song} */
const song = (...measures) => ({
  format: 'piano-practice/song', version: 1, id: 'test', title: 'Test', tempo: { bpm: 60 }, measures,
});
const right = /** @type {const} */ ({ measure: 0, hand: 'right', beat: 1, pitch: 'Eb5', duration: 1 });
const bass = /** @type {import('../app/js/music/song.js').SongVoice} */ ({
  staff: 'lower', events: [{ type: 'whole', notes: [{ pitch: 'C3' }] }],
});
const treble = /** @type {import('../app/js/music/song.js').SongVoice} */ ({
  staff: 'upper', events: [{ type: 'measure' }],
});

test('add the missing right hand on beat one without moving later notes or changing the input', () => {
  const bar = song({ voices: [bass, { staff: 'upper', events: [
    { type: 'half' }, { type: 'half', notes: [{ pitch: 'F5', finger: 4 }] },
  ] }] }).measures[0];
  const original = song(bar, bar);
  const snapshot = structuredClone(original);
  const next = addNote(original, right);
  assert.deepEqual(next.notes.map(n => [n.hand, n.midi, n.start, n.end]), [
    ['left', 48, 0, 4], ['right', 75, 0, 1], ['right', 77, 2, 4], ['left', 48, 4, 8], ['right', 77, 6, 8],
  ]);
  assert.deepEqual(next.song.measures[0].voices[1].events, [
    { type: 'quarter', notes: [{ pitch: 'Eb5' }] }, { type: 'quarter' }, bar.voices[1].events[1],
  ]);
  assert.deepEqual(next.song.measures[1], bar);
  assert.deepEqual(original, snapshot);
});

test('fractional, dotted and tied lengths work even when the whole upper staff was missing', () => {
  const original = song({ voices: [bass] });
  for (const duration of [0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3, 4]) {
    const next = addNote(original, { ...right, duration });
    assert.equal(next.notes.length, 2);
    assert.equal(next.notes[1].staff, 'upper');
    assert.equal(next.notes[1].endTick, duration * TPQ);
    assert.equal(next.ticks, 4 * TPQ);
  }
});

test('chords take priority over a free voice and removal preserves other heads and fingering', () => {
  const original = song({ voices: [treble, { staff: 'upper', events: [
    { type: 'quarter', notes: [{ pitch: 'G5', finger: 5 }] }, { type: 'half', dots: 1 },
  ] }, bass] });
  const next = addNote(original, right);
  assert.deepEqual(next.song.measures[0].voices[1].events[0].notes, [{ pitch: 'G5', finger: 5 }, { pitch: 'Eb5' }]);
  const added = next.notes.find(n => n.midi === 75);
  const restored = removeNote(next.song, added.id);
  assert.deepEqual(restored.song, original);
  assert.equal(next.notes.length, 3);
});

test('a new overlapping voice has hidden padding and can be reused', () => {
  const original = song({ voices: [bass] });
  const left = { ...right, hand: /** @type {const} */ ('left'), beat: 1.5, pitch: 'G3', duration: 0.75 };
  const next = addNote(original, left);
  const voices = next.song.measures[0].voices;
  assert.equal(voices.length, 2);
  assert.deepEqual(voices[0], bass);
  assert.equal(voices[1].staff, 'lower');
  assert.ok(voices[1].events.filter(e => !e.notes).every(e => e.hidden));
  assert.deepEqual(removeNote(next.song, next.notes[1].id).song, original);
  const again = addNote(next.song, { ...left, beat: 3, pitch: 'D3' });
  assert.equal(again.song.measures[0].voices.length, 2);
  assert.deepEqual(again.notes.map(n => [n.midi, n.start, n.end]), [[48, 0, 4], [55, 0.5, 1.25], [50, 2, 2.75]]);
});

test('a pickup and an inherited 6/8 meter use the actual bar length and beat unit', () => {
  const original = song(
    { time: [6, 8], pickup: true, voices: [{ staff: 'lower', events: [{ type: 'eighth', notes: [{ pitch: 'F3' }] }] }] },
    { voices: [{ staff: 'upper', events: [{ type: 'quarter' }, { type: 'half' }] }] },
  );
  assert.throws(() => addNote(original, { ...right, duration: 1.5 }), /fits in this bar/);
  const pickup = addNote(original, right);
  assert.equal(pickup.notes[1].endTick, TPQ / 2);
  const next = addNote(pickup.song, { ...right, measure: 1, beat: 2.5, duration: 3 });
  assert.deepEqual(next.notes.map(n => [n.start, n.end]), [[0, 0.5], [0, 0.5], [1.25, 2.75]]);
  assert.deepEqual(next.song.measures[1].voices[0].events, [
    { type: 'eighth', dots: 1 }, { type: 'quarter', dots: 1, notes: [{ pitch: 'Eb5' }] }, { type: 'eighth', dots: 1 },
  ]);
});

test('adding a tied chord tone and removing it keeps the original sounding note whole', () => {
  const original = addNote(song({ voices: [bass, treble] }), { ...right, duration: 2.5 });
  const next = addNote(original.song, { ...right, duration: 2.5, pitch: 'F5' });
  assert.equal(next.song.measures[0].voices.length, 2);
  assert.deepEqual(next.notes.map(n => [n.midi, n.end]), [[48, 4], [75, 2.5], [77, 2.5]]);
  assert.deepEqual(removeNote(next.song, next.notes[2].id).song, original.song);
});

test('deleting a tie across bars removes every tied head, leaving rests and unrelated notes in time', () => {
  const original = song(
    { voices: [{ staff: 'upper', events: [{ type: 'whole', notes: [{ pitch: 'F4', tie: 'start' }] }] }] },
    { voices: [{ staff: 'upper', events: [
      { type: 'quarter', notes: [{ pitch: 'F4', tie: 'both' }, { pitch: 'A4' }] },
      { type: 'half', dots: 1, notes: [{ pitch: 'F4', tie: 'stop' }] },
    ] }] },
  );
  const next = removeNote(original, compileSong(original).notes[0].id);
  assert.deepEqual(next.notes.map(n => [n.midi, n.start, n.end]), [[69, 4, 5]]);
  assert.deepEqual(next.song.measures[0].voices[0].events, [{ type: 'whole' }]);
  assert.deepEqual(next.song.measures[1].voices[0].events, [
    { type: 'quarter', notes: [{ pitch: 'A4' }] }, { type: 'half', dots: 1 },
  ]);
});

test('respect explicit hand assignments and reject overlapping spellings of the same key for that hand', () => {
  const original = song({ voices: [{ ...treble, hand: 'left' }, bass] });
  const first = addNote(original, { ...right, hand: 'left' });
  assert.equal(first.notes[1].staff, 'upper');
  assert.equal(first.notes[1].hand, 'left');
  assert.throws(() => addNote(first.song, { ...right, beat: 1.5, pitch: 'D#5', hand: 'left' }), /already plays/);
  const unison = addNote(first.song, right);
  assert.deepEqual(unison.notes.map(n => n.hand), ['left', 'left', 'right']);
});

test('the other hand can add the same key without splitting an existing tie', () => {
  const original = song(
    { voices: [
      { staff: 'upper', events: [{ type: 'whole', notes: [{ pitch: 'Eb5', tie: 'start' }] }] },
      { ...treble, hand: 'left' },
    ] },
    { voices: [{ staff: 'upper', events: [{ type: 'whole', notes: [{ pitch: 'Eb5', tie: 'stop' }] }] }] },
  );
  const next = addNote(original, { ...right, hand: 'left' });
  assert.deepEqual(next.notes.map(n => [n.hand, n.tick / TPQ, n.endTick / TPQ]).sort(), [['left', 0, 1], ['right', 0, 8]]);
  assert.equal(compileSong(original).notes[0].endTick, 8 * TPQ);
});

test('invalid edits never mutate the song', () => {
  const original = song({ voices: [bass, treble] });
  const snapshot = structuredClone(original);
  for (const bad of [{ beat: 0 }, { beat: NaN }, { beat: 5 }, { duration: 0 }, { duration: Infinity },
    { duration: 4.5 }, { pitch: 'Z5' }, { pitch: 'C9' }, { measure: -1 }, { measure: 1 }]) {
    assert.throws(() => addNote(original, { ...right, ...bad }));
  }
  assert.throws(() => removeNote(original, 17), /Select a note/);
  assert.throws(() => removeNote(original, 0), /at least one note/);
  assert.deepEqual(original, snapshot);
});
