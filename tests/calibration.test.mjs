import test from 'node:test';
import assert from 'node:assert/strict';
import { createCalibration } from '../app/js/input/calibration.js';
import { microphoneFrameSize, missedMicFrames } from '../app/js/input/chords.js';
import { calibrationKeys, personalShape, readCalibration } from '../app/js/input/profile.js';

// Supply level readings and spectrum measurements independently, with no
// audio device, decoder, recording or generated tones in these unit tests.
function setup(keys = [48, 60, 76]) {
  const levels = new Float32Array(130);
  const read = createCalibration(48000, keys, () => () => levels);
  const samples = new Float32Array(8192);
  let tick = 0;
  function feed(duration, rms = 0, midi = null, cents = 0) {
    samples.fill(rms);
    let state;
    for (let i = 0; i < duration; i += 12) {
      state = read(samples, ++tick * 0.012, { midi, cents });
    }
    return state;
  }
  function note(midi, cents, other = null) {
    levels.fill(0);
    levels[midi] = 0.5;
    levels[midi + 12] = 1;
    levels[midi + 19] = 0.125;
    if (other !== null) levels[other] = 0.8;
    return feed(230, 0.08, midi, cents);
  }
  return { feed, note };
}

test('a delayed mic poll still provides separate readings during the calibration attack', () => {
  const rate = 48000;
  const data = new Float32Array(microphoneFrameSize(rate));
  const levels = new Float32Array(130);
  levels[48] = 1;
  const measure = createCalibration(rate, [48], () => () => levels);
  const quiet = { midi: null, cents: 0 };
  const note = { midi: 48, cents: 12 };
  for (let i = 0; i < 100; i++) measure(data, i * 0.012, quiet);
  data.fill(0.08, -rate * 0.012);
  assert.equal(measure(data, 1.2, note).phase, 'hold');
  data.fill(0.08, -rate * 0.18);
  missedMicFrames(data, rate, 1.2, 1.368, (frame, time) => measure(frame, time, note));
  assert.equal(measure(data, 1.368, note).profile?.cents, 12);
});

test('the room measurement restarts after noise or clipping and ignores quiet outliers', () => {
  const { feed, note } = setup([60]);
  assert.equal(feed(640, 0.001).phase, 'quiet');
  assert.equal(feed(100, 0.03).phase, 'noisy');
  assert.equal(feed(620, 0.001).phase, 'quiet');
  assert.equal(feed(50, 1).phase, 'clipping');
  assert.equal(feed(600, 0.001).phase, 'quiet');
  assert.equal(feed(50, 0.006).phase, 'quiet');
  assert.equal(feed(380, 0.001).phase, 'ready');
  assert.equal(feed(250, 0.002, 60).phase, 'ready', 'too close to the room level');
  assert.ok(Math.abs(note(60, -15).profile.noise - 0.001) < 1e-6);
});

test('bad strikes leave the same key waiting for another attempt', () => {
  const { feed, note } = setup();
  assert.equal(feed(1000).phase, 'ready');
  const wrongOctave = note(60, 0);
  assert.equal(wrongOctave.phase, 'wrong');
  assert.equal(wrongOctave.heard, 60);
  assert.equal(feed(150).phase, 'ready');
  const chord = note(48, -7, 52);
  assert.equal(chord.phase, 'wrong');
  assert.equal(chord.heard, null);
  assert.equal(feed(150).phase, 'ready');
  assert.equal(feed(50, 0.07, 48).phase, 'hold');
  assert.equal(feed(60, 1, 48).phase, 'clipping');
  assert.equal(feed(150).phase, 'ready');
  assert.equal(feed(200, 0.08).phase, 'wrong', 'no pitch lock');
  assert.equal(feed(150).index, 0);
  assert.equal(note(48, 0).index, 1);
});

test('one stable strike per key yields normalized profiles and a robust tuning offset', () => {
  const { feed, note } = setup();
  feed(1000);
  const first = note(48, -13);
  assert.equal(first.phase, 'release');
  assert.equal(first.profile, null);
  assert.equal(feed(900, 0.035, 48).index, 1);
  assert.equal(feed(400, 0.003, 48).phase, 'ready', 'a fading string cannot start a second capture');
  assert.equal(note(60, -11).index, 2);
  feed(150);
  const last = note(76, 31);
  assert.equal(last.phase, 'done');
  assert.equal(last.index, 3);
  assert.deepEqual(last.profile, {
    noise: 0,
    cents: -11,
    keys: [48, 60, 76].map(m => [m, 500, 1000, 125, 0, 0, 0, 0, 0, 0, 0]),
  });
  assert.deepEqual(feed(200, 1), last, 'further readings cannot alter the draft');
});

test('stored measurements are checked as one complete profile before use', () => {
  const profile = { cents: -13, noise: 0.001, keys: calibrationKeys.map(m => [m, 1000, 500, 250, 0, 0, 0, 0, 0, 0, 0]) };
  const record = { version: 1, enabled: false, profile };
  const read = value => readCalibration(JSON.stringify(value));
  assert.deepEqual(read(record), { enabled: false, profile });
  assert.equal(readCalibration('{'), null);
  for (const invalid of [
    { version: 2 }, { enabled: 'true' }, { profile: null },
    { profile: { ...profile, cents: 50 } }, { profile: { ...profile, noise: -1 } },
    { profile: { ...profile, keys: profile.keys.slice(1) } },
    { profile: { ...profile, keys: profile.keys.toReversed() } },
  ]) assert.equal(read({ ...record, ...invalid }), null);
  profile.keys[2][1] = NaN;
  assert.equal(read(record), null);
});

test('the personal template uses exact measurements and interpolates only inside their range', () => {
  const rows = [[48, 1000, 300], [55, 1000, 440], [60, 500, 1000]];
  assert.equal(personalShape(47, rows), null);
  assert.deepEqual(personalShape(48, rows), [1000, 300]);
  assert.deepEqual(personalShape(53, rows), [1000, 400]);
  assert.deepEqual(personalShape(60, rows), [500, 1000]);
  assert.equal(personalShape(61, rows), null);
});
