// Listen to one MIDI keyboard. Only connect() requests access, after a user gesture.
// A computer can list ports that never play, such as a virtual cable or a control port,
// so listen to every one until the first note shows which is the piano.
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
  /** The keyboard being played. @type {MIDIInput|null} */
  let input = null;
  /** Every port in use until then. @type {Map<MIDIInput, 'opening'|'open'|'failed'>} */
  const ports = new Map();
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

  /** @param {MIDIInput} port @param {MIDIMessageEvent} event */
  function message(port, { data }) {
    if (data?.length !== 3) return;
    const [status, number, value] = data;
    const kind = status & 0xf0, channel = status & 0x0f;
    if (!input && ports.size > 1 && (kind !== 0x90 || !value)) return;
    if (!input) {
      input = port;
      for (const other of ports.keys()) if (other !== port) close(other);
      update();
    }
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

  /** @param {MIDIInput} port */
  function close(port) {
    ports.delete(port);
    port.onmidimessage = null;
    port.close().catch(() => {}); // The device may already be gone.
    if (port !== input) return;
    input = null;
    silence();
  }

  function stop() {
    attempt++;
    if (access) access.onstatechange = null;
    access = null;
    for (const port of [...ports.keys()]) close(port);
  }

  function update() {
    const open = [...ports.keys()].filter(port => ports.get(port) === 'open');
    if (open.length) report('connected', open[0].name || 'MIDI keyboard');
    else if ([...ports.values()].includes('opening')) report('connecting');
    else if (!ports.size) report('waiting');
    else { stop(); report('error'); }
  }

  /** @param {MIDIInput} port */
  async function listen(port) {
    ports.set(port, 'opening');
    let result = /** @type {'open'|'failed'} */ ('open');
    try { await port.open(); } catch { result = 'failed'; } // Another app may be using it.
    if (ports.get(port) !== 'opening') return;
    ports.set(port, result);
    if (result === 'open') port.onmidimessage = event => message(port, event);
    update();
  }

  // Opening a port also fires statechange. Once a keyboard is played, keep it until unplugged.
  async function select() {
    if (!access) return;
    const devices = [...access.inputs.values()].filter(port => port.state === 'connected');
    for (const port of [...ports.keys()]) if (!devices.includes(port)) close(port);
    const added = input ? [] : devices.filter(port => !ports.has(port));
    const opening = added.map(listen);
    update();
    await Promise.all(opening);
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
