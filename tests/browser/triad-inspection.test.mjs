import test from 'node:test';
import assert from 'node:assert/strict';
import { circle, keyDetails, voicing } from '../../app/js/music/fifths.js';
import { launch } from './open.mjs';

test('one microphone attack identifies each illustrated triad and checks other keys independently', async t => {
  const shapes = new Map();
  for (const signature of circle) {
    for (const chord of keyDetails(signature).triads) {
      for (const inversion of [0, 1, 2]) {
        const { midis } = voicing(chord.notes, inversion);
        shapes.set(midis.join(), midis);
      }
    }
  }
  assert.equal(shapes.size, 12 * 3 * 3);
  const app = await launch();
  t.after(() => app.close());
  const { page, errors } = await app.open();
  const results = await page.evaluate(async chords => {
    const { createChordRecognizer, microphoneFrameSize } = await import(new URL('/js/input/chords.js', location.href).href);
    const { samples } = await (await fetch('/sound/piano.json')).json();
    const available = Object.keys(samples.files).map(Number);
    const results = [];
    for (const rate of [44100, 48000]) {
      // Reuse the existing isolated key recordings entirely in memory.
      // No permission request, microphone stream or speaker connection.
      const decoder = new OfflineAudioContext(1, 1, rate);
      const size = microphoneFrameSize(rate);
      const recordings = new Map();
      await Promise.all(available.filter(m => m >= 48 && m <= 81).map(async midi => {
        const data = await (await fetch('/sound/' + samples.files[midi])).arrayBuffer();
        const track = await decoder.decodeAudioData(data);
        const right = track.getChannelData(1);
        recordings.set(midi, track.getChannelData(0).map((x, i) => (x + right[i]) * 0.09));
      }));
      function strike(target, played, duration = 180, stagger = 0, innerGain = 1, enableAt = 0, stream = false) {
        const signal = new Float32Array(size + Math.ceil(rate * duration / 1000));
        played.forEach((midi, i) => {
          const key = available.reduce((a, b) => Math.abs(midi - a) <= Math.abs(midi - b) ? a : b);
          const track = recordings.get(key);
          const speed = 2 ** ((midi - key) / 12);
          const start = size + Math.round(i * stagger * rate / 1000);
          for (let n = start; n < signal.length; n++) {
            signal[n] += track[Math.floor((n - start) * speed)] * (i === 1 ? innerGain : 1);
          }
        });
        // Reproduce an input buffer discontinuity during the attack. The
        // sustained signal still contains all (and only) the played keys.
        if (stream) signal.copyWithin(size + Math.round(rate * 0.045), size + Math.round(rate * 0.051));
        const read = createChordRecognizer(rate, undefined, () => stream);
        const events = [];
        for (let ms = 0; ms < duration; ms += 12) {
          const start = Math.round(rate * ms / 1000);
          const output = read(signal.subarray(start, start + size), ms / 1000, target, ms >= enableAt);
          if ('strike' in output) events.push(output.strike);
        }
        return events;
      }
      const failures = [];
      for (const target of chords) {
        const [bottom, middle, top] = target;
        for (const played of [target, [bottom, top], [bottom, middle - 1, top], [...target, top + 2]]) {
          const events = strike(target, played, 180, rate === 44100 && played === target ? 11 : 0);
          if (events.length !== 1 || events[0].uncertain.length || events[0].heard.join() !== played.join()) {
            failures.push({ target, played, events });
          }
        }
      }
      const example = chords[0];
      for (const played of [[60, 64, 67], [60, 67], [60, 64, 65, 67], [60, 64, 67, 72]]) {
        const events = strike([60, 64, 67], played, 260, 0, 1, 0, true);
        if (events.length !== 1 || events[0].uncertain.length || events[0].heard.join() !== played.join()) {
          failures.push({ played, events });
        }
      }
      results.push({ rate, failures, example, held: strike(example, example, 810),
        lower: strike(example, example.map(n => n - 12)), upper: strike(example, example.map(n => n + 12)),
        weak: strike(example, example, 180, 0, 0.15),
        late: strike(example, example, 810, 0, 1, 60), disabled: strike(example, example, 180, 0, 1, Infinity) });
    }
    return results;
  }, [...shapes.values()]);
  for (const { rate, failures, example, held, lower, upper, weak, late, disabled } of results) {
    assert.deepEqual(failures, [], rate + ' Hz');
    assert.deepEqual(held, [{ heard: example, uncertain: [] }]);
    assert.deepEqual(lower, [{ heard: example.map(n => n - 12), uncertain: [] }]);
    assert.deepEqual(upper, [{ heard: example.map(n => n + 12), uncertain: [] }]);
    assert.deepEqual(weak, [{ heard: [example[0], example[2]], uncertain: [example[1]] }]);
    assert.deepEqual(late, [], 'starting a check midway through a held chord cannot reuse it');
    assert.deepEqual(disabled, [], 'normal practice does not emit inspection events');
  }
  assert.deepEqual(errors, []);
});
