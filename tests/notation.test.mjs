import test from 'node:test';
import assert from 'node:assert/strict';
import { compileSong, TPQ } from '../app/js/music/song.js';
import { accidentalColumns, accidentalsIn, fingerColumns, layoutScore, tupletGroups, tupletMarks, voiceNudges } from '../app/js/notation/layout.js';

/** @param {any[]} voices */
const compile = (...voices) => compileSong({
  format: 'piano-practice/song', version: 1, id: 'test', title: 'Test', tempo: { bpm: 60 }, measures: [{ time: [4, 4], voices }],
});
/** @param {any[]} voices */
const measure = (...voices) => compile(...voices).measures[0];
const upper = (...events) => ({ staff: 'upper', events: events.map(([type, pitches, extra]) => ({ type, ...(pitches && { notes: pitches.split(' ').map(pitch => ({ pitch })) }), ...extra })) });
const triplet = { tuplet: [3, 2] };

test('triplets are numbered beat by beat, whichever note comes first', () => {
  const sizes = events => tupletGroups(measure(upper(...events))).map(g => [g.length, g.reduce((sum, e) => sum + e.ticks, 0) / TPQ]);
  const swing = [['quarter', 'C5', triplet], ['eighth', 'D5', triplet]];
  assert.deepEqual(sizes([...swing, ...swing, ...swing, ...swing]), [[2, 1], [2, 1], [2, 1], [2, 1]]);
  const reversed = [...swing].reverse();
  assert.deepEqual(sizes([...reversed, ...reversed, ['half', 'C5']]), [[2, 1], [2, 1]]);
  assert.deepEqual(sizes([['16th', 'C5', triplet], ['16th', 'D5', triplet], ['eighth', 'E5', triplet], ['eighth', 'F5', triplet], ['half', 'C5', { dots: 1 }]]), [[4, 1]]);
  const six = Array.from({ length: 6 }, () => ['16th', 'C5', { tuplet: [6, 4] }]);
  assert.deepEqual(sizes([...six, ...six, ['half', 'C5']]), [[6, 1], [6, 1]]);
});

test('two voices struck a step apart are drawn side by side, and a shared note is not moved', () => {
  const nudged = (a, b) => [...voiceNudges(measure(a, b)).keys()].map(e => [e.voice, e.tick / TPQ]);
  assert.deepEqual(nudged(upper(['whole', 'A4']), upper(['whole', 'G4'])), [[1, 0]]);
  assert.deepEqual(nudged(upper(['half', 'A4'], ['half', 'C5']), upper(['half', 'F4'], ['half', 'B4'])), [[1, 2]]);
  assert.deepEqual(nudged(upper(['whole', 'A4']), upper(['whole', 'A4'])), []);
  assert.deepEqual(nudged(upper(['whole', 'A4']), upper(['quarter', 'A4'], ['half', null, { dots: 1 }])), [[1, 0]]);
  assert.deepEqual(nudged(upper(['whole', 'E5']), upper(['whole', 'G4'])), []);
});

test('accidentals in two voices do not share a place', () => {
  const bar = measure(upper(['whole', 'C#5']), upper(['whole', 'A#4']));
  assert.deepEqual([...accidentalColumns(bar, accidentalsIn(bar)).values()], [0, 1]);
});

test('a triplet joined by its own beam is only numbered, and any other gets a bracket', () => {
  const beamed = (...voices) => tupletMarks(measure(...voices)).map(m => [m.beamed, m.below]);
  const three = [['eighth', 'C4', triplet], ['eighth', 'E4', triplet], ['eighth', 'G4', triplet]];
  assert.deepEqual(beamed(upper(...three, ['half', 'C5', { dots: 1 }])), [[true, false]]);
  assert.deepEqual(beamed(upper(['quarter', 'G5', triplet], ['eighth', 'F5', triplet], ['half', 'C5', { dots: 1 }])), [[false, false]]);
  assert.deepEqual(beamed(upper(['eighth', null, triplet], ['eighth', 'D5', triplet], ['eighth', 'E5', triplet], ['half', 'C5', { dots: 1 }])), [[false, false]]);
  // The lower of two voices is marked underneath, away from the other one.
  assert.deepEqual(beamed(upper(['whole', 'C6']), upper(['quarter', 'G4', triplet], ['eighth', 'F4', triplet], ['half', 'E4', { dots: 1 }])), [[false, true]]);
});

test('triplet numbers stay on the page and clear of finger numbers, however high the notes', () => {
  const song = compile(upper(['quarter', 'C7', triplet], ['eighth', 'E7', triplet], ['half', 'C5', { dots: 1 }]));
  const [bar] = song.measures, fingering = new Map(bar.events.flatMap(e => e.heads.map(h => [h.noteId, 5])));
  for (const fingers of [null, fingering]) {
    const [mark] = tupletMarks(bar, fingers), [column] = fingerColumns(bar, fingers);
    const { top } = layoutScore(song, 60, fingers);
    assert.ok(top.upper - mark.lift - 12 >= 22, 'below the measure number');
    if (column) assert.ok(mark.lift >= column.lift + 14);
  }
});

test('a head moved aside and the signs before the next note have room', () => {
  const gap = (...voices) => {
    const { columns } = layoutScore(compile(...voices), 20, null).measures[0];
    return columns[1].x - columns[0].x;
  };
  const rest = ['half', null, { dots: 1 }];
  const plain = gap(upper(['eighth', 'A4'], ['eighth', 'C5'], rest));
  const sharp = gap(upper(['eighth', 'A4'], ['eighth', 'C#5'], rest));
  const lower = upper(['eighth', 'G4'], ['eighth', 'E4'], rest);
  assert.ok(sharp > plain);
  assert.ok(gap(upper(['eighth', 'A4'], ['eighth', 'C#5'], rest), lower) >= sharp + 14);
  assert.ok(gap(upper(['eighth', 'A4'], ['eighth', 'C#5 A#4'], rest)) >= sharp + 12);
});

test('note names and finger numbers keep clear of a beam that hangs past its own notes', () => {
  // The low A would point its stem up alone, but its beam is below the staff.
  const low = compile(upper(...['A4', 'C5', 'E5'].map(p => ['16th', p, triplet]), ...['A5', 'C6', 'E6'].map(p => ['16th', p, triplet]), ['half', 'C5', { dots: 1 }]));
  const { top, labels } = layoutScore(low, 60, null);
  const beam = 42.5 - 3 * 6.25;
  assert.ok(labels.upper - 11 - (top.upper + 50) >= beam + 16, 'the number under the beam is above the names');
  const high = measure(upper(...['A3', 'C4', 'A4', 'E5'].map(p => ['16th', p]), ['half', 'C5', { dots: 1 }]));
  const fingering = new Map(high.events.flatMap(e => e.heads.map(h => [h.noteId, 1])));
  const lifts = fingerColumns(high, fingering).slice(0, 4).map(c => c.lift);
  assert.ok(Math.min(...lifts) >= 7 * 6.25 + 42.5 - 50, 'fingers sit over the beam');
});
