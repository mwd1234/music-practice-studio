import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileSong } from '../app/js/music/song.js';
import { createRhythm } from '../app/js/engine/rhythm.js';
import { observeExpression } from '../app/js/engine/expression.js';
import { createMidiInput } from '../app/js/input/midi.js';

const study = JSON.parse(readFileSync(new URL('../app/songs/first-steps.json', import.meta.url), 'utf8'));
const score = compileSong(study);

function setup(bar = 0, rate = 1, piece = score, single = false) {
  const range = { from: bar, to: bar };
  const round = createRhythm(piece, { ...range, rate, single });
  const observer = observeExpression(piece, range, round, rate);
  function press(id, key, at, velocity = 80) {
    const notes = round.notesAt(at);
    const { kind } = round.press(key, at);
    observer.press(id, key, velocity / 127, at, notes, kind);
  }
  return { ...observer, press, round };
}

test('touch holds scale to the selected speed and join only consecutive notes', () => {
  const play = setup(0, 0.5);
  play.press(1, 60, 0);
  play.lift(1, 1.96);
  play.press(1, 62, 2);
  play.lift(1, 2.6);
  play.press(1, 64, 4);
  play.lift(1, 8);
  const { duration, touch, dynamics } = play.finish();
  assert.deepEqual(duration, { count: 3, median: 98, short: 1, long: 0, firstShort: { measure: '1', beat: 2, hand: 'right' } });
  assert.deepEqual(touch, { count: 2, connected: 1, detached: 1, overlap: 0 });
  assert.equal(dynamics.count, 0, 'touch has no velocity sensor');
  assert.equal(play.round.run.points, 300, 'hold lengths never change points');
});

test('mic estimates, accessibility clicks, missed attacks and incomplete chords cannot create expression evidence', () => {
  const play = setup(4);
  play.press('mic:52', 52, 0);
  play.press('assistive:1', 60, 0);
  play.lift('mic:52', 0.9);
  play.lift('assistive:1', 0.99);
  play.press('midi:0:50', 50, 1);
  play.press('midi:0:60', 60, 1.05); // wrong
  play.lift('midi:0:60', 1.5);
  const result = play.finish();
  assert.equal(result.duration.count, 0);
  assert.equal(result.touch.count, 0);
  assert.equal(result.balance.count, 0);
  assert.equal(result.dynamics.count, 1);
  assert.equal(result.pedal.count, 0);
});

test('MIDI compares simultaneous top and supporting keys, written dynamics and one physical pedal across channels', () => {
  const copy = structuredClone(study);
  copy.measures[4].directions = [
    { kind: 'dynamic', value: 'p' }, { kind: 'dynamic', at: 1, value: 'f' },
    { kind: 'pedal', value: 'down' }, { kind: 'pedal', value: 'change', at: 1 }, { kind: 'pedal', value: 'up', at: 2 },
  ];
  const play = setup(4, 1, compileSong(copy));
  for (const channel of [0, 1]) {
    play.pedal(channel, true, -0.1);
  }
  play.press('midi:0:60', 60, 0, 60);
  play.press('midi:1:52', 52, 0, 40);
  play.lift('midi:0:60', 0.54);
  play.lift('midi:1:52', 1.01);
  play.pedal(0, false, 1.02);
  play.pedal(1, false, 1.05);
  play.pedal(0, true, 1.15);
  play.pedal(0, false, 2.1);
  play.press('midi:1:50', 50, 1, 90);
  play.press('midi:0:62', 62, 1, 80);
  const result = play.finish();
  assert.deepEqual(result.balance, { count: 2, leading: 1, difference: 5, firstQuiet: { measure: '5', beat: 2 } });
  assert.deepEqual(result.pedal, { count: 4, coverage: 50, lifts: 2, marked: 3, aligned: 3 });
  assert.deepEqual(result.dynamics, { count: 4, low: 40, high: 90, contrast: [
    { mark: 'p', average: 50 }, { mark: 'f', average: 85 },
  ] });
});

test('MIDI distinguishes a physical key lift from the sounding release under sustain', async t => {
  const port = { name: 'Test', state: 'connected', onmidimessage: null, async open() {}, async close() {} };
  const events = [];
  const midi = createMidiInput({
    onChange() {}, onPress() {}, onRelease: id => events.push(['sound off', id]),
    onLift: id => events.push(['lift', id]), onPedal: (ch, down) => events.push(['pedal', ch, down]),
  }, { requestMIDIAccess: async () => /** @type {any} */ ({ inputs: new Map([['test', port]]) }) });
  t.after(midi.disconnect);
  await midi.connect();
  for (const data of [[0x90, 60, 90], [0xb0, 64, 127], [0xb0, 64, 92], [0x90, 60, 0], [0x80, 60, 0], [0xb0, 64, 0]]) {
    port.onmidimessage({ data });
  }
  assert.deepEqual(events, [['pedal', 0, true], ['lift', 'midi:0:60'], ['pedal', 0, false], ['sound off', 'midi:0:60']]);
});

test('pedal taps entirely outside the passage and a starting reset are not counted', () => {
  const copy = structuredClone(study);
  copy.measures[0].directions = [{ kind: 'pedal', value: 'up' }];
  const play = setup(0, 1, compileSong(copy));
  play.pedal(0, true, -1.2);
  play.pedal(0, false, -0.5);
  play.pedal(0, true, 4.1);
  assert.deepEqual(play.finish().pedal, { count: 0, coverage: 0, lifts: 0, marked: 0, aligned: 0 });
});
