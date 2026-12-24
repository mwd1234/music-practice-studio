import test from 'node:test';
import assert from 'node:assert/strict';
import { createChordRecognizer, microphoneFrameSize } from '../app/js/input/chords.js';
import { calibrationKeys } from '../app/js/input/profile.js';
import { profiles } from '../app/js/input/piano-profiles.js';

test('an unpitched attack gives one unclear result without guessing the requested keys', () => {
  const read = createChordRecognizer(48000);
  const samples = new Float32Array(microphoneFrameSize(48000));
  const events = [];
  let lookups = 0;
  for (let i = 0; i < 65; i++) {
    // A DC offset exceeds the level threshold but contains no pitches.
    samples.fill(i < 4 || i > 42 ? 0 : 0.005);
    const result = read(samples, i * 0.012, () => {
      lookups++;
      return [60, 64, 67];
    }, true);
    if ('strike' in result) events.push(result.strike);
    assert.deepEqual(result.presses, []);
    assert.deepEqual(result.pitches, []);
  }
  assert.equal(lookups, 1);
  assert.deepEqual(events, [{ heard: [], uncertain: [] }]);
});

test('a calibrated room floor and an interrupted check cannot submit a stale attack', () => {
  const samples = new Float32Array(microphoneFrameSize(48000)).fill(0.005);
  const keys = profiles.at(-1).filter(([midi]) => calibrationKeys.includes(midi));
  const calibrated = createChordRecognizer(48000, { noise: 0.003, cents: 0, keys });
  const interrupted = createChordRecognizer(48000);
  for (let i = 0; i < 24; i++) {
    const now = i * 0.012;
    assert.ok(!('strike' in calibrated(samples, now, [], true)));
    assert.ok(!('strike' in interrupted(samples, now, [], i !== 3)));
  }
});
