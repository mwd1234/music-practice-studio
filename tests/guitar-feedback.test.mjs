import test from 'node:test';
import assert from 'node:assert/strict';
import { chordSignature, correctionFor, maxCorrections, readCorrections, recognize } from '../app/js/input/guitar-feedback.js';

function hit(gain = 1) {
  const levels = new Float32Array(130);
  levels[40] = 0.7 * gain;
  levels[47] = 0.35 * gain;
  levels[55] = 0.22 * gain;
  return {
    chord: 'Em', tones: chordSignature(levels, levels[40]),
    evidence: { direction: 'down', ratio: 1.1, gap: 17, span: 85, brightness: -.5 },
  };
}

test('feedback transfers to a similar strum at another gain and leaves unrelated hits alone', () => {
  const sample = hit();
  const labels = [correctionFor(sample, 'E', 'up')];
  const next = hit(.4);
  next.tones[55 - 36] += 5;
  next.evidence.gap += 1;
  next.evidence.brightness -= .1;
  const corrected = { chord: 'E', stroke: 'up', raw: 'down', learned: true };
  assert.deepEqual(recognize(next, null, labels), corrected);
  assert.deepEqual(recognize(next, null, []), { chord: 'Em', stroke: 'down', raw: 'down', learned: false });
  assert.equal(recognize({ ...next, chord: 'C' }, null, labels).learned, false);
  next.evidence.gap += 14;
  assert.deepEqual(recognize(next, null, labels), { ...corrected, stroke: 'down' });
  next.tones.reverse();
  assert.equal(recognize(next, null, labels).learned, false, 'same raw guess with unrelated spectrum');
});

test('independent chord and direction labels leave calibration and standard results intact', () => {
  const sample = hit();
  sample.evidence.ratio = 1.04;
  const profile = { down: { gap: 17, brightness: -.45 }, up: { gap: 14, brightness: .3 } };
  const chord = correctionFor(sample, 'E', null);
  const stroke = correctionFor(sample, null, 'up');
  assert.equal(chord.sweep, null);
  assert.equal(recognize(sample, null, [chord]).stroke, null);
  assert.equal(recognize(sample, profile, [chord]).stroke, 'down');
  assert.deepEqual(recognize(sample, profile, [stroke]), { chord: 'Em', stroke: 'up', raw: 'down', learned: true });
  assert.equal(recognize(sample, null, [chord, stroke]).chord, 'E');
  sample.evidence.direction = 'up';
  assert.equal(recognize(sample, null, [stroke]).stroke, null, 'the other sweep order is independent');
  sample.chord = null;
  assert.equal(correctionFor(sample, null, 'up'), null, 'unknown chords need a label before teaching direction');
  const label = correctionFor(sample, 'G', 'down');
  assert.equal(recognize(sample, profile, []).stroke, null);
  assert.equal(recognize(sample, profile, [label]).stroke, 'down');
});

test('reject invalid, lone-pitch and unlabelled examples and bound persisted measurements', () => {
  const sample = hit();
  const levels = new Float32Array(130);
  levels[40] = levels[52] = 1;
  assert.equal(chordSignature(levels, 1), null);
  assert.equal(correctionFor(sample, 'Bm', null), null);
  assert.equal(correctionFor(sample, null, null), null);
  assert.equal(correctionFor({ ...sample, evidence: null }, 'C', 'down'), null);
  const observed = { ...sample, recordings: new Float32Array(20) };
  const label = correctionFor(observed, 'G', 'up');
  assert.deepEqual(Object.keys(label), ['source', 'tones', 'chord', 'stroke', 'sweep']);
  const bad = [null, 3, {}, { ...label, tones: [100, 50] }, { ...label, source: 'H' }, { ...label, sweep: {} }];
  assert.deepEqual(readCorrections(bad), []);
  assert.deepEqual(readCorrections({}), []);
  assert.equal(readCorrections(Array(maxCorrections + 5).fill(label)).length, maxCorrections);
});
