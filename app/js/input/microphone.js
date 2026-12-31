// One private input graph. Never monitor the microphone through the piano
// output or retain samples beyond the short frame used for pitch detection.
import { createRecognizer } from './recognizer.js';
import { createChordRecognizer, microphoneFrameSize, micPollMs, missedMicFrames } from './chords.js';
import { createCalibration } from './calibration.js';
import { calibrationKeys } from './profile.js';
import { useMicrophone } from '../audio/session.js';

/** @typedef {import('./profile.js').PianoProfile} PianoProfile */
/** @typedef {'off'|'unsupported'|'connecting'|'connected'|'denied'|'error'} MicrophoneStatus */
/** @typedef {{status: MicrophoneStatus}} MicrophoneState */
/** @typedef {{level: number, midi: number|null, cents: number, pitches?:number[], pending?:boolean}} Reading */
/** @typedef {{keys:number[], remaining:number[], timed?:boolean}} MicTarget */
/** @typedef {{heard:number[], uncertain:number[]}} ChordStrike */

/**
 * @param {object} handlers
 * @param {(id: string, midi: number, velocity: number, delay: number) => void} handlers.onPress
 * @param {(id: string) => void} handlers.onRelease
 * @param {(state: MicrophoneState) => void} handlers.onChange
 * @param {(delay:number) => MicTarget|null} [handlers.targets]
 * @param {(midis:number[], delay:number) => void} [handlers.onUncertain]
 * @param {(reading: Reading) => void} handlers.onReading
 * @param {number} [handlers.frameSeconds] Input history requested by the instrument.
 * @param {(samples:Float32Array, now:number, sampleRate:number)=>boolean} [handlers.onFrame]
 *   Guitar consumes chord frames and returns false for a single note or tuning.
 * @param {typeof globalThis} [source]
 */
export function createMicrophone({ onPress, onRelease, onChange, onReading, onUncertain, targets = () => null,
  onFrame, frameSeconds = 0 }, source = globalThis) {
  const devices = source.navigator?.mediaDevices;
  const supported = typeof devices?.getUserMedia === 'function' && !!source.AudioContext;
  /** @type {MicrophoneState} */
  let state = { status: supported ? 'off' : 'unsupported' };
  let attempt = 0, muted = false;
  const held = new Set();
  /** @type {AudioContext|null} */
  let context = null;
  /** @type {MediaStream|null} */
  let stream = null;
  /** @type {ReturnType<typeof createRecognizer>|null} */
  let read = null;
  /** @type {ReturnType<typeof createChordRecognizer>|null} */
  let chords = null;
  /** @type {PianoProfile|undefined} */
  let profile;
  /** @type {((samples: Float32Array, now: number) => void)|null} */
  let setup = null;
  /** @type {{keys:number[], strike:(result:ChordStrike)=>void}|null} */
  let check = null;
  let since = 0;
  let timer, readyAt = 0;

  /** @param {MicrophoneStatus} status */
  function report(status) {
    if (state.status === status) return;
    state = { status };
    onChange(state);
  }

  function release(midi) {
    if (held.delete(midi)) onRelease('mic:' + midi);
  }

  function reset() {
    for (const midi of held) release(midi);
    read = null;
    chords = null;
    onReading({ level: 0, midi: null, cents: 0 });
  }

  /** @param {MediaStream} input */
  function stopTracks(input) {
    for (const track of input.getTracks()) {
      track.onended = null;
      track.stop();
    }
  }

  /** @param {MicrophoneStatus} status */
  function stop(status) {
    attempt++;
    clearInterval(timer);
    source.removeEventListener?.('pagehide', disconnect);
    source.document?.removeEventListener('visibilitychange', checkPage);
    if (stream) stopTracks(stream);
    if (context) context.close().catch(() => {});
    stream = null;
    context = null;
    useMicrophone(false, source.navigator);
    setup = null;
    muted = false;
    readyAt = 0;
    reset();
    report(status);
  }

  function disconnect() {
    if (supported && state.status !== 'off') stop('off');
  }

  // Use the same calibrated analyser. While a theory prompt is open,
  // deliver a whole attack to it instead of presses to the paused lesson.
  // Retain the detector's release history across prompt changes.
  /** @param {{keys:number[], strike:(result:ChordStrike)=>void}|null} next */
  function checkChord(next) {
    check = next;
    since = context?.currentTime ?? 0;
  }

  function checkPage() {
    if (source.document.hidden) disconnect();
  }

  /** Suppress app demonstrations and the residual sound in the analyzer. */
  function mute(value) {
    if (muted === value) return;
    muted = value;
    if (context) {
      reset();
      readyAt = context.currentTime + 0.12;
    }
  }

  // Setup uses the same opt-in stream. It never emits practice events,
  // even when a player opened the mic settings from a lesson in progress.
  /** @param {PianoProfile} [next] */
  function setProfile(next) {
    // A shared read can return fresh copies mid-attack. Keep listening unless
    // the measurements changed or we're leaving calibration or comparison.
    if (!setup && profile?.cents === next?.cents && profile?.noise === next?.noise &&
        JSON.stringify(profile?.keys) === JSON.stringify(next?.keys)) return;
    profile = next;
    setup = null;
    if (context) {
      reset();
      readyAt = context.currentTime + 0.12;
    }
  }

  function calibrate(reportStep) {
    if (!context) return;
    reset();
    // Always take fresh measurements against A440, including on recalibration.
    const rate = context.sampleRate;
    const mono = createRecognizer(rate);
    const measure = createCalibration(rate, calibrationKeys);
    let last = null;
    setup = (samples, now) => {
      // Calibration needs several stable readings during the attack. Feed
      // the detector every available frame and paint only the latest state.
      missedMicFrames(samples, rate, last, now, (frame, time) => measure(frame, time, mono(frame, time)));
      last = now;
      const signal = mono(samples, now);
      reportStep(measure(samples, now, signal), signal.level);
    };
  }

  /** Grade the same isolated attack with both sets of parameters.
   * @param {PianoProfile} candidate
   * @param {number[]} keys */
  function compare(candidate, keys, reportPair, ready) {
    if (!context) return;
    reset();
    const rate = context.sampleRate;
    let standard, personal;
    const width = Math.round(context.sampleRate * 0.025);
    let armed = false, quietSince = null, started = null;
    let stock = [], learned = [];
    setup = (samples, now) => {
      // Require a gap so the last calibration key doesn't become a test.
      let power = 0;
      for (let i = samples.length - width; i < samples.length; i++) power += samples[i] ** 2;
      const quiet = Math.sqrt(power / width) < Math.max(0.0015, candidate.noise * 2.5);
      if (!armed) {
        if (!quiet) quietSince = null;
        else quietSince ??= now;
        if (quietSince !== null && now - quietSince >= 0.14) {
          armed = true;
          standard = createChordRecognizer(rate);
          personal = createChordRecognizer(rate, candidate);
          ready(true);
        }
        return;
      }
      if (!quiet) started ??= now;
      stock.push(...standard(samples, now, keys).presses);
      learned.push(...personal(samples, now, keys).presses);
      if (started !== null && now - started >= 0.21) {
        reportPair(stock, learned);
        ready(false);
        armed = false;
        started = quietSince = null;
        stock = [];
        learned = [];
      }
    };
  }

  /** Request permission and unlock the input clock only from a user gesture. */
  async function connect() {
    if (!supported || context || source.document.hidden) return;
    const current = ++attempt;
    report('connecting');
    source.addEventListener('pagehide', disconnect);
    source.document.addEventListener('visibilitychange', checkPage);
    try {
      useMicrophone(true, source.navigator);
      const audio = new source.AudioContext({ latencyHint: 'interactive' });
      context = audio;
      since = 0;
      const resumed = audio.resume().catch(() => {
        if (current === attempt) stop('error');
      });
      const input = await devices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        video: false,
      });
      if (current !== attempt) { stopTracks(input); return; }
      stream = input;
      const track = input.getAudioTracks()[0];
      if (!track || track.readyState === 'ended') { stop('error'); return; }
      track.onended = () => { if (current === attempt) stop('error'); };
      await resumed;
      if (current !== attempt) return;

      const meter = audio.createAnalyser();
      meter.fftSize = frameSeconds
        ? Math.min(32768, 2 ** Math.ceil(Math.log2(audio.sampleRate * frameSeconds)))
        : microphoneFrameSize(audio.sampleRate);
      const samples = new Float32Array(meter.fftSize);
      audio.createMediaStreamSource(input).connect(meter);
      let last = -1, display = -1, lastChord = -Infinity;
      timer = setInterval(() => {
        const now = audio.currentTime;
        if (muted || current !== attempt || now < readyAt || now === last) return;
        last = now;
        meter.getFloatTimeDomainData(samples);
        if (setup) { setup(samples, now); return; }
        if (onFrame?.(samples, now, audio.sampleRate)) {
          for (const midi of held) release(midi);
          read = null;
          return;
        }
        read ??= createRecognizer(audio.sampleRate, profile);
        const mono = read(samples, now);
        const { level, midi, cents } = mono;
        if (onFrame) {
          const changed = mono.press || (held.size && midi === null);
          if (changed) for (const note of held) release(note);
          if (changed || now - display >= 0.03) {
            display = now;
            onReading({ level, midi, cents });
          }
          if (mono.press && !muted && current === attempt) {
            held.add(midi);
            onPress('mic:' + midi, midi, level, mono.delay);
          }
          return;
        }
        chords ??= createChordRecognizer(audio.sampleRate, profile, () => !!check || !targets(0));
        if (check) {
          const result = chords(samples, now, check.keys, true);
          if (now - display >= 0.03) {
            display = now;
            onReading({ level, midi: null, cents: 0, pending: true });
          }
          if (result.strike && now - result.delay >= since) check.strike(result.strike);
          return;
        }
        // Only grade a strike against the step open at its estimated
        // onset. The single-key path retains wrong-note coaching.
        let target = null;
        const poly = chords(samples, now, delay => {
          target = targets(delay);
          return target?.keys;
        });
        const chord = target?.keys.length > 1;
        const presses = chord ? poly.presses.filter(n => target.remaining.includes(n)) : [];
        if (chord) {
          lastChord = now - poly.delay;
          if (target.timed && poly.uncertain.length) onUncertain?.(poly.uncertain, poly.delay);
        } else if (mono.press && now - mono.delay > lastChord + 0.16) {
          const single = targets(mono.delay);
          if (single?.keys.length === 1) {
            const expected = single.keys[0];
            if (mono.confidence >= 1 || (!single.timed && midi === expected)) presses.push(midi);
            // Avoid a wrong-key penalty for a weak estimate. Only excuse
            // a missing key when we saw evidence at or near its pitch.
            else if (single.timed && Math.abs((expected - midi) * 100 - cents) <= 62) {
              onUncertain?.([expected], mono.delay);
            }
          }
        }
        const pitches = poly.pitches.length > 1 || chord || (poly.pitches.length && !midi)
          ? poly.pitches : midi === null ? [] : [midi];
        let changed = presses.length > 0;
        for (const n of held) if (!pitches.includes(n)) { release(n); changed = true; }
        if (changed || now - display >= 0.03) {
          display = now;
          onReading({ level, midi, cents, pitches, pending: poly.pending });
        }
        for (const n of presses) {
          if (muted || current !== attempt) break;
          held.add(n);
          onPress('mic:' + n, n, level, chord ? poly.delay : mono.delay);
        }
      }, micPollMs);
      report('connected');
    } catch (error) {
      if (current !== attempt) return;
      const name = error instanceof Error ? error.name : '';
      stop(['NotAllowedError', 'SecurityError'].includes(name) ? 'denied' : 'error');
    }
  }

  return { supported, get state() { return state; }, connect, disconnect, mute, setProfile, calibrate, compare, checkChord };
}
