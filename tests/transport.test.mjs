import test from 'node:test';
import assert from 'node:assert/strict';
import { createTransport } from '../app/js/engine/transport.js';
import { compileSong } from '../app/js/music/song.js';

const near = (actual, expected, tolerance = 0.002) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

/** Ten one-second notes. The pedal holds each to the end of its group of three. */
const tenNotes = () => /** @type {any} */ ({
  duration: 10,
  notes: Array.from({ length: 10 }, (_, i) => ({
    id: i, midi: 60 + i, hand: i % 2 ? 'left' : 'right', start: i, end: i + 1,
    pedalEnd: Math.min(10, 3 * Math.floor(i / 3) + 3), velocity: 1,
  })),
});

/** A clock we move by hand, and an output that writes down what it is asked to do. */
function rig({ latency = 0, score = tenNotes() } = {}) {
  let now = 100, tick = null;
  const played = [], clicks = [];
  const transport = createTransport({
    clock: () => now,
    latency: () => latency,
    timer: { setInterval: fn => (tick = fn, 1), clearInterval: () => { tick = null; } },
    output: {
      play(note, when, release, offset) {
        const voice = { id: note.id, when, release, offset, cancelled: false, askedAt: now,
          releaseAt(t) { voice.release = t; }, cancel() { voice.cancelled = true; } };
        played.push(voice);
        return voice;
      },
      click(when, accent) {
        const click = { when, accent, cancelled: false, askedAt: now, cancel() { click.cancelled = true; } };
        clicks.push(click);
        return click;
      },
    },
  });
  transport.load(score);
  return {
    transport, played, clicks,
    pulses: () => clicks.filter(c => !c.cancelled),
    heard: () => played.filter(v => !v.cancelled),
    now: () => now,
    run(seconds, step = 0.025) {
      for (let end = now + seconds; now < end - 1e-9;) { now = Math.min(end, now + step); tick?.(); }
    },
  };
}

test('notes are queued ahead of time and exactly on the beat', () => {
  const r = rig();
  r.transport.play();
  r.run(5);
  const first = r.heard()[0].when;
  r.heard().forEach((v, i) => {
    near(v.when, first + i, 1e-6);
    assert.equal(v.id, i);
    if (i) assert.ok(v.askedAt < v.when, 'queued before it is due');
  });
});

test('the tempo does not depend on how often the page runs', () => {
  // The baseline played 14% slow at one update per second.
  for (const step of [0.016, 0.1, 0.4, 1]) {
    const r = rig();
    r.transport.play();
    r.run(9.5, step);
    const start = r.played[0].when;
    near(r.transport.position(), r.now() - start, 1e-6);
    const late = r.heard().filter(v => Math.abs((v.when - v.offset) - (start + v.id)) > 1e-6);
    assert.deepEqual(late, [], `updates every ${step}s`);
  }
});

test('pause keeps the exact position and resume continues from it', () => {
  const r = rig();
  r.transport.play();
  r.run(1.65);
  r.transport.pause();
  const paused = r.transport.position();
  near(paused, 1.6);
  r.run(30);
  assert.equal(r.transport.position(), paused, 'nothing moves while paused');

  r.played.length = 0;
  r.transport.play();
  // Notes 0 and 1 are held by the pedal until 3, so both come back part-way through.
  assert.deepEqual(r.heard().map(v => v.id), [0, 1]);
  near(r.heard()[0].offset, 1.6);
  near(r.heard()[1].offset, 0.6);
  r.run(0.6);
  const next = r.heard().find(v => v.id === 2);
  near(next.when - r.heard()[0].when, 0.4);
  assert.equal(next.offset, 0);
});

test('repeated pausing does not drift', () => {
  const r = rig();
  let playing = 0;
  for (let i = 0; i < 20; i++) {
    r.transport.play(); r.run(0.3); r.transport.pause(); r.run(0.7);
    playing += 0.25;
  }
  near(r.transport.position(), playing, 0.001);
});

test('pausing silences sounding notes and cancels queued ones', () => {
  const r = rig();
  r.transport.play();
  r.run(0.95);
  r.transport.pause();
  assert.equal(r.played.find(v => v.id === 0).release, r.now());
  assert.equal(r.played.find(v => v.id === 1).cancelled, true);
});

test('changing speed keeps the place and moves notes already queued', () => {
  const r = rig();
  r.transport.play();
  r.run(1.95);
  assert.ok(r.played.some(v => v.id === 2), 'the next note is already queued');
  const before = r.transport.position();
  r.transport.setRate(0.5);
  near(r.transport.position(), before);
  const changed = r.now();
  near(r.heard().find(v => v.id === 0).release, changed + (3 - before) / 0.5);
  r.run(2);
  const again = r.heard().filter(v => v.id === 2);
  assert.equal(again.length, 1, 'the queued copy was replaced, not doubled');
  near(again[0].when, changed + (2 - before) / 0.5);
  near(r.transport.position(), before + 1);
});

test('a loop repeats on the beat with no gap', () => {
  const r = rig();
  r.transport.setLoop({ start: 3, end: 6 });
  r.transport.seek(3);
  r.transport.play();
  r.run(12.5);
  const order = r.heard().map(v => v.id);
  assert.deepEqual(order.slice(0, 12), [3, 4, 5, 3, 4, 5, 3, 4, 5, 3, 4, 5]);
  const start = r.heard()[0].when;
  r.heard().forEach((v, i) => near(v.when, start + i, 1e-6));
  for (const v of r.heard()) assert.ok(v.release <= start + 3 * Math.ceil((v.when - start + 0.5) / 3) + 1e-6, 'nothing rings over the seam');
  const p = r.transport.position();
  assert.ok(p >= 3 && p < 6);
});

test('a loop can be shorter than the scheduling horizon', () => {
  const r = rig({ score: { duration: 2, notes: [0, 1, 2, 3].map(i => ({ id: i, midi: 60, hand: 'right', start: i / 10, end: (i + 1) / 10, pedalEnd: (i + 1) / 10, velocity: 1 })) } });
  r.transport.setLoop({ start: 0, end: 0.1 });
  r.transport.play();
  r.run(1);
  assert.ok(r.heard().length >= 10);
  assert.ok(r.heard().every(v => v.id === 0));
});

test('turning a loop off mid-pass carries on past its end', () => {
  const r = rig();
  r.transport.setLoop({ start: 0, end: 3 });
  r.transport.play();
  r.run(2.95);
  r.transport.setLoop(null);
  r.run(1.5);
  assert.deepEqual(r.heard().map(v => v.id), [0, 1, 2, 3, 4]);
});

test('setting a loop behind the current position goes to its start', () => {
  const r = rig();
  r.transport.play();
  r.run(5.5);
  r.transport.setLoop({ start: 1, end: 3 });
  r.run(0.2);
  near(r.transport.position(), 1.15);
});

test('playback stops at the end and starts again from the top', () => {
  const r = rig();
  r.transport.seek(8);
  r.transport.play();
  r.run(2.2);
  assert.equal(r.transport.playing, false);
  assert.equal(r.transport.ended, true);
  assert.equal(r.transport.position(), 10);
  assert.ok(r.heard().at(-1).release > r.now() + 1, 'the last note rings out');
  r.transport.play();
  near(r.transport.position(), 0);
});

test('the position shown is the one being heard, not the one being queued', () => {
  const r = rig({ latency: 0.2 });
  r.transport.play();
  r.run(2.05);
  near(r.transport.position(), 1.8);
  r.transport.setRate(2);
  near(r.transport.position(), 1.8);
  r.run(0.2);
  near(r.transport.position(), 2);
});

test('sustain and hands can change while playing', () => {
  const r = rig();
  r.transport.play();
  r.run(1.45);
  const start = r.heard()[0].when;
  near(r.heard()[1].release, start + 3);
  r.transport.setSustain(false);
  near(r.heard()[1].release, start + 2);
  r.transport.setHands({ left: false });
  near(r.heard()[1].release, r.now(), 1e-6);
  r.run(4);
  assert.deepEqual(r.heard().filter(v => v.when > start + 1.5).map(v => v.id), [2, 4]);
});

test('seeking while playing continues from the new place', () => {
  const r = rig();
  r.transport.play();
  r.run(1);
  r.transport.seek(7);
  r.run(0.55);
  near(r.transport.position(), 7.5);
  assert.equal(r.transport.playing, true);
});

/** @param {import('../app/js/music/song.js').SongMeasure[]} measures */
function timedScore(measures) {
  return compileSong({ format: 'piano-practice/song', version: 1, id: 'pulses', title: 'Pulses', tempo: { bpm: 60 }, measures });
}

const quarters = count => [{ staff: /** @type {const} */ ('upper'), events: Array.from({ length: count }, () => ({
  type: /** @type {const} */ ('quarter'), notes: [{ pitch: 'C4' }],
})) }];
const waltz = () => timedScore([{ time: [3, 4], voices: quarters(3) }, { voices: quarters(3) }]);

test('one bar of counted beats holds the page still and then starts exactly on the downbeat', () => {
  const r = rig({ score: waltz(), latency: 0.2 });
  const t = r.transport;
  t.setMetronome({ countIn: 1 });
  assert.equal(t.beat, null);
  t.play();
  near(t.startTime, 103.05);
  r.run(1.75);
  near(t.position(), 0);
  assert.equal(t.beat.counting, true);
  assert.equal(t.beat.total, 3);
  assert.equal(t.beat.number, 2);
  near(t.beat.progress, 0.5);
  assert.equal(r.played.length, 0);
  r.run(1.4);
  assert.equal(t.beat.counting, true, 'the count finishes on the listener’s clock');
  near(t.position(), 0);
  r.run(0.25);
  assert.equal(t.beat.counting, false);
  assert.equal(t.beat.number, 1);
  near(t.position(), 0.15);
  near(r.heard()[0].when, t.startTime);
  r.run(2);
  assert.deepEqual(r.pulses().map(c => c.accent), [true, false, false], 'count-in works with the ongoing click off');
  r.pulses().forEach(({ when, askedAt }, i) => { near(when, 100.05 + i); assert.ok(askedAt < when); });
});

test('pulses and notes follow the same tempo map, including compound meter and mid-bar tempo changes', () => {
  const score = timedScore([
    { time: [3, 4], voices: quarters(3), directions: [{ at: 1, kind: 'tempo', value: 120 }] },
    { time: [6, 8], voices: quarters(3) },
    { time: [2, 2], voices: quarters(4) },
  ]);
  const r = rig({ score });
  const t = r.transport;
  t.setMetronome({ enabled: true });
  t.setRate(2);
  t.play();
  r.run(1.1);
  assert.deepEqual([t.beat.measure, t.beat.total, t.beat.number], [1, 2, 1]);
  r.run(1.8);
  assert.deepEqual(r.pulses().map(c => c.accent), [true, false, false, true, false, true, false]);
  [0, 0.5, 0.75, 1, 1.375, 1.75, 2.25].forEach((offset, i) => near(r.pulses()[i].when, t.startTime + offset, 1e-6));
  near(r.pulses()[3].when, r.heard()[3].when);
  near(r.pulses()[5].when, r.heard()[6].when);
  assert.equal(t.beat, null);
});

test('two count-in bars and click-only practice work on a clipped range with no piano notes', () => {
  const score = timedScore([
    { time: [3, 4], voices: quarters(3) },
    { time: [6, 8], voices: quarters(3), directions: [{ kind: 'tempo', value: 120 }] },
    { time: [4, 4], voices: quarters(4) },
  ]);
  const r = rig({ score: { ...score, notes: [], duration: score.measures[1].end }, latency: 0.15 });
  const t = r.transport;
  t.setMetronome({ enabled: true, countIn: 2 });
  t.seek(score.measures[1].start);
  t.play();
  near(t.startTime, 103.05);
  r.run(2);
  assert.deepEqual([t.beat.counting, t.beat.measure, t.beat.bar, t.beat.bars, t.beat.total], [true, 1, 2, 2, 2]);
  near(t.position(), 3);
  r.run(2.6);
  assert.equal(t.playing, true, 'wait for the last beat to reach the listener');
  r.run(0.2);
  assert.equal(t.ended, true);
  assert.equal(r.played.length, 0);
  assert.deepEqual(r.pulses().map(c => c.accent), [true, false, true, false, true, false]);
  r.pulses().forEach((c, i) => near(c.when, 100.05 + 0.75 * i, 1e-6));
});

test('a pickup completes the count-in bar and the following downbeat is accented', () => {
  const score = timedScore([{ time: [4, 4], pickup: true, voices: quarters(1) }, { voices: quarters(4) }]);
  const r = rig({ score });
  const t = r.transport;
  t.setMetronome({ enabled: true, countIn: 1 });
  t.play();
  r.run(3.1);
  assert.deepEqual([t.beat.counting, t.beat.number, t.beat.total], [false, 4, 4]);
  r.run(1);
  assert.equal(t.beat.number, 1);
  assert.deepEqual(r.pulses().map(c => c.accent), [true, false, false, false, true]);
  near(r.heard()[0].when, r.pulses()[3].when);
  near(r.heard()[1].when, r.pulses()[4].when);
});

test('a short loop repeats at tempo with one initial count-in, including when the loop is disabled', () => {
  const r = rig({ score: waltz() });
  const t = r.transport;
  t.setMetronome({ enabled: true, countIn: 1 });
  t.setLoop({ start: 0, end: 3 });
  t.setRate(2);
  t.play();
  r.run(4.45);
  t.setLoop(null);
  r.run(1.2);
  assert.deepEqual(r.pulses().map(c => c.accent), [true, false, false, true, false, false, true, false, false, true, false, false]);
  r.pulses().forEach((c, i) => near(c.when, 100.05 + 0.5 * i, 1e-6));
  r.heard().forEach((n, i) => near(n.when, r.pulses()[i + 3].when));
  assert.deepEqual(r.heard().map(n => n.id), [0, 1, 2, 0, 1, 2, 3, 4, 5]);
});

test('rate changes preserve the phase and replace queued clicks on either side of the count-in', () => {
  const r = rig({ score: waltz() });
  const t = r.transport;
  t.setMetronome({ countIn: 1, enabled: true });
  t.play();
  r.run(0.95);
  const before = t.beat.progress;
  assert.equal(r.pulses().length, 2);
  t.setRate(0.5);
  near(t.beat.progress, before);
  assert.equal(r.clicks[1].cancelled, true);
  near(t.startTime, 105.15);
  r.run(4.1);
  assert.equal(r.heard().length, 1, 'downbeat is already queued');
  t.setRate(1);
  near(t.startTime, 105.1);
  r.run(0.95);
  t.setRate(2);
  r.run(0.2);
  assert.equal(r.pulses().length, 5);
  [100.05, 101.15, 103.15, 105.1, 106.05].forEach((when, i) => near(r.pulses()[i].when, when));
  r.heard().forEach((n, i) => near(n.when, r.pulses()[i + 3].when));
});

test('cancelling a count-in, pausing mid-piece and seeking never leave a pending click behind', () => {
  const r = rig({ score: waltz() });
  const t = r.transport;
  t.setMetronome({ enabled: true, countIn: 1 });
  t.play();
  r.run(2.95);
  t.pause();
  assert.equal(t.beat, null);
  assert.equal(r.pulses().length, 3);
  assert.equal(r.heard().length, 0);
  t.play();
  assert.equal(t.beat.counting, true);
  r.run(3.95);
  t.pause();
  near(t.position(), 0.9);
  assert.equal(r.pulses().length, 7);
  t.play();
  assert.equal(t.beat.counting, false);
  near(t.startTime, r.now() + 0.05);
  t.seek(3);
  r.run(0.9);
  assert.equal(t.beat.measure, 1);
  t.setMetronome({ enabled: false });
  r.run(1.05);
  assert.equal(r.pulses().length, 8);
  t.setMetronome({ enabled: true });
  r.run(0.2);
  assert.equal(r.pulses().length, 9);
  assert.equal(t.beat.number, 3);
  t.pause();
  t.seek(0);
  t.play();
  assert.equal(t.beat.counting, true);
  t.load(waltz());
  assert.equal(r.pulses().length, 9);
  assert.equal(t.beat, null);
});

test('switching the click live leaves the count-in and a held note uninterrupted', () => {
  const score = timedScore([{ time: [4, 4], voices: [{ staff: 'upper', events: [
    { type: 'whole', notes: [{ pitch: 'C4' }] },
  ] }] }]);
  const r = rig({ score });
  const t = r.transport;
  t.setMetronome({ countIn: 1 });
  t.play();
  r.run(0.95);
  const pendingCount = r.clicks[1];
  t.setMetronome({ enabled: true });
  assert.equal(pendingCount.cancelled, false);
  r.run(3);
  const note = r.heard()[0];
  const release = note.release;
  t.setMetronome({ enabled: false });
  assert.equal(r.pulses().length, 4);
  t.setMetronome({ enabled: true });
  r.run(1);
  t.setMetronome({ enabled: false });
  assert.equal(r.pulses().length, 5, 'the next click has been cancelled');
  r.run(0.6);
  t.setMetronome({ enabled: true });
  r.run(0.6);
  assert.equal(r.pulses().length, 6);
  [0, 1, 2, 3, 4, 6].forEach((beat, i) => near(r.pulses()[i].when, 100.05 + beat));
  assert.equal(r.played.length, 1);
  assert.equal(r.heard()[0], note);
  assert.equal(note.release, release);
});

test('a scrub can skip the count-in once without changing the saved setting', () => {
  const r = rig({ score: waltz() });
  const t = r.transport;
  t.setMetronome({ countIn: 1 });
  t.seek(3);
  t.play({ countIn: 0 });
  assert.equal(t.beat.counting, false);
  near(t.startTime, r.now() + 0.05);
  t.pause();
  t.seek(0);
  t.play();
  assert.equal(t.beat.counting, true);
  near(t.startTime, r.now() + 3.05);
});

test('speed changes on the downbeat and loop boundary do not duplicate strikes or clicks', () => {
  const r = rig({ score: waltz() });
  const t = r.transport;
  t.setLoop({ start: 0, end: 3 });
  t.setMetronome({ enabled: true, countIn: 1 });
  t.play();
  r.run(3.05 - 1e-7);
  t.setRate(2);
  r.run(1.5);
  t.setRate(1);
  r.run(0.3);
  assert.deepEqual(r.heard().map(n => n.id), [0, 1, 2, 0]);
  assert.equal(r.pulses().length, 7);
  r.heard().forEach((note, i) => near(note.when, r.pulses()[i + 3].when, 1e-6));
});

test('starting partway through repeated notes strikes each key once, as its latest note', () => {
  const score = tenNotes();
  score.notes = score.notes.slice(0, 6).map((note, i) => ({ ...note, midi: i % 3 ? 60 : 48, start: i / 2, end: i / 2 + 0.4, pedalEnd: 10 }));
  const r = rig({ score });
  r.transport.seek(2.2);
  r.transport.play();
  assert.deepEqual(r.heard().map(v => v.id), [3, 4]);
  near(r.heard()[1].offset, 0.2);
});

test('turning a hand back on while playing misses none of its notes', () => {
  // At each of these moments the next left-hand note has already been passed over.
  for (const moment of [0.86, 0.95, 1.04]) {
    const r = rig();
    r.transport.setHands({ left: false });
    r.transport.play();
    const start = r.now() + 0.05;
    r.run(moment);
    r.transport.setHands({ left: true });
    r.run(3.7 - moment);
    assert.deepEqual(r.heard().map(v => v.id), [0, 1, 2, 3], 'at ' + moment);
    near(r.heard()[1].when, start + 1);
    // Notes already sounding are not struck again when a hand is switched.
    r.transport.setHands({ left: false });
    r.transport.setHands({ left: true });
    assert.equal(r.heard().filter(v => v.id === 2).length, 1);
  }
});
