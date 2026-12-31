import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './open.mjs';

test('the mic hears string order across open chords, repeated strokes and switches', async t => {
  const app = await launch();
  t.after(() => app.close());
  const { page, errors } = await app.open();
  const failures = await page.evaluate(async () => {
    const { createStrumRecognizer } = await import(new URL('/js/input/guitar-chords.js', location.href).href);
    const { createCalibration } = await import(new URL('/js/input/guitar-calibration.js', location.href).href);
    const { lessons, guitarPitch } = await import(new URL('/js/music/guitar.js', location.href).href);
    const shapes = new Map(lessons.filter(l => l.chord).map(l =>
      [l.chord, l.steps.map(s => guitarPitch(s.string, s.fret))]));
    const recordings = new Map();
    for (const pitch of new Set([...shapes.values()].flat())) {
      const response = await fetch('/sound/guitar/' + pitch + '.mp3');
      recordings.set(pitch, await response.arrayBuffer());
    }
    const failures = [];
    for (const rate of [44100, 48000, 192000]) {
      const context = new OfflineAudioContext(1, 1, rate);
      const decoded = new Map();
      for (const [pitch, recording] of recordings) {
        const audio = await context.decodeAudioData(recording.slice(0));
        decoded.set(pitch, audio.getChannelData(0));
      }
      // Match the mic analyser's frame size and polling cadence. Feed only the
      // waveform to the detector, with no exercise, expected direction or click.
      // At 192 kHz even the largest frame has lost the first string by
      // the time the chord is classified, so the attack must span reads.
      const frame = Math.min(32768, 2 ** Math.ceil(Math.log2(rate * 0.2)));
      const hop = Math.floor(rate * 0.012);
      function listen(strokes, gapMs, interval = 0.6, uniform = false, profile = null) {
        const start = i => (uniform ? 0.070 : 0.071) + i * interval;
        const buffer = new Float32Array(frame + Math.ceil(rate * start(strokes.length + 1)));
        for (const [i, [chord, stroke]] of strokes.entries()) {
          const notes = shapes.get(chord).slice();
          if (stroke === 'up') notes.reverse();
          for (const [j, pitch] of notes.entries()) {
            const offset = frame + Math.round(rate * (start(i) + gapMs * j / 1000));
            const samples = decoded.get(pitch);
            // Let earlier strings ring into the next attack. Vary the pick
            // strength independently of when each string was struck.
            const volume = uniform ? 0.2 : [0.19, 0.22, 0.17, 0.2][(i + pitch) % 4];
            const end = Math.min(samples.length, buffer.length - offset, Math.floor(rate * (interval + 0.14)));
            for (let n = 0; n < end; n++) {
              const damping = Math.min(1, (end - n) / (rate * 0.10));
              buffer[offset + n] += volume * damping * samples[n];
            }
          }
        }
        const read = createStrumRecognizer(rate, profile);
        const heard = [];
        for (let i = 0; i <= buffer.length - frame; i += hop) {
          const hit = read(buffer.subarray(i, i + frame), i / rate);
          if (hit) heard.push(hit);
        }
        return heard;
      }
      function check(strokes, gapMs, interval = 0.6) {
        const heard = listen(strokes, gapMs, interval).map(hit => [hit.chord, hit.stroke]);
        if (heard.length !== strokes.length || heard.some(([chord, stroke], i) =>
          chord !== strokes[i][0] || stroke !== strokes[i][1])) {
          failures.push({ rate, gapMs, strokes, heard });
        }
      }

      for (const chord of shapes.keys()) {
        for (const gap of [12, 18, 30]) {
          check([[chord, 'up']], gap);
          check([[chord, 'down']], gap);
        }
        // A block chord still has a shape, but no audible pick direction.
        check([[chord, null]], 0);
        check([[chord, null]], 0.4);
      }
      // Consecutive strokes intentionally include the same direction twice.
      // A switch does not imply down and a repeated shape does not imply up.
      check([['G', 'down'], ['G', 'down'], ['C', 'up'], ['C', 'up']], 18);
      check([['A', 'up'], ['A', 'down'], ['E', 'down'], ['E', 'up']], 18, 30 / 70);
      check([['Em', 'down'], ['Em', 'up'], ['D', 'down'], ['D', 'up']], 18, 30 / 70);
      if (rate === 48000) {
        const calibration = createCalibration();
        const hear = (chord, motion, gap, profile = null) =>
          listen([[chord, motion]], gap, 0.6, true, profile)[0];
        for (const gap of [12, 13, 11]) {
          for (const motion of ['down', 'up']) calibration.accept(hear('Em', motion, gap));
        }
        // Use the same held-out attacks twice. These sweeps are too close
        // for the default detector, but agree with the learned Em profile.
        for (const [chord, motion] of [['E', 'down'], ['A', 'up']]) {
          const before = hear(chord, motion, 10);
          const after = hear(chord, motion, 10, calibration.profile);
          const block = hear(chord, motion, 0, calibration.profile);
          if (before?.stroke !== null || after?.stroke !== motion || block?.stroke !== null ||
            after.chord !== chord || after.delay !== before.delay) {
            failures.push({ chord, motion, before, after, block, profile: calibration.profile });
          }
        }
      }
    }
    return failures;
  });
  assert.deepEqual(errors, []);
  assert.equal(failures.length, 0, failures.map(f => JSON.stringify(f)).join('\n'));
});

test('a late poll still clears the last chord after a lone string, at the original attack time', async t => {
  const app = await launch();
  t.after(() => app.close());
  const { page } = await app.open();
  const trials = await page.evaluate(async () => {
    const { createStrumRecognizer } = await import(new URL('/js/input/guitar-chords.js', location.href).href);
    const rate = 48000, decoder = new OfflineAudioContext(1, 1, rate);
    const bytes = await (await fetch('/sound/guitar/64.mp3')).arrayBuffer();
    const note = (await decoder.decodeAudioData(bytes)).getChannelData(0);
    const samples = new Float32Array(16384 + rate);
    samples.set(note.slice(0, rate * 0.46), 16384);
    return [0, 60, 84, 112, 148].map(delay => {
      const read = createStrumRecognizer(rate), hits = [];
      for (let ms = 0; ms < 600; ms += 12) {
        if (ms > 372 && ms < 372 + delay) continue;
        const i = Math.round(ms * rate / 1000);
        const h = read(samples.subarray(i, i + 16384), ms / 1000);
        if (h) hits.push([h.chord, h.stroke, Math.round(ms - h.delay * 1000)]);
      }
      return hits;
    });
  });
  assert.equal(trials[0].length, 1);
  assert.deepEqual(trials[0][0].slice(0, 2), [null, null]);
  for (const hits of trials) assert.deepEqual(hits, trials[0]);
});

test('Free Play keeps the lone string between a C chord and a cutoff or another pick', async t => {
  const app = await launch();
  t.after(() => app.close());
  const { page, errors } = await app.open();
  const trials = await page.evaluate(async () => {
    const { createStrumRecognizer } = await import(new URL('/js/input/guitar-chords.js', location.href).href);
    const { guitarPitch, lessons } = await import(new URL('/js/music/guitar.js', location.href).href);
    const chord = lessons.find(l => l.chord === 'C').steps.map(s => guitarPitch(s.string, s.fret));
    const trials = [];
    for (const rate of [44100, 48000]) {
      const decoder = new OfflineAudioContext(1, 1, rate);
      const notes = new Map();
      for (const pitch of new Set([...chord, 64])) {
        const bytes = await (await fetch('/sound/guitar/' + pitch + '.mp3')).arrayBuffer();
        notes.set(pitch, (await decoder.decodeAudioData(bytes)).getChannelData(0));
      }
      const frame = 16384;
      const samples = new Float32Array(frame + rate * 3);
      function pluck(pitch, ms, duration = 1.5) {
        const start = frame + Math.round(rate * ms / 1000);
        const note = notes.get(pitch);
        const length = Math.round(rate * duration);
        for (let i = 0; i < length; i++) samples[start + i] += 0.25 * note[i];
      }
      // As in the live mic test, let C set the detector's initial peak.
      // Vary the poll phase so the lone string's second look coincides
      // with either the abrupt end of the sample or a real downstroke.
      for (const next of ['cutoff', 'downstroke']) {
        samples.fill(0);
        for (const pitch of chord) pluck(pitch, 180, 0.46);
        const lone = 870;
        if (next === 'downstroke') {
          // An eighth note at 70 BPM. Let both attacks ring through the trial.
          pluck(64, lone);
          chord.forEach((pitch, i) => pluck(pitch, lone + 30000 / 70 + i * 18));
        } else pluck(64, lone, 0.46);
        function listen(step, phase, stall = 0) {
          const read = createStrumRecognizer(rate, null, true);
          const hits = [];
          for (let ms = phase; ms < 2100; ms += step) {
            if (ms > lone + 432 && ms < lone + 432 + stall) continue;
            const i = Math.round(rate * ms / 1000);
            const hit = read(samples.subarray(i, i + frame), ms / 1000);
            if (hit) hits.push({ chord: hit.chord, stroke: hit.stroke, at: Math.round(ms - hit.delay * 1000) });
          }
          return hits;
        }
        const regular = listen(12, 6);
        const collision = listen(14, next === 'cutoff' ? 1 : 0);
        const delayed = next === 'cutoff' ? listen(12, 6, 216) : null;
        trials.push({ rate, next, regular, collision, delayed });
      }
    }
    return trials;
  });
  for (const { rate, next, regular, collision, delayed } of trials) {
    const expected = [['C', null], [null, null]];
    if (next === 'downstroke') expected.push(['C', 'down']);
    for (const hits of [regular, collision]) {
      assert.deepEqual(hits.map(h => [h.chord, h.stroke]), expected, rate + ' ' + next);
      assert.ok(Math.abs(hits[1].at - 870) < 60, 'timestamp belongs to the lone string');
    }
    if (delayed) assert.deepEqual(delayed, regular, 'recover the original attack from the analyser');
  }
  assert.deepEqual(errors, []);
});

test('a quieter chord during a missed poll keeps its own timestamp and feedback', async t => {
  const app = await launch();
  t.after(() => app.close());
  const { page, errors } = await app.open();
  const trials = await page.evaluate(async () => {
    const { createStrumRecognizer } = await import(new URL('/js/input/guitar-chords.js', location.href).href);
    const { guitarPitch, lessons } = await import(new URL('/js/music/guitar.js', location.href).href);
    const chord = lessons.find(l => l.chord === 'Am').steps.map(s => guitarPitch(s.string, s.fret));
    const trials = [];
    for (const rate of [44100, 48000]) {
      const decoder = new OfflineAudioContext(1, 1, rate);
      const frame = 16384, data = new Float32Array(frame + rate * 2);
      for (const pitch of new Set([64, ...chord])) {
        const bytes = await (await fetch('/sound/guitar/' + pitch + '.mp3')).arrayBuffer();
        const note = (await decoder.decodeAudioData(bytes)).getChannelData(0);
        function pluck(ms, gain) {
          const start = frame + Math.round(rate * ms / 1000);
          for (let i = 0; i < rate * 1.4; i++) data[start + i] += gain * note[i];
        }
        if (pitch === 64) pluck(180, 0.25);
        if (chord.includes(pitch)) pluck(504, 0.05);
      }
      function listen(pause, last = 540, phase = 0, block = 1) {
        const read = createStrumRecognizer(rate, null, true);
        const samples = new Float32Array(frame);
        const hits = [];
        for (let ms = phase; ms < 1560; ms += 12) {
          if (ms > last && ms < last + pause) continue;
          const i = Math.floor(ms * rate / 1000 / block) * block;
          // The microphone reuses its analyser buffer on every poll.
          samples.set(data.subarray(i, i + frame));
          const hit = read(samples, i / rate);
          if (hit) hits.push({ chord: hit.chord, at: Math.round((i / rate - hit.delay) * 1000), feedback: !!hit.tones });
        }
        return hits;
      }
      // Stall before the first spectrum, during the recheck, or long
      // enough that both readings are due when polling resumes.
      const delayed = [listen(276, 420), listen(228), listen(276), listen(288)];
      // A 128-sample render block can split the quiet pick over two polls.
      trials.push({ rate, regular: listen(0), delayed, quantized: listen(276, 540, 6, 128) });
    }
    return trials;
  });
  for (const { rate, regular, delayed, quantized } of trials) {
    assert.deepEqual(regular.map(h => [h.chord, h.feedback]), [[null, false], ['Am', true]]);
    assert.ok(regular[0].at < 240 && regular[1].at >= 504);
    for (const hits of delayed) assert.deepEqual(hits, regular, 'same two picks at ' + rate + ' Hz');
    assert.deepEqual(quantized.map(h => [h.chord, h.feedback]), [[null, false], ['Am', true]]);
    assert.ok(quantized.every((h, i) => Math.abs(h.at - regular[i].at) <= 12), 'within one poll');
  }
  assert.deepEqual(errors, []);
});
