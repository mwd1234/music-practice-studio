import test from 'node:test';
import assert from 'node:assert/strict';
import { createMicrophone } from '../app/js/input/microphone.js';
import { createRecognizer } from '../app/js/input/recognizer.js';
import { createChordRecognizer } from '../app/js/input/chords.js';
import { calibrationKeys } from '../app/js/input/profile.js';

const profile = {
  cents: 12, noise: 0.001,
  keys: calibrationKeys.map(m => [m, 1000, 400, 200, 100, 50, 0, 0, 0, 0, 0]),
};

function rig() {
  const statuses = [], requests = [], streams = [], contexts = [], readings = [];
  const handlers = {
    onPress: assert.fail, onRelease: assert.fail, onReading: reading => readings.push(reading),
    onChange: state => statuses.push(state.status),
  };
  const devices = {
    async getUserMedia(options) {
      requests.push(options);
      const track = { stopped: false, onended: null, stop() { this.stopped = true; } };
      streams.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    },
  };
  const document = Object.assign(new EventTarget(), { hidden: false });
  const source = Object.assign(new EventTarget(), {
    document, navigator: { mediaDevices: devices },
    AudioContext: class {
      constructor() { contexts.push(this); }
      currentTime = 0;
      sampleRate = 48000;
      async resume() {}
      createMediaStreamSource() { return { connect() {} }; }
      createAnalyser() { return { getFloatTimeDomainData() {} }; }
      async close() { this.closed = true; }
    },
  });
  const mic = createMicrophone(handlers, /** @type {any} */ (source));
  return { mic, source, handlers, requests, streams, contexts, statuses, readings };
}

test('refreshing calibration only resets recognition when the active measurements change', async t => {
  const { mic, readings } = rig();
  t.after(mic.disconnect);
  await mic.connect();
  mic.setProfile();
  assert.equal(readings.length, 0, 'no saved calibration');
  mic.setProfile(profile);
  assert.equal(readings.length, 1);
  mic.setProfile(structuredClone(profile));
  assert.equal(readings.length, 1, 'same profile from another read');
  const changed = structuredClone(profile);
  changed.keys[0][2]++;
  mic.setProfile(changed);
  assert.equal(readings.length, 2, 'new key measurements');
  mic.setProfile({ ...changed, cents: 5 });
  assert.equal(readings.length, 3, 'new tuning');
  mic.setProfile({ ...changed, cents: 5, noise: 0.002 });
  assert.equal(readings.length, 4, 'new noise floor');
  mic.setProfile();
  assert.equal(readings.length, 5, 'disabled calibration');
  mic.setProfile();
  assert.equal(readings.length, 5, 'still disabled');
});

test('restoring the same profile ends both calibration and comparison and resumes practice', async t => {
  let poll;
  t.mock.method(globalThis, 'setInterval', fn => { poll = fn; });
  const { mic, contexts, readings } = rig();
  t.after(mic.disconnect);
  mic.setProfile(profile);
  await mic.connect();
  function resume() {
    mic.setProfile(profile);
    contexts[0].currentTime += 0.2;
    poll();
    assert.deepEqual(readings.at(-1)?.pitches, []);
  }
  mic.calibrate(assert.fail);
  resume();
  mic.compare(profile, [60, 64, 67], assert.fail, assert.fail);
  resume();
});

test('only opt-in listening requests the microphone, never video, and leaving the page closes every track', async t => {
  const { mic, requests, streams, contexts, statuses, source } = rig();
  t.after(mic.disconnect);
  assert.equal(mic.state.status, 'off');
  assert.equal(contexts.length, 0);
  assert.equal(requests.length, 0);
  await mic.connect();
  await mic.connect();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].video, false);
  assert.equal(requests[0].audio.echoCancellation, false);
  source.document.hidden = true;
  source.document.dispatchEvent(new Event('visibilitychange'));
  assert.ok(streams[0].stopped && contexts[0].closed);
  await mic.connect();
  assert.equal(requests.length, 1, 'hidden pages do not request permission');
  source.document.hidden = false;
  await mic.connect();
  source.dispatchEvent(new Event('pagehide'));
  assert.ok(streams[1].stopped && contexts[1].closed);
  assert.deepEqual(statuses, ['connecting', 'connected', 'off', 'connecting', 'connected', 'off']);
});

test('cancelled permissions cannot attach a stale stream or close a new microphone', async t => {
  const { mic, streams, contexts, statuses } = rig();
  t.after(mic.disconnect);
  const stale = mic.connect();
  mic.disconnect();
  const current = mic.connect();
  await Promise.all([stale, current]);
  assert.ok(streams[0].stopped && contexts[0].closed);
  assert.equal(streams[0].onended, null);
  assert.equal(streams[1].stopped, false);
  assert.equal(mic.state.status, 'connected');
  streams[1].onended();
  assert.ok(streams[1].stopped && contexts[1].closed);
  assert.deepEqual(statuses, ['connecting', 'off', 'connecting', 'connected', 'error']);
});

test('missing hardware, denied access and busy devices fail safely', async t => {
  const { mic, handlers, source, contexts } = rig();
  t.after(mic.disconnect);
  const unsupported = createMicrophone(handlers, /** @type {any} */ ({}));
  await unsupported.connect();
  assert.equal(unsupported.state.status, 'unsupported');
  source.navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('No', 'NotAllowedError'); };
  await mic.connect();
  assert.equal(mic.state.status, 'denied');
  source.navigator.mediaDevices.getUserMedia = async () => { throw new Error('Busy'); };
  await mic.connect();
  assert.equal(mic.state.status, 'error');
  assert.ok(contexts.every(context => context.closed));
});

test('quiet, DC offset and irregular samples never trigger a key', () => {
  const read = createRecognizer(48000);
  const chords = createChordRecognizer(48000);
  const input = new Float32Array(8192);
  let seed = 1;
  for (let i = 0; i < 32; i++) {
    if (i === 3) input.fill(0.04);
    if (i >= 8) {
      for (let k = 0; k < input.length; k++) {
        seed = seed * 16807 % 2147483647;
        input[k] = (seed / 2147483647 - 0.5) * 0.08;
      }
    }
    const { midi, press, level } = read(input, i * 0.012);
    assert.equal(midi, null);
    assert.equal(press, false);
    assert.ok(level >= 0 && level <= 1);
    const poly = chords(input, i * 0.012, [48, 60, 64, 67]);
    assert.deepEqual(poly.presses, []);
    assert.deepEqual(poly.uncertain, []);
    assert.deepEqual(poly.pitches, []);
  }
});
