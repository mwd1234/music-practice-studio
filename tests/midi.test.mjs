import test from 'node:test';
import assert from 'node:assert/strict';
import { createMidiInput } from '../app/js/input/midi.js';

function keyboard(name = 'Piano') {
  return {
    name, state: 'connected', onmidimessage: null, opened: false,
    async open() { this.opened = true; },
    async close() { this.opened = false; },
    send(...bytes) { this.onmidimessage?.({ data: Uint8Array.from(bytes) }); },
  };
}

function rig() {
  const events = [], statuses = [];
  const access = { inputs: new Map(), onstatechange: null };
  const handlers = {
    onPress: (id, midi, velocity) => events.push(['press', id, midi, velocity]),
    onRelease: id => events.push(['release', id]),
    onChange: state => statuses.push(state.status),
  };
  let requests = 0;
  const source = { async requestMIDIAccess() { requests++; return /** @type {any} */ (access); } };
  const midi = createMidiInput(handlers, source);
  return { events, statuses, access, handlers, source, midi, requests: () => requests };
}

test('MIDI only asks on connect, hot-plugs a keyboard, and releases keys on unplug and disconnect', async () => {
  const { midi, requests, access, events, statuses } = rig();
  assert.equal(requests(), 0);
  assert.equal(midi.state.status, 'off');
  await midi.connect();
  await midi.connect();
  assert.equal(requests(), 1);
  assert.equal(midi.state.status, 'waiting');
  const first = keyboard(), second = keyboard('Other');
  access.inputs.set('1', first);
  await access.onstatechange();
  assert.deepEqual(midi.state, { status: 'connected', name: 'Piano' });
  first.send(0x90, 60, 127);
  access.inputs.set('2', second);
  await access.onstatechange();
  assert.equal(second.opened, false);
  first.state = 'disconnected';
  await access.onstatechange();
  assert.equal(first.opened, false);
  assert.equal(midi.state.name, 'Other');
  first.send(0x90, 64, 127);
  second.send(0x91, 60, 80);
  midi.disconnect();
  second.send(0x90, 64, 127);
  assert.equal(access.onstatechange, null);
  assert.equal(second.opened, false);
  assert.deepEqual(events, [
    ['press', 'midi:0:60', 60, 1], ['release', 'midi:0:60'],
    ['press', 'midi:1:60', 60, 80 / 127], ['release', 'midi:1:60'],
  ]);
  assert.deepEqual(statuses, ['connecting', 'waiting', 'connecting', 'connected', 'connecting', 'connected', 'off']);
});

test('MIDI handles note-off, zero velocity and pedal by channel, including repeated strikes', async () => {
  const { midi, access, events } = rig();
  const port = keyboard();
  access.inputs.set('1', port);
  await midi.connect();
  port.send(0xf8);
  port.send(0xe0, 60, 100);
  port.send(0x90, 20, 100);
  port.send(0x90, 109, 100);
  port.send(0x80, 60, 1);
  port.send(0xb0, 64, 64);
  port.send(0x90, 60, 127);
  port.send(0x90, 60, 0);
  port.send(0x91, 60, 100);
  port.send(0x81, 60, 20);
  port.send(0x90, 60, 80);
  port.send(0x80, 60, 0);
  port.send(0x90, 64, 127);
  port.send(0xb0, 64, 63);
  assert.deepEqual(events, [
    ['press', 'midi:0:60', 60, 1],
    ['press', 'midi:1:60', 60, 100 / 127], ['release', 'midi:1:60'],
    ['release', 'midi:0:60'], ['press', 'midi:0:60', 60, 80 / 127],
    ['press', 'midi:0:64', 64, 1], ['release', 'midi:0:60'],
  ]);
  events.length = 0;
  midi.silence();
  port.send(0x80, 64, 0);
  port.send(0x90, 64, 127);
  port.send(0xb0, 123, 0);
  assert.deepEqual(events, [['release', 'midi:0:64'], ['press', 'midi:0:64', 64, 1], ['release', 'midi:0:64']]);
});

test('unavailable MIDI, permission refusal and a busy input leave the app usable', async () => {
  const { handlers, source, midi, access } = rig();
  const unsupported = createMidiInput(handlers, {});
  assert.equal(unsupported.supported, false);
  await unsupported.connect();
  assert.equal(unsupported.state.status, 'unsupported');
  const grantAccess = source.requestMIDIAccess;
  source.requestMIDIAccess = async () => { throw new DOMException('Denied', 'SecurityError'); };
  await midi.connect();
  assert.equal(midi.state.status, 'denied');
  const port = keyboard();
  access.inputs.set('1', port);
  source.requestMIDIAccess = grantAccess;
  port.open = async () => { throw new Error('In use'); };
  await midi.connect();
  assert.equal(midi.state.status, 'error');
  assert.equal(access.onstatechange, null);
  assert.equal(port.onmidimessage, null);
});

test('disconnect while waiting for a permission or a port never reconnects later', async () => {
  const { access, midi } = rig();
  const port = keyboard();
  access.inputs.set('1', port);
  const permission = midi.connect();
  midi.disconnect();
  await permission;
  assert.equal(port.opened, false);
  assert.equal(access.onstatechange, null);
  const opening = midi.connect();
  await Promise.resolve();
  assert.equal(port.opened, true);
  midi.disconnect();
  await opening;
  assert.equal(port.onmidimessage, null);
  assert.equal(port.opened, false);
  assert.equal(midi.state.status, 'off');
});

test('with several MIDI ports, the first one played is the piano and the rest are let go', async () => {
  const { midi, access, events, statuses } = rig();
  const cable = keyboard('Virtual cable'), piano = keyboard('Piano'), busy = keyboard('Busy');
  busy.open = async () => { throw new Error('In use'); };
  access.inputs.set('1', busy);
  access.inputs.set('2', cable);
  await midi.connect();
  assert.equal(midi.state.status, 'connected');
  access.inputs.set('3', piano); // plugged in later
  await access.onstatechange();
  cable.send(0xb0, 64, 127); // chatter from a port that never plays
  piano.send(0x90, 60, 127);
  assert.deepEqual(midi.state, { status: 'connected', name: 'Piano' });
  assert.equal(cable.opened, false);
  await access.onstatechange();
  assert.equal(cable.opened, false);
  cable.send(0x90, 62, 127);
  piano.send(0x80, 60, 0);
  assert.deepEqual(events, [['press', 'midi:0:60', 60, 1], ['release', 'midi:0:60']]);
  piano.state = 'disconnected';
  await access.onstatechange();
  assert.deepEqual(midi.state, { status: 'connected', name: 'Virtual cable' });
  midi.disconnect();
  assert.equal(cable.opened, false);
  assert.ok(!statuses.includes('error'));
});
