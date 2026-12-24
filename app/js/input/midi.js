// Listen to one MIDI keyboard. Only connect() requests access, after a user gesture.
import { FIRST_KEY, LAST_KEY } from '../music/pitch.js';

/** @typedef {'off'|'unsupported'|'connecting'|'denied'|'error'|'waiting'|'connected'} MidiStatus */
/** @typedef {{status: MidiStatus, name: string}} MidiState */

/**
 * @param {object} handlers
 * @param {(id: string, midi: number, velocity: number) => void} handlers.onPress
 * @param {(id: string) => void} handlers.onRelease
 * @param {(id: string) => void} [handlers.onLift] Physical key lift, independent of sustain.
 * @param {(channel: number, down: boolean) => void} [handlers.onPedal]
 * @param {(state: MidiState) => void} handlers.onChange
 * @param {{requestMIDIAccess?: () => Promise<MIDIAccess>}} [source]
 */
export function createMidiInput({ onPress, onRelease, onChange, onLift, onPedal }, source = globalThis.navigator) {
  const supported = typeof source?.requestMIDIAccess === 'function';
  /** @type {MidiState} */
  let state = { status: supported ? 'off' : 'unsupported', name: '' };
  /** @type {MIDIAccess|null} */
  let access = null;
  /** @type {MIDIInput|null} */
  let input = null;
  let attempt = 0;

  /** @param {MidiStatus} status */
  function report(status, name = '') {
    if (state.status === status && state.name === name) return;
    state = { status, name };
    onChange(state);
  }

  /** @type {Map<string, {channel: number, lifted: boolean}>} */
  const keys = new Map();
  const pedal = new Set();
  function release(id) {
    if (keys.delete(id)) onRelease(id);
  }
  function silence() {
    for (const channel of pedal) onPedal?.(channel, false);
    pedal.clear();
    for (const id of keys.keys()) release(id);
  }

  /** @param {MIDIMessageEvent} event */
  function message({ data }) {
    if (data?.length !== 3) return;
    const [status, number, value] = data;
    const kind = status & 0xf0, channel = status & 0x0f;
    if (kind === 0xb0) {
      // Sustain holds released notes on this channel until the damper pedal lifts.
      if (number === 64 && value >= 64) {
        if (!pedal.has(channel)) onPedal?.(channel, true);
        pedal.add(channel);
      } else if ([64, 120, 121, 123].includes(number)) {
        if (pedal.delete(channel)) onPedal?.(channel, false);
        const all = number === 120 || number === 123; // All sound off, all notes off.
        for (const [id, key] of keys) if (key.channel === channel && (all || key.lifted)) release(id);
      }
      return;
    }
    if (number < FIRST_KEY || number > LAST_KEY) return;
    const id = `midi:${channel}:${number}`;
    if (kind === 0x90 && value > 0) {
      release(id); // A repeated strike replaces the previous sustained note.
      keys.set(id, { channel, lifted: false });
      onPress(id, number, value / 127);
    } else if ((kind === 0x80 || kind === 0x90) && keys.has(id)) {
      if (keys.get(id).lifted) return;
      onLift?.(id);
      if (pedal.has(channel)) keys.get(id).lifted = true;
      else release(id);
    }
  }

  function detach() {
    if (!input) return;
    input.onmidimessage = null;
    input.close().catch(() => {}); // The device may already be gone.
    input = null;
    silence();
  }

  function stop() {
    attempt++;
    if (access) access.onstatechange = null;
    access = null;
    detach();
  }

  // Opening a port also fires statechange. Keep this keyboard until unplugged.
  async function select() {
    if (!access) return;
    const devices = [...access.inputs.values()].filter(port => port.state === 'connected');
    if (devices.includes(input)) return;
    detach();
    const port = devices[0];
    if (!port) { report('waiting'); return; }
    const current = ++attempt;
    input = port;
    report('connecting');
    try {
      await port.open();
    } catch {
      if (current === attempt && input === port) { stop(); report('error'); }
      return;
    }
    if (current !== attempt || input !== port) return;
    port.onmidimessage = message;
    report('connected', port.name || 'MIDI keyboard');
  }

  async function connect() {
    if (!supported || access || state.status === 'connecting') return;
    const current = ++attempt;
    report('connecting');
    try {
      const result = await source.requestMIDIAccess();
      if (current !== attempt) return; // Disconnected while the permission dialog was open.
      access = result;
      access.onstatechange = select;
      await select();
    } catch (error) {
      if (current !== attempt) return;
      stop();
      const name = error instanceof Error ? error.name : '';
      report(['NotAllowedError', 'SecurityError'].includes(name) ? 'denied' : 'error');
    }
  }

  return {
    supported, get state() { return state; }, connect, silence,
    disconnect() { stop(); report(supported ? 'off' : 'unsupported'); },
  };
}
