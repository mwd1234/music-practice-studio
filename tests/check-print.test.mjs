import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPrint } from '../app/js/music/check-print.js';
import { compileSong } from '../app/js/music/song.js';
import { splitSystems } from '../app/js/music/printed-bars.js';
import { matchImages } from '../app/js/music/image-check.js';

const note = (pitch, type = 'quarter') => ({ type, notes: [{ pitch }] });
function measure() {
  return { time: [3, 4], voices: [
    { staff: 'upper', events: [note('E4', 'half'), note('G4')] },
    { staff: 'lower', events: [note('C3'), note('E3'), note('G3')] },
  ] };
}

/** @returns {import('../app/js/music/song.js').Song} */
function score(...measures) {
  return { format: 'piano-practice/song', version: 1, id: 'test', title: 'Test',
    tempo: { bpm: 96 }, measures: measures.length ? measures : [measure()] };
}
const glyph = (x, y, kind = 'filled') => ({ x, y, kind });
const box = { left: 0.1, right: 0.9, top: 0.1, bottom: 0.9 };

/** @returns {import('../app/js/music/printed-bars.js').PrintedBar} */
function printed(first = true) {
  const clefs = first ? [glyph(12, 36, 'treble'), glyph(12, 68, 'bass')] : [];
  return { page: 2, space: 4, upper: 40, lower: 80, box, first, obscured: false, curves: [],
    glyphs: [...clefs, glyph(30, 40, 'half'), glyph(70, 36),
      glyph(30, 74), glyph(50, 70), glyph(70, 66)] };
}

test('a missed chord is rebuilt at the existing onset, with an independent backup', () => {
  const input = score();
  input.measures[0].voices[0].events[0] = { type: 'half', hidden: true };
  const bar = printed();
  bar.glyphs.push(glyph(30, 36, 'half'));
  const before = structuredClone(input);
  const { song, check } = checkPrint(input, [bar]);
  assert.deepEqual(input, before);
  assert.deepEqual(check.bars[0].original, before.measures[0]);
  assert.equal(check.bars[0].page, 2);
  assert.match(check.bars[0].fixes[0], /Added E4 \+ G4/);
  const first = song.measures[0].voices[0].events[0];
  assert.deepEqual(first, { type: 'half', notes: [{ pitch: 'E4' }, { pitch: 'G4' }] });
  assert.equal(compileSong(song).ticks, compileSong(before).ticks);
  first.notes[0].pitch = 'B4';
  assert.deepEqual(check.bars[0].original, before.measures[0]);
});

test('a single missing head preserves its chord partner, finger and the rest of the bar', () => {
  const input = score(), bar = printed();
  input.measures[0].voices[0].events[1].notes[0].finger = 3;
  bar.glyphs.push(glyph(70, 40));
  const { song } = checkPrint(input, [bar]);
  assert.deepEqual(song.measures[0].voices[0].events[1].notes, [{ pitch: 'E4' }, { pitch: 'G4', finger: 3 }]);
  assert.deepEqual(song.measures[0].voices[1], input.measures[0].voices[1]);
});

test('the key signature supplies a missing flat and a local natural overrides it', () => {
  const m = { ...measure(), key: -1 };
  m.voices[0].events[1] = note('B4');
  const bar = printed();
  bar.glyphs[3].y = 32;
  bar.glyphs.push(glyph(20, 32, 'flat'), glyph(20, 76, 'flat'));
  const fixed = checkPrint(score(m), [bar]);
  assert.match(fixed.check.bars[0].fixes[0], /B4 → Bb4/);
  bar.glyphs.push(glyph(65, 32, 'natural'));
  assert.deepEqual(checkPrint(score(m), [bar]).song, score(m));
});

test('cancellation and a spurious second rest are repaired together and only once', () => {
  const first = printed(), second = printed(false), third = printed();
  first.glyphs.push(glyph(20, 32, 'flat'), glyph(20, 76, 'flat'));
  second.glyphs.push(glyph(20, 32, 'natural'), glyph(20, 76, 'natural'));
  const extra = { staff: 'upper', events: [{ type: 'measure' }] };
  const m = { ...measure(), voices: [...measure().voices, extra] };
  const input = score({ ...measure(), key: -1 }, m, { ...measure(), key: 0 });
  const printedBars = [first, second, third];
  const { song, check } = checkPrint(input, printedBars);
  assert.equal(check.bars[1].fixes.length, 2);
  assert.deepEqual(song.measures[1], { ...measure(), key: 0 });
  const again = checkPrint(song, printedBars);
  assert.deepEqual(again.song, song);
  assert.ok(again.check.bars.every(b => !b.flags.length && !b.fixes.length));
});

test('only a level arc between consecutive identical pitches restores a tie', () => {
  const m = measure(), bar = printed();
  m.voices[0].events[1] = note('E4');
  bar.glyphs[3].y = 40;
  bar.curves.push({ x1: 35, x2: 69, y1: 41, y2: 41, cx1: 40, cx2: 64, cy1: 44, cy2: 44 });
  const original = score(m);
  const { song, check } = checkPrint(original, [bar]);
  assert.match(check.bars[0].fixes[0], /tie/);
  assert.equal(compileSong(song).notes.length, 4);
  assert.equal(compileSong(original).notes.length, 5);
  bar.curves[0].y2 = 43;
  const slur = checkPrint(original, [bar]);
  assert.deepEqual(slur.song, original);
  assert.match(slur.check.bars[0].flags[0], /slurs/);
});

test('only remove a false dynamic when all symbols can be read and no dynamic is present', () => {
  const m = { ...measure(), directions: [{ kind: 'dynamic', value: 'p' }, { kind: 'tempo', value: 88 }] };
  const bar = printed();
  assert.deepEqual(checkPrint(score(m), [bar]).song.measures[0].directions, [m.directions[1]]);
  bar.obscured = true;
  assert.deepEqual(checkPrint(score(m), [bar]).song, score(m));
  bar.obscured = false;
  bar.glyphs.push(glyph(26, 50, 'dynamic'));
  assert.deepEqual(checkPrint(score(m), [bar]).song, score(m));
});

test('ambiguous rhythms, voices, missing bars and misread clefs never trigger partial fixes', () => {
  const input = score();
  input.measures[0].voices[0].events[1].notes[0].pitch = 'A4';
  const dotted = printed(), obscured = printed(), lost = printed(), shifted = printed();
  dotted.glyphs.push(glyph(36, 38, 'dot'));
  obscured.obscured = true;
  lost.glyphs.pop();
  shifted.glyphs[2].x += 6;
  for (const bars of [[], [dotted], [obscured], [lost], [shifted], [printed(), printed()]]) {
    const result = checkPrint(input, bars);
    assert.deepEqual(result.song, input);
    assert.ok(result.check.bars[0].flags.length);
  }
  const overlap = structuredClone(input);
  overlap.measures[0].voices.push(overlap.measures[0].voices[0]);
  assert.deepEqual(checkPrint(overlap, [printed()]).song, overlap);
  const wrong = printed();
  wrong.glyphs[0].kind = 'bass';
  const two = score(input.measures[0], input.measures[0]);
  const result = checkPrint(two, [wrong, printed(false)]);
  assert.ok(result.check.bars.every(b => b.flags.length && !b.fixes.length));
  assert.deepEqual(result.song, two);
});

test('one image reading flags missing positions per hand and never changes playback', () => {
  const input = score();
  const image = { ...box, page: 1, upper: [0, 2], lower: [3, 5, 7] };
  assert.deepEqual(checkPrint(input, [image]).check.bars[0].flags, []);
  const { song, check } = checkPrint(input, [{ ...image, upper: [0, 2, 4], lower: null }]);
  assert.deepEqual(song, input);
  assert.equal(check.bars[0].method, 'image');
  assert.match(check.bars[0].flags[0], /Right hand.*missing/);
  assert.match(check.bars[0].flags[1], /Left hand/);
});

function imageMeasure() {
  const chord = (x, steps, open = false) => ({ x, steps, open, confidence: 0.95, clear: true });
  return { page: 1, ...box, upper: [0, 2, 2], lower: [3, 5, 7], evidence: {
    upper: [chord(30, [0, 2], true), chord(70, [2])],
    lower: [chord(30, [3]), chord(50, [5]), chord(70, [7])],
    first: false, space: 4,
  } };
}

test('two visual readings restore a hidden chord once and preserve both the draft and its rhythm', () => {
  const input = score();
  input.measures[0].voices[0].events[0] = { type: 'half', hidden: true };
  const before = structuredClone(input);
  const a = imageMeasure(), b = imageMeasure();
  for (const chord of [...b.evidence.upper, ...b.evidence.lower]) chord.x *= 1.2;
  b.evidence.space *= 1.2;
  const bars = matchImages([a], [b]);
  const { song, check } = checkPrint(input, bars);
  assert.deepEqual(input, before);
  assert.deepEqual(check.bars[0].original, input.measures[0]);
  assert.deepEqual(check.bars[0].fixes, ['R · Beat 1 · Added E4 + G4']);
  assert.deepEqual(check.bars[0].flags, []);
  assert.equal(compileSong(song).ticks, compileSong(input).ticks);
  assert.equal(compileSong(song).notes.length, 6);
  assert.deepEqual(checkPrint(song, bars).check.bars[0].fixes, []);
});

test('an image cannot overwrite a chord on weak, misaligned or ambiguous evidence', () => {
  const input = score();
  const a = imageMeasure();
  const alterations = [
    b => { b.page++; }, b => { b.left += 0.38; },
    b => { b.evidence.upper[0].confidence = 0.64; },
    b => { b.evidence.upper[0].steps = [0, 3]; },
    b => { b.evidence.upper[0].open = false; },
    b => { b.evidence.upper[0].clear = false; },
    b => { b.evidence.lower[0].x += 8; },
    b => { b.evidence.lower.pop(); },
  ];
  for (const alter of alterations) {
    const b = imageMeasure();
    alter(b);
    const { song, check } = checkPrint(input, matchImages([a], [b]));
    assert.deepEqual(song, input);
    assert.ok(check.bars[0].flags.length);
  }
  for (const pitch of ['Eb4', 'C4']) {
    const draft = score();
    draft.measures[0].voices[0].events[0].notes = [{ pitch }, { pitch: 'G4' }, { pitch: 'A4' }];
    assert.deepEqual(checkPrint(draft, matchImages([a], [a])).song, draft);
  }
});

test('the image check notices a swapped beat even when both pitches are present', () => {
  const a = imageMeasure();
  a.evidence.lower[0].steps = [5];
  a.evidence.lower[1].steps = [3];
  a.evidence.upper[0].steps = [0];
  a.upper = [0, 2];
  const { song, check } = checkPrint(score(), matchImages([a], [a]));
  assert.deepEqual(song, score());
  assert.match(check.bars[0].flags[0], /Left hand positions/);
});

test('only an exact, repeated pitch within a single chord can be removed', () => {
  const input = score(), a = imageMeasure();
  const notes = input.measures[0].voices[0].events[0].notes;
  notes.push({ pitch: 'G4' }, { pitch: 'G4' });
  const bars = matchImages([a], [structuredClone(a)]);
  const { song, check } = checkPrint(input, bars);
  assert.equal(song.measures[0].voices[0].events[0].notes.length, 2);
  assert.match(check.bars[0].fixes[0], /duplicate G4/);
  notes[2].pitch = 'B4';
  assert.deepEqual(checkPrint(input, bars).song, input);
});

test('only matching beams and a second hand confirming every attack can resolve overlapping quarters', () => {
  const input = score({
    time: [2, 4], voices: [
      { staff: 'upper', events: [note('E4'), note('G4')] },
      { staff: 'upper', events: [{ type: 'eighth', hidden: true }, note('F4'), { type: 'eighth', hidden: true }] },
      { staff: 'lower', events: ['C3', 'E3', 'G3', 'E3'].map(p => note(p, 'eighth')) },
    ],
  });
  const row = (steps, beam = -1) => steps.map((step, i) => ({
    x: 20 + i * 14, steps: [step], clear: true, open: false, confidence: 0.92, beamToNext: i === beam,
  }));
  const a = { page: 1, ...box, upper: [0, 1, 2], lower: [3, 5, 7, 5],
    evidence: { upper: row([0, 1, 2], 0), lower: row([3, 5, 7, 5]), first: false, space: 5 } };
  const b = structuredClone(a);
  const { song, check } = checkPrint(input, matchImages([a], [b]));
  assert.deepEqual(song.measures[0].voices[0].events, [note('E4', 'eighth'), note('F4', 'eighth'), note('G4')]);
  assert.deepEqual(song.measures[0].voices[1], input.measures[0].voices[2]);
  assert.equal(song.measures[0].voices.length, 2);
  assert.match(check.bars[0].fixes[0], /beamed eighth/);
  b.evidence.upper[0].beamToNext = false;
  const unclear = checkPrint(input, matchImages([a], [b]));
  assert.deepEqual(unclear.song, input);
  assert.match(unclear.check.bars[0].flags[0], /overlapping voices/);
  b.evidence.upper[0].beamToNext = true;
  b.evidence.lower[1].x += 8;
  assert.deepEqual(checkPrint(input, matchImages([a], [b])).song, input);
});

test('bar geometry merges double rules, keeps page coordinates and rejects unplaced notes', () => {
  const lines = [24, 28, 32, 36, 40, 64, 68, 72, 76, 80].map(y => ({ x1: 10, x2: 190, y1: y, y2: y }));
  for (const x of [100, 102]) lines.push({ x1: x, x2: x, y1: 24, y2: 80 });
  const marks = { lines, glyphs: [glyph(40, 40), glyph(120, 70)], curves: [], obscured: [] };
  const size = { width: 200, height: 110 };
  const bars = splitSystems(marks, size, 3);
  assert.equal(bars.length, 2);
  assert.equal(bars[1].box.left, 0.5);
  assert.equal(bars[1].page, 3);
  assert.equal(bars[1].first, false);
  marks.glyphs.push(glyph(20, 108));
  assert.deepEqual(splitSystems(marks, size, 3), []);
});
