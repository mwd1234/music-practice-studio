import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './open.mjs';

test('recorded guitar plucks identify open chords through both strum directions and changes', async t => {
  const app = await launch();
  t.after(() => app.close());
  const { page, errors } = await app.open();
  const failures = await page.evaluate(async () => {
    const { createStrumRecognizer } = await import(new URL('/js/input/guitar-chords.js', location.href).href);
    const { lessons, guitarPitch } = await import(new URL('/js/music/guitar.js', location.href).href);
    const exercises = lessons.filter(lesson => lesson.chord).map(({ chord, steps }) => ({
      chord, notes: steps.map(({ string, fret }) => guitarPitch(string, fret)),
    }));
    const wrong = [
      [50, 57, 62, 65], // D minor
      [40, 45, 52, 57, 60, 64], [45, 50, 57, 62, 66], // extra bass
      [40, 48, 52, 55, 60, 64], [40, 45, 52, 57, 61, 64],
      [47, 52, 55, 59, 64], [52, 57, 60, 64], [57, 62, 66], // missing bass
      [47, 50, 55, 59, 67], [52, 55, 60, 64], [52, 57, 61, 64],
      [40, 47, 52, 59, 64], [45, 52, 57, 64], [50, 57, 62], // missing third
      [43, 50, 55, 67], [48, 55, 60],
      [43, 47, 55, 59, 67], [48, 52, 60, 64], // missing fifth
    ];
    const pitches = new Set([...exercises.map(shape => shape.notes), ...wrong].flat());
    const recordings = new Map();
    for (const pitch of pitches) {
      const response = await fetch('/sound/guitar/' + pitch + '.mp3');
      recordings.set(pitch, await response.arrayBuffer());
    }
    const failures = [];
    for (const rate of [44100, 48000, 192000]) {
      const decoder = new OfflineAudioContext(1, 1, rate);
      const decoded = new Map();
      for (const [pitch, recording] of recordings) {
        const audio = await decoder.decodeAudioData(recording.slice(0));
        decoded.set(pitch, audio.getChannelData(0));
      }
      // Mix only in memory. Nothing here plays through the speakers.
      function check(strums, spacing, warm = false, interval = 0.6) {
        const startAt = n => 0.07 + n * interval;
        const frame = Math.min(32768, Math.round(rate * 0.2));
        const buffer = new Float32Array(frame + rate * 2);
        for (const [n, { notes }] of strums.entries()) {
          for (const [i, pitch] of notes.entries()) {
            const start = frame + Math.round(rate * (startAt(n) + spacing * i));
            const samples = decoded.get(pitch);
            const length = Math.min(buffer.length - start, samples.length);
            for (let j = 0; j < length; j++) buffer[start + j] += 0.2 * samples[j];
          }
        }
        const read = createStrumRecognizer(rate);
        const events = [];
        // Simulate closing the tuner while the first chord is still ringing.
        const first = warm ? Math.round(rate * 0.4) : 0;
        for (let i = first; i <= buffer.length - frame; i += Math.floor(rate * 0.012)) {
          const event = read(buffer.subarray(i, i + frame), i / rate);
          if (event) events.push({ ...event, attack: i / rate - event.delay });
        }
        const expected = strums.slice(Number(warm));
        if (events.length !== expected.length || events.some((e, i) => e.chord !== expected[i].chord ||
          e.delay > 0.42 || (e.chord && Math.abs(e.attack - startAt(i + Number(warm))) > 0.06))) {
          failures.push({ rate, strums, spacing, warm, interval, events });
        }
      }
      for (const shape of exercises) {
        check([shape], 0);
        check([shape, shape], 0.018);
        check([shape], 0.018, true);
        check([shape, shape], 0.018, true);
        const up = { ...shape, notes: [...shape.notes].reverse() };
        check([up], 0.024);
        check([up], 0.22 / (up.notes.length - 1)); // bass arrives last
      }
      // Change shapes on a steady beat with the previous strings still ringing.
      const byChord = new Map(exercises.map(shape => [shape.chord, shape]));
      for (const [a, b] of [['E', 'Em'], ['A', 'Am'], ['G', 'C'], ['G', 'D'], ['C', 'Am']]) {
        check([byChord.get(a), byChord.get(b)], 0.018);
        check([byChord.get(b), byChord.get(a)], 0.018);
      }
      // At 70 BPM an eighth note is only 429 ms. Keep each pluck ringing
      // through the next strokes, including the upstroke after a change.
      const reverse = shape => ({ ...shape, notes: [...shape.notes].reverse() });
      for (const [from, to] of [['G', 'D'], ['Em', 'D'], ['G', 'C'], ['C', 'Am'], ['A', 'E']]) {
        const a = byChord.get(from), b = byChord.get(to);
        check([a, reverse(a), b, reverse(b)], 0.018, false, 30 / 70);
      }
      for (const notes of wrong) check([{ notes, chord: null }], 0.018);
      for (const pitch of pitches) check([{ notes: [pitch], chord: null }], 0);
      check([], 0);
    }
    return failures;
  });
  assert.deepEqual(failures, []);
  assert.deepEqual(errors, []);
});
