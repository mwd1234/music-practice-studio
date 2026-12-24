// Match the spectrum of a fresh attack against combinations of piano keys.
// These are estimates. A mic cannot perfectly separate coincident harmonics.
import { FIRST_KEY, LAST_KEY } from '../music/pitch.js';
import { createSpectrum, spectrumSeconds } from './spectrum.js';
import { profiles } from './piano-profiles.js';
import { personalShape } from './profile.js';

const bands = 130;
export const micPollMs = 12;
const poll = micPollMs / 1000;
const maxCatchUp = 0.15;

// AnalyserNode accepts powers of two up to 32768. Leave enough real
// samples ahead of the FFT window to cover a short main-thread stall.
export function microphoneFrameSize(rate) {
  return Math.min(32768, 2 ** Math.ceil(Math.log2(rate * (spectrumSeconds + maxCatchUp))));
}

/** Read only real samples still present in the analyser after a delayed poll.
 * @param {Float32Array} samples @param {number} rate @param {number|null} last
 * @param {number} now @param {(frame:Float32Array, time:number)=>void} observe */
export function missedMicFrames(samples, rate, last, now, observe) {
  if (last === null || now - last < 2 * poll) return;
  const history = samples.length / rate - spectrumSeconds;
  const span = Math.min(maxCatchUp, history, now - last - poll);
  for (let i = Math.floor(span / poll); i > 0; i--) {
    const lag = i * poll;
    observe(samples.subarray(0, samples.length - Math.round(lag * rate)), now - lag);
  }
}

const harmonics = profiles[0][0].slice(1).map((_, i) => Math.round(12 * Math.log2(i + 1)));

// Each recording supplies a sparse unit vector of harmonic amplitudes.
// Shift the nearest recorded key as the piano sampler does.
function unitVector(midi, shape) {
  const partials = harmonics.map((step, i) => [midi + step, shape[i]])
    .filter(([key, amp]) => key < bands && amp);
  const norm = Math.hypot(...partials.map(p => p[1]));
  return partials.map(([key, amp]) => [key, amp / norm]);
}

const stock = Array.from({ length: LAST_KEY + 1 }, (_, midi) => profiles.map(layer => {
  const nearest = layer.reduce((a, b) => Math.abs(midi - a[0]) <= Math.abs(midi - b[0]) ? a : b);
  return unitVector(midi, nearest.slice(1));
}));

function identify(levels, targets, templates, signal) {
  const top = Math.max(...levels);
  if (top < 0.0012) return [];
  const keys = [];
  const guided = targets.length > 0;
  for (let m = FIRST_KEY; m <= LAST_KEY; m++) {
    if (guided && !targets.includes(m)) continue;
    // Low bass fundamentals can be much quieter than the upper partials.
    const bass = m < 41 && levels[m + 12] > top * 0.12 && levels[m + 19] > top * 0.10;
    if (bass || levels[m] > top * (guided ? 0.058 : 0.18)) keys.push(m);
  }

  // Nonnegative least squares by coordinate descent. Each profile accounts
  // for some of the measured energy, leaving less for overlapping pitches.
  const residual = levels.slice();
  const columns = keys.flatMap(m => templates[m].map(partials => ({ m, partials, gain: 0 })));
  for (let pass = 0; pass < 10; pass++) {
    for (const column of columns) {
      let projection = 0;
      for (const [key, value] of column.partials) projection += residual[key] * value;
      const delta = Math.max(-column.gain, projection);
      if (!delta) continue;
      for (const [key, value] of column.partials) residual[key] -= delta * value;
      column.gain += delta;
    }
  }
  // An unrelated chord can still light up a few expected harmonics.
  // Reject the fit when most of what we heard is unexplained.
  const energy = array => array.reduce((sum, x) => sum + x * x, 0);
  const fit = guided ? 1 - energy(residual) / energy(levels) : 1;
  if (fit < 0.32) return [];
  const scores = new Float32Array(LAST_KEY + 1);
  for (const column of columns) scores[column.m] += column.gain;
  const threshold = Math.max(top * 0.15, Math.max(...scores) * (guided ? 0.20 : 0.32));
  const matches = [];
  for (const m of keys) {
    // In octaves, the lower key's second harmonic can partly cancel
    // the upper fundamental. Look for its third AND fifth partials.
    const octave = m >= 68 && scores[m - 12] >= threshold
      ? Math.min(levels[m] / 0.23, levels[m + 19] / 0.105, levels[m + 28] / 0.10) / top : 0;
    // This is an evidence margin, not a probability. One means every
    // check cleared its threshold. In guided practice retain borderline
    // evidence for a retry, never as a press. Require an actual key match
    // even if the signal is weak or most of the spectrum is unexplained.
    const strength = Math.max(scores[m] / threshold, octave);
    const confidence = guided ? Math.min(strength, fit / 0.50, signal) : strength;
    if (confidence >= (guided ? 0.62 : 1)) matches.push({ midi: m, confidence });
  }
  return matches;
}

// Allow for variation across all profiles when predicting how much of
// another key's fundamental can be explained by a lower note alone.
function harmonicRatio(shapes, lower, midi) {
  if (!harmonics.includes(midi - lower)) return 0;
  return Math.max(...shapes.map(shape => {
    const fundamental = shape.find(([m]) => m === lower)?.[1];
    const partial = shape.find(([m]) => m === midi)?.[1] ?? 0;
    return fundamental ? partial / fundamental : 0;
  }));
}

// A guided fit can explain a wrong key as part of the requested chord. For
// isolated chord checks, fit the same attack again with every key eligible.
// A clear fundamental from either fit is useful, but an upper harmonic of
// an already detected key needs independent evidence.
function inspectChord(levels, matches, templates, signal, fresh, guided) {
  const top = Math.max(...levels);
  const free = guided ? identify(levels, [], templates, signal).filter(fresh) : matches;
  const candidates = new Map(free.map(hit => [hit.midi, Math.min(hit.confidence, signal)]));
  if (guided) for (const { midi, confidence } of matches) candidates.set(midi, confidence);
  /** @type {number[]} */
  const heard = [];
  /** @type {number[]} */
  const uncertain = [];
  for (const midi of [...candidates.keys()].sort((a, b) => a - b)) {
    // Close peaks can mask the lower fundamental, making its octave
    // look artificially strong. Don't claim a doubling in that case.
    const octave = midi - 12;
    if (heard.includes(octave) && heard.some(m => m !== octave && Math.abs(m - octave) <= 2)) continue;
    // Require a fundamental even for the apparent common bass of a fifth.
    const predicted = heard.reduce((sum, low) => sum + levels[low] * harmonicRatio(templates[low], low, midi), 0);
    if (levels[midi] < predicted * 1.12 + top * 0.10) continue;
    if (candidates.get(midi) >= 1) heard.push(midi);
    else uncertain.push(midi);
  }
  return { heard, uncertain };
}

/** @param {number} sampleRate
 * @param {import('./profile.js').PianoProfile} [profile]
 * @param {() => boolean} [listenLonger] Allow the initial transient to settle for untimed input. */
export function createChordRecognizer(sampleRate, profile, listenLonger = () => false) {
  const spectrum = createSpectrum(sampleRate, profile?.cents);
  const noiseFloor = profile ? Math.max(0.0009, Math.min(0.008, profile.noise * 2.5)) : 0.0015;
  // Fit the player's own partials first. Keep alternatives for changes
  // of dynamics, unmeasured keys and resonances the mic didn't pick up.
  const templates = !profile ? stock : stock.map((defaults, midi) => {
    const shape = personalShape(midi, profile.keys);
    return shape ? [unitVector(midi, shape), ...defaults] : defaults;
  });
  const width = Math.round(sampleRate * 0.015);
  const peaks = new Float32Array(bands);
  const baseline = new Float32Array(bands);
  const mean = new Float32Array(bands);
  const heard = new Float64Array(bands);
  let last = null, loud = -Infinity, attack = -Infinity, frames = 0, peak = 0;
  let inspecting = false, fromQuiet = false, settle = 0;
  /** @type {number[]} */
  let pitches = [];

  function observe(samples, now, delivered, targets, inspect) {
    // Opting in during a held note cannot turn it into a new attempt.
    inspecting &&= inspect === true;
    const dt = last === null ? poll : Math.min(0.05, now - last);
    last = now;
    let power = 0;
    for (let i = samples.length - width; i < samples.length; i++) power += samples[i] ** 2;
    const rms = Math.sqrt(power / width);
    if (rms < noiseFloor) {
      if (now - loud > 0.045) { pitches = []; peaks.fill(0); attack = -Infinity; }
      return null;
    }

    const frame = spectrum(samples);
    // A late poll alone isn't evidence that the player released a key.
    const quiet = attack === -Infinity;
    loud = now;
    // A room needn't go completely silent to release the keys. Use the
    // strongest low partial of each key and tolerate short dropouts.
    if (pitches.length) pitches = pitches.filter(m => {
      const key = m < 41 ? m + 12 : m;
      if (frame[key] >= Math.max(0.0008, mean[key] * 0.08)) heard[m] = now;
      return now - heard[m] <= 0.09;
    });
    // New spectral peaks can start another attack while the previous
    // notes are still ringing. The window center trails the sound by 56 ms.
    const floor = Math.max(0.0016, Math.max(...peaks) * 0.18);
    const rising = now - attack > 0.18 + settle && frame.some((v, m) => v > floor && v > peaks[m] * 2);
    if (quiet || rising) {
      attack = now - (quiet ? dt / 2 : 0.047);
      // A capture stream can lose a few samples as sound starts. The split
      // spectral peaks can suggest a neighboring key or a phantom octave.
      // For the mic display and isolated checks, measure the sustained part
      // of the same strike. Keep the onset clock and timed grading unchanged.
      settle = quiet && listenLonger() ? 0.04 : 0;
      inspecting = inspect === true;
      fromQuiet = quiet;
      baseline.set(peaks);
      mean.fill(0);
      frames = 0;
      peak = 0;
    }
    peak = Math.max(peak, rms);
    const decay = Math.exp(-dt / 0.32);
    for (let i = FIRST_KEY; i < bands; i++) peaks[i] = Math.max(frame[i], peaks[i] * decay);

    // Average several observations of a strike, then grade it exactly
    // once. A sustained key must not advance another step by itself.
    const age = now - attack - settle;
    if (age >= 0.076 && age <= 0.17 && frames >= 0) {
      frames++;
      for (let i = FIRST_KEY; i < bands; i++) mean[i] += (frame[i] - mean[i]) / frames;
      if (age >= 0.125) {
        frames = -1;
        const delay = delivered - attack;
        const keys = typeof targets === 'function' ? targets(delay) : targets;
        const signal = peak / (noiseFloor * 1.8);
        const fresh = ({ midi: m }) => {
          const fundamental = m < 41 ? m + 12 : m;
          return baseline[fundamental] === 0 || mean[fundamental] > baseline[fundamental] * 1.32;
        };
        const matches = identify(mean, keys ?? [], templates, signal).filter(fresh);
        const checked = inspecting ? inspectChord(mean, matches, templates, signal, fresh, !!keys?.length) : null;
        const presses = matches.filter(hit => hit.confidence >= 1).map(hit => hit.midi);
        const uncertain = matches.filter(hit => hit.confidence < 1).map(hit => hit.midi);
        // A brief glitch or a swelling overtone can trigger a second
        // analysis. An empty match mustn't erase keys that are still
        // sounding or send them to the scorer as a second strike.
        if (presses.length) {
          pitches = presses;
          for (const midi of presses) heard[midi] = now;
        }
        const strike = checked && (fromQuiet || checked.heard.length || checked.uncertain.length) ? checked : null;
        return { presses, uncertain, delay, strike };
      }
    }
    return null;
  }

  /**
   * @param {Float32Array} samples Latest 112 ms or more, newest last.
   * @param {number} now Seconds on the capture clock.
   * @param {number[]|((delay:number)=>number[]|null)} targets Expected keys at the onset.
   * @param {boolean} [inspect] Include independent observations for a single fresh attack.
   */
  return function read(samples, now, targets = [], inspect = false) {
    // The audio clock keeps running when a browser delays its timer. Read
    // missed windows in order from the analyser, never from synthetic data.
    // Catch up less than one re-arm interval so a strike is reported once.
    let event = null;
    missedMicFrames(samples, sampleRate, last, now, (frame, time) => {
      event = observe(frame, time, now, targets, inspect) ?? event;
    });
    event = observe(samples, now, now, targets, inspect) ?? event;
    const pending = frames >= 0 && now === loud && now - attack - settle <= 0.17;
    return { pitches, presses: event?.presses ?? [], uncertain: event?.uncertain ?? [], delay: event?.delay ?? 0, pending,
      ...(event?.strike ? { strike: event.strike } : {}) };
  };
}
