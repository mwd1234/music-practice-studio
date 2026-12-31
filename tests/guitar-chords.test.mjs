import test from 'node:test';
import assert from 'node:assert/strict';
import { createStrumRecognizer } from '../app/js/input/guitar-chords.js';

// Smooth envelopes let a second pick overlap the first sound without
// introducing a click from cutting it off.
function listen(second, resume = 0, { first = [[120, 330, 0.04]], rate = 48000, pauseAt = 516 } = {}) {
  const frame = Math.min(32768, 2 ** Math.ceil(Math.log2(rate * 0.2)));
  const samples = new Float32Array(frame + rate * 2);
  for (const [at, frequency, gain] of [...first, [second, 440, 0.16]]) {
    const start = frame + Math.round(rate * at / 1000);
    for (let i = 0; i < rate / 2; i++) {
      const envelope = Math.min(1, i / (rate * 0.004), (rate / 2 - i) / (rate * 0.05));
      samples[start + i] += gain * envelope * Math.sin(2 * Math.PI * frequency * i / rate);
    }
  }
  const read = createStrumRecognizer(rate, null, true);
  const hits = [];
  for (let ms = 0; ms < 2000; ms += 12) {
    if (ms > pauseAt && ms < resume) continue;
    const i = Math.round(ms * rate / 1000);
    const hit = read(samples.subarray(i, i + frame), ms / 1000);
    if (hit) {
      const { chord, stroke, tones, evidence, delay } = hit;
      hits.push({ chord, stroke, at: Math.round(ms - delay * 1000), tones, evidence });
    }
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

test('a colliding pick preserves both pitches and the sweep evidence of an unknown shape', () => {
  // C and E qualify for feedback. The later A must stay out of that reading.
  const pair = [[120, 262, 0.026], [120, 330, 0.04]];
  const [reference] = listen(1080, 0, { first: pair });
  assert.equal(reference.chord, null);
  assert.ok(reference.tones);
  assert.deepEqual(reference.tones.flatMap((level, i) => level >= 8 ? [36 + i] : []), [60, 64]);
  assert.ok(reference.evidence?.direction);
  for (const resume of [0, 720]) {
    const hits = listen(520, resume, { first: pair });
    assert.equal(hits.length, 2);
    assert.deepEqual(hits[0], reference);
  }
});

test('a delayed recheck cannot revive a pick after scoring expires', () => {
  const normal = listen(1080);
  assert.deepEqual(normal.map(h => h.at), [126, 1086]);
  assert.deepEqual(listen(1080, 744), normal);
  assert.deepEqual(listen(1080, 840), normal.slice(1), 'continuous audio, but the first pick is 714 ms old');
  assert.deepEqual(listen(1080, 984), normal.slice(1), 'the analyser has lost part of the gap');
});

test('a short analyser can still classify a ringing note after a gap before its first check', () => {
  // At 192 kHz the analyser spans only 171 ms. A 180 ms pause interrupts
  // history, but the entire spectrum window for this note is still ahead.
  const options = { rate: 192000, pauseAt: 144 };
  const normal = listen(1080, 0, options);
  assert.deepEqual(normal.map(h => h.at), [126, 1086]);
  assert.deepEqual(listen(1080, 324, options), normal);
});
