import test from 'node:test';
import assert from 'node:assert/strict';
import { createStrumRecognizer } from '../app/js/input/guitar-chords.js';

// Two isolated pitches with smooth envelopes. The second attack arrives
// while the first string is ringing, without a click from cutting it off.
function listen(second, resume = 0) {
  const rate = 48000, frame = 16384;
  const samples = new Float32Array(frame + rate * 2);
  for (const [at, frequency, gain] of [[120, 330, 0.04], [second, 440, 0.16]]) {
    const start = frame + Math.round(rate * at / 1000);
    for (let i = 0; i < rate / 2; i++) {
      const envelope = Math.min(1, i / (rate * 0.004), (rate / 2 - i) / (rate * 0.05));
      samples[start + i] += gain * envelope * Math.sin(2 * Math.PI * frequency * i / rate);
    }
  }
  const read = createStrumRecognizer(rate, null, true);
  const hits = [];
  for (let ms = 0; ms < 2000; ms += 12) {
    if (ms > 516 && ms < resume) continue;
    const i = Math.round(ms * rate / 1000);
    const hit = read(samples.subarray(i, i + frame), ms / 1000);
    if (hit) hits.push({ chord: hit.chord, stroke: hit.stroke, at: Math.round(ms - hit.delay * 1000), tones: hit.tones });
  }
  return hits;
}

test('a new pick just before or on the recheck poll preserves both single-string attack times', () => {
  assert.deepEqual(listen(500).map(h => [h.chord, h.stroke, h.at]), [[null, null, 126], [null, null, 498]]);
  assert.deepEqual(listen(520).map(h => [h.chord, h.stroke, h.at]), [[null, null, 126], [null, null, 522]]);
});

test('a pick during a missed poll cannot add its pitch to the previous feedback', () => {
  const normal = listen(520);
  assert.equal(normal[0].tones, null);
  const delayed = listen(520, 720);
  assert.deepEqual(delayed[0], normal[0]);
  assert.equal(delayed.length, 2);
});

test('a delayed recheck needs a full window of the original audio', () => {
  const normal = listen(1080);
  assert.deepEqual(normal.map(h => h.at), [126, 1086]);
  assert.deepEqual(listen(1080, 744), normal);
  assert.deepEqual(listen(1080, 984), normal.slice(1));
});
