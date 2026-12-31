// What the instrument asks Web Audio to do. Only the clock and the volume changes are kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSampler } from '../app/js/audio/sampler.js';

const changes = [];
class Param {
  value = 0;
  setValueAtTime() {}
  linearRampToValueAtTime() {}
  exponentialRampToValueAtTime() {}
  cancelScheduledValues() {}
  setTargetAtTime(value, at, constant) { changes.push({ param: this, value, at, constant }); }
}
class Context {
  state = 'running';
  currentTime = 10;
  sampleRate = 48000;
  destination = {};
  #node = () => ({ context: this, gain: new Param(), pan: new Param(), frequency: new Param(), threshold: new Param(),
    knee: new Param(), ratio: new Param(), attack: new Param(), release: new Param(),
    connect: next => next, disconnect() {}, start() {}, stop() {} });
  createGain = this.#node; createDynamicsCompressor = this.#node; createConvolver = this.#node;
  createBufferSource = this.#node; createOscillator = this.#node; createStereoPanner = this.#node;
  createBuffer = (channels, length) => ({ copyToChannel() {}, getChannelData: () => new Float32Array(length) });
  async close() {}
}

test('a repeated note never holds the one before it through a rest', async t => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  Object.assign(globalThis, { AudioContext: Context, document: { baseURI: 'http://localhost/' } });
  const sampler = createSampler('sound/piano.json');
  await new Promise(resolve => setTimeout(resolve, 10)); // Without the recordings, it uses the stand-in tone.
  assert.ok(sampler.unlock());
  /** The last release asked for on each note's own volume. */
  function releases(play) {
    changes.length = 0;
    play();
    const last = new Map();
    // The stand-in tone also fades by itself, but far more slowly than a damper.
    for (const { param, at, constant } of changes) if (constant < 0.2) last.set(param, at);
    return [...last.values()];
  }
  // Let go at 10.4, then played again at 10.5.
  assert.deepEqual(releases(() => {
    sampler.play(60, { when: 10.1, release: 10.4 });
    sampler.play(60, { when: 10.5, release: 10.9 });
  }), [10.4, 10.9]);
  // Still held at 11.5, so the new strike stops the old sound there.
  assert.deepEqual(releases(() => {
    sampler.play(62, { when: 11.1, release: 13 });
    sampler.play(62, { when: 11.5, release: 12 });
  }), [11.5, 12]);
});
