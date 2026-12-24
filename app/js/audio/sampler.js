// Sampled instruments. Loads an instrument described by a manifest and plays notes on the
// Web Audio clock: strike, hold, and dampers falling when the key or pedal is released.

import { shapeNote, roomResponse } from './tone.js';

/**
 * @typedef {object} Instrument
 * @property {string} name
 * @property {number} gain
 * @property {Instrument} [fallback]
 * @property {{kind: 'slots', file: string, first: number, last: number, seconds: number}
 *   | {kind: 'files', shape: boolean, files: Record<string, string>, softFiles?: Record<string, string>}} samples
 *   slots: one file with a fixed-length slot per key. files: MIDI number to file name
 *
 * @typedef {'loading'|'ready'|'failed'} SoundStatus
 */

// The original mono recording is band-limited. Keep more of the stereo grand’s overtones.
const DECODE_RATE = 22050;
const NOTE_SECONDS = 7;

/**
 * @param {string} manifestUrl
 * @param {{onStatus?: (status: SoundStatus) => void, onBlocked?: () => void}} [handlers]
 */
export function createSampler(manifestUrl, { onStatus = () => {}, onBlocked = () => {} } = {}) {
  /** @type {AudioContext|null} */
  let context = null;
  /** @type {GainNode} */
  let master;
  /** @type {DynamicsCompressorNode} */
  let limiter;
  /** @type {GainNode} */
  let bus;
  let volume = 0.76, clickVolume = 0.65;
  /** @type {GainNode} */
  let clickBus;
  /** @type {AudioBuffer[]} */
  let ticks;
  /** @type {Instrument|null} */
  let instrument = null;
  /** Raw mono recording per MIDI key. @type {Map<number, Float32Array<ArrayBuffer>>} */
  const recordings = new Map();
  /** Finished buffers, made the first time a key is needed. @type {Map<number, AudioBuffer>} */
  const buffers = new Map();
  /** @type {Map<number, AudioBuffer>} */
  const softBuffers = new Map();
  const voices = new Set();
  let resumeCheck = /** @type {ReturnType<typeof setTimeout>|null} */ (null);
  const base = new URL('.', new URL(manifestUrl, document.baseURI));

  const loudness = () => volume ** 1.6;

  const loaded = load().then(() => onStatus('ready'), error => {
    console.warn('Instrument recording unavailable.', error);
    onStatus('failed');
  });

  async function load() {
    onStatus('loading');
    const get = async url => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${url}: ${response.status}`);
      return response;
    };
    /** @type {Instrument} */
    const manifest = await (await get(manifestUrl)).json();
    /** @param {Instrument} layer */
    async function read(layer) {
      const { samples } = layer;
      const rate = samples.kind === 'slots' || samples.shape ? DECODE_RATE : 32000;
      const decoder = new OfflineAudioContext(2, 1, rate);
      const decode = async file => decoder.decodeAudioData(await (await get(new URL(file, base))).arrayBuffer());
      if (samples.kind === 'slots') {
        const all = mono(await decode(samples.file));
        const size = samples.seconds * rate;
        for (let midi = samples.first; midi <= samples.last; midi++) {
          const from = (midi - samples.first) * size;
          recordings.set(midi, all.subarray(from, from + size));
        }
      } else {
        // Bound decoding work on phones. Publish the complete instrument at once
        // so a failed download can't mix old and new recordings on adjacent keys.
        const files = Object.entries(samples.files);
        if (!files.length) throw new Error('No instrument samples');
        const decoded = new Map();
        const worker = async () => {
          while (files.length) {
            const [key, file] = files.pop();
            try {
              const normal = await decode(file);
              const soft = samples.softFiles?.[key];
              decoded.set(Number(key), { normal, soft: soft && await decode(soft) });
            } catch (error) {
              files.length = 0;
              throw error;
            }
          }
        };
        await Promise.all(Array.from({ length: 5 }, worker));
        for (const [key, pair] of decoded) {
          if (samples.shape) recordings.set(key, mono(pair.normal));
          else buffers.set(key, pair.normal);
          if (pair.soft) softBuffers.set(key, pair.soft);
        }
      }
      instrument = layer;
    }
    try { await read(manifest); }
    catch (error) {
      if (!manifest.fallback) throw error;
      console.warn('Using the backup piano recording.', error);
      await read(manifest.fallback);
    }
  }

  function mono(buffer) {
    const mix = Float32Array.from(buffer.getChannelData(0));
    for (let c = 1; c < buffer.numberOfChannels; c++) {
      const other = buffer.getChannelData(c);
      for (let i = 0; i < mix.length; i++) mix[i] += other[i];
    }
    if (buffer.numberOfChannels > 1) for (let i = 0; i < mix.length; i++) mix[i] /= buffer.numberOfChannels;
    return mix;
  }

  // The browser can lose the output device even while its audio clock keeps
  // advancing. Drop only the live graph. The recordings survive a reconnect.
  function disconnect() {
    clearTimeout(resumeCheck);
    resumeCheck = null;
    if (!context) return;
    voices.clear();
    master?.disconnect();
    if (context.state !== 'closed') context.close().catch(() => {});
    context = master = bus = clickBus = ticks = limiter = null;
  }

  /** Call from a tap or key press. Browsers only allow sound to start there. */
  function unlock() {
    try {
      if (context?.state === 'closed') disconnect();
      if (!context) build();
      if (context.state !== 'running') {
        // Some browsers leave resume() pending indefinitely. Don't leave the
        // player apparently running on a frozen audio clock.
        clearTimeout(resumeCheck);
        const check = () => {
          if (resumeCheck !== timer || context.state === 'running') return;
          clearTimeout(resumeCheck);
          resumeCheck = null;
          onBlocked();
        };
        const timer = resumeCheck = setTimeout(check, 1500);
        context.resume().catch(check);
      }
      return true;
    } catch (error) {
      disconnect();
      console.error(error);
      onBlocked();
      return false;
    }
  }

  function build() {
    // Lets an iPhone play with its silent switch on, as music apps do. Safari only.
    const { audioSession } = /** @type {any} */ (navigator);
    if (audioSession && navigator.maxTouchPoints) {
      try { audioSession.type = 'playback'; } catch { /* Use the browser's default output. */ }
    }
    context = new AudioContext({ latencyHint: 'interactive' });
    master = context.createGain();
    master.gain.value = loudness();
    // Only catches peaks. The mix below is set so ordinary playing never reaches it.
    limiter = context.createDynamicsCompressor();
    Object.entries({ threshold: -3, knee: 3, ratio: 14, attack: 0.002, release: 0.2 }).forEach(([name, value]) => { limiter[name].value = value; });
    bus = context.createGain();
    bus.gain.value = 2.2;
    const room = context.createConvolver();
    const response = context.createBuffer(2, Math.floor(1.5 * context.sampleRate), context.sampleRate);
    for (const channel of [0, 1]) response.copyToChannel(/** @type {Float32Array<ArrayBuffer>} */ (roomResponse(context.sampleRate, channel)), channel);
    room.buffer = response;
    const wet = context.createGain();
    wet.gain.value = 0.2;
    clickBus = context.createGain();
    clickBus.gain.value = clickVolume;
    clickBus.connect(master);
    ticks = [makeTick(860), makeTick(1280)];
    bus.connect(master);
    bus.connect(room).connect(wet).connect(master);
    master.connect(limiter).connect(context.destination);
    // iOS opens the output only if a sound starts inside the gesture.
    const silent = context.createBufferSource();
    silent.buffer = context.createBuffer(1, 1, context.sampleRate);
    silent.connect(master);
    silent.start();
  }

  // A short, dry woodblock. No reverb, so the next piano attack stays clear.
  function makeTick(hz) {
    const rate = context.sampleRate;
    const buffer = context.createBuffer(1, Math.ceil(rate * 0.072), rate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < channel.length; i++) {
      const t = i / rate, phase = 2 * Math.PI * hz * t;
      channel[i] = Math.min(1, t * 2500) * (0.70 * Math.sin(phase) * Math.exp(-67 * t)
        + 0.32 * Math.sin(phase * 2.68) * Math.exp(-148 * t));
    }
    return buffer;
  }

  /** @param {number} when @param {boolean} accent */
  function click(when, accent) {
    if (!context) return SILENT;
    const source = context.createBufferSource();
    source.buffer = ticks[Number(accent)];
    source.connect(clickBus);
    source.onended = () => source.disconnect();
    source.start(when);
    return { cancel: () => source.stop() };
  }

  function bufferFor(midi) {
    let buffer = buffers.get(midi);
    if (!buffer) {
      const { samples } = instrument;
      const raw = recordings.get(midi);
      const data = samples.kind === 'slots' || samples.shape ? shapeNote(raw, DECODE_RATE, midi, NOTE_SECONDS) : raw;
      buffer = new AudioBuffer({ length: data.length, sampleRate: DECODE_RATE });
      buffer.copyToChannel(/** @type {Float32Array<ArrayBuffer>} */ (data), 0);
      buffers.set(midi, buffer);
    }
    return buffer;
  }

  /** The nearest key that was recorded. Keys outside the recording are shifted from it. */
  function nearest(midi) {
    let best = -1;
    for (const key of (recordings.size ? recordings : buffers).keys()) {
      const difference = Math.abs(key - midi) - Math.abs(best - midi);
      if (best < 0 || difference < 0 || (!difference && key < best)) best = key;
    }
    return best;
  }

  /**
   * @param {number} midi
   * @param {{when?: number, release?: number, offset?: number, velocity?: number, kind?: string}} [options]
   *   Clock times. `release` is when the dampers fall. `offset` joins a note part-way
   */
  function play(midi, { when = 0, release = Infinity, offset = 0, velocity = 0.8, kind = 'key' } = {}) {
    if (!context) return SILENT;
    const start = Math.max(context.currentTime, when);
    // Striking a string that is already sounding stops its previous vibration.
    for (const voice of voices) if (voice.midi === midi && voice.start < start) voice.releaseAt(start, 0.06);

    const gain = context.createGain();
    const level = velocity ** 1.25;
    const fadeIn = offset ? 0.05 : 0.002;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(level, start + fadeIn);
    const pan = context.createStereoPanner();
    pan.pan.value = buffers.size && !recordings.size ? 0 : Math.max(-0.45, Math.min(0.45, (midi - 62) / 60));
    gain.connect(pan).connect(bus);

    const sources = instrument ? recorded(midi, start, offset, velocity, gain) : synthesised(midi, start, offset, gain);
    // Bass dampers take longer to stop their heavier strings.
    const damping = 0.05 + 0.09 * Math.max(0, Math.min(1, (84 - midi) / 60));
    let releasedAt = Infinity, releasedWith = damping;

    const voice = {
      midi, kind, start,
      /** @param {number} time @param {number} [constant] */
      releaseAt(time, constant = damping) {
        if (gain.context !== context) return;
        const now = context.currentTime, at = Math.max(time, now, start + fadeIn);
        const { gain: param } = gain;
        const already = releasedAt < now;
        if (already && constant >= damping) return;
        const current = already ? level * Math.exp(-(now - releasedAt) / releasedWith) : level;
        param.cancelScheduledValues(Math.max(now, start + fadeIn + 1e-4));
        if (already) param.setValueAtTime(current, now);
        param.setTargetAtTime(0, at, constant);
        releasedAt = at;
        releasedWith = constant;
        for (const source of sources) source.stop(at + constant * 8);
      },
      cancel() {
        if (gain.context !== context) return;
        for (const source of sources) source.stop();
        gain.disconnect();
      },
    };
    voices.add(voice);
    sources[0].onended = () => { gain.disconnect(); pan.disconnect(); voices.delete(voice); };
    if (release < Infinity) voice.releaseAt(release);
    return voice;
  }

  function recorded(midi, start, offset, velocity, target) {
    const key = nearest(midi);
    const source = context.createBufferSource();
    source.buffer = (velocity < 0.70 && softBuffers.get(key)) || bufferFor(key);
    source.playbackRate.value = 2 ** ((midi - key) / 12);
    const trim = context.createGain();
    trim.gain.value = instrument.gain;
    // Soft strikes have fewer overtones.
    const tone = context.createBiquadFilter();
    tone.type = 'lowpass';
    tone.Q.value = 0.3;
    tone.frequency.value = !recordings.size ? 6500 + 8000 * velocity
      : Math.min(9000, 440 * 2 ** ((midi - 69) / 12) * (2.5 + 9 * velocity));
    source.connect(tone).connect(trim).connect(target);
    source.start(start, Math.min(offset * source.playbackRate.value, source.buffer.duration - 0.01));
    return [source];
  }

  /** Stands in until the recording is ready, or if it cannot be loaded. */
  function synthesised(midi, start, offset, target) {
    const frequency = 440 * 2 ** ((midi - 69) / 12);
    return [0.3, 0.17, 0.085, 0.05, 0.022, 0.014].map((amplitude, index) => {
      const partial = index + 1;
      const oscillator = context.createOscillator();
      const fade = context.createGain();
      const constant = 1.5 / (1 + index * 0.7);
      oscillator.frequency.value = frequency * partial * Math.sqrt(1 + 0.00014 * partial * partial);
      fade.gain.setValueAtTime(amplitude * Math.exp(-offset / constant), start);
      fade.gain.setTargetAtTime(0, start, constant);
      oscillator.connect(fade).connect(target);
      oscillator.start(start);
      oscillator.stop(start + NOTE_SECONDS);
      return oscillator;
    });
  }

  return {
    unlock, disconnect, play, loaded, click,
    // Only during a manual sound check. This measures the final signal sent
    // to the browser, which cannot tell us if the physical speakers are on.
    async checkOutput() {
      const output = limiter;
      const meter = output.context.createAnalyser();
      const samples = new Float32Array(meter.fftSize);
      output.connect(meter);
      try {
        for (let i = 0; i < 24; i++) {
          await new Promise(resolve => setTimeout(resolve, 50));
          if (output !== limiter) return null;
          meter.getFloatTimeDomainData(samples);
          if (samples.some(value => Math.abs(value) > 0.0001)) return true;
        }
        return false;
      } finally { output.disconnect(meter); }
    },
    get name() { return instrument?.name ?? 'Simple tone'; },
    /** @param {number} value */
    setClickVolume(value) {
      clickVolume = value;
      clickBus?.gain.setTargetAtTime(value, context.currentTime, 0.02);
    },
    /** Prepare keys ahead of time so the first press is instant. @param {Iterable<number>} keys */
    async prepare(keys) {
      await loaded;
      for (const midi of new Set([...keys].map(nearest))) {
        if (!instrument || buffers.has(midi)) continue;
        await new Promise(resolve => setTimeout(resolve));
        bufferFor(midi);
      }
    },
    /** @param {string} [kind] */
    hush(kind) {
      for (const voice of voices) if (!kind || voice.kind === kind) voice.releaseAt(context.currentTime, 0.04);
    },
    /** @param {number} value 0 to 1 */
    setVolume(value) {
      volume = value;
      master?.gain.setTargetAtTime(loudness(), context.currentTime, 0.02);
    },
    now: () => context?.currentTime ?? 0,
    /** Seconds between the audio clock and the listener. Large on Bluetooth headphones. */
    latency: () => (context ? (context.outputLatency || context.baseLatency || 0) : 0),
  };
}

const SILENT = { midi: 0, kind: '', start: 0, releaseAt() {}, cancel() {} };
