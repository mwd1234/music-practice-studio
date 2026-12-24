// Single-note piano input. All times are seconds on the input audio clock.
import { FIRST_KEY, LAST_KEY } from '../music/pitch.js';

/**
 * Locate the first strong peak of the normalized autocorrelation. A piano can
 * have louder overtones than its fundamental, so compare against all peaks,
 * not just the first one. Reuse scratch space across microphone frames.
 * @param {number} sampleRate
 */
function pitchDetector(sampleRate, tuningCents) {
  const stride = Math.max(1, Math.floor(sampleRate / 20000));
  const rate = sampleRate / stride;
  const width = Math.floor(rate * 0.039);
  const maxLag = Math.ceil(rate / 26.5) + 1; // Include low A (27.5 Hz).
  const wave = new Float32Array(width + maxLag);
  const correlation = new Float32Array(maxLag + 1);
  correlation[0] = 1;

  /** @param {Float32Array} buffer At least 80 ms, most recent sample last. */
  return function detect(buffer) {
    let mean = 0;
    for (let i = 0, k = buffer.length; i < wave.length; i++) {
      let sum = 0;
      for (let j = 0; j < stride; j++) sum += buffer[--k];
      wave[i] = sum / stride;
      mean += wave[i];
    }
    mean /= wave.length;
    for (let i = 0; i < wave.length; i++) wave[i] -= mean;

    let energy = 0;
    for (let i = 0; i < width; i++) energy += wave[i] ** 2;
    let shifted = energy, best = 0;
    // Once a peak is strong enough that no later one can outrank it we
    // already have enough history. Treble notes rarely need the whole sweep.
    let end = maxLag;
    for (let lag = 1; lag <= maxLag; lag++) {
      shifted += wave[lag + width - 1] ** 2 - wave[lag - 1] ** 2;
      let product = 0;
      for (let j = 0; j < width; j++) product += wave[j] * wave[j + lag];
      correlation[lag] = 2 * product / (energy + shifted);
      if (correlation[lag] > correlation[lag - 1]) best = Math.max(best, correlation[lag]);
      else if (best > 0.90) { end = lag; break; }
    }
    // A parabola through the peak and its neighbors gives a fractional
    // sample period. At the top of the keyboard a whole sample is too coarse.
    const threshold = Math.max(0.80, best * 0.88);
    for (let i = 2; i < end; i++) {
      const a = correlation[i - 1], b = correlation[i], c = correlation[i + 1];
      if (b <= a || b < c) continue;
      const offset = 0.5 * (a - c) / (a + c - 2 * b);
      const clarity = b + 0.25 * offset * (c - a);
      if (clarity < threshold) continue;
      const note = 69 + 12 * Math.log2(rate / (i + offset) / 440) - tuningCents / 100;
      const midi = Math.round(note);
      return midi >= FIRST_KEY && midi <= LAST_KEY ? { midi, cents: Math.round(100 * (note - midi)), clarity } : null;
    }
    return null;
  };
}

/**
 * Track attacks separately from pitch. Multiple observations of a ringing
 * string should light one key, even if it goes in and out of tune as it fades.
 * @param {number} sampleRate
 * @param {import('./profile.js').PianoProfile} [profile]
 */
export function createRecognizer(sampleRate, profile) {
  const detect = pitchDetector(sampleRate, profile?.cents ?? 0);
  const floor = profile ? Math.max(0.001, Math.min(0.008, profile.noise * 2.5)) : 0.002;
  const window = Math.floor(sampleRate * 0.015);
  let peak = 0, previous = 0, attack = -Infinity, heard = -Infinity, loud = -Infinity;
  let active = null, lastNote = null, candidate = null, since = 0, cents = 0;

  /**
   * @param {Float32Array} buffer Latest 80+ ms of mono samples
   * @param {number} now
   */
  return function read(buffer, now) {
    let power = 0;
    for (let i = buffer.length - window; i < buffer.length; i++) power += buffer[i] ** 2;
    const rms = Math.sqrt(power / window);
    const level = Math.max(0, Math.min(1, Math.log10(rms * 2000) / 2.5));
    const dt = Math.min(0.05, now - previous);
    // A late poll alone is not a release. Only lower the previous peak
    // after observing at least one quiet frame between two notes.
    const observedQuiet = previous > loud;
    previous = now;
    peak *= Math.exp(-dt / 0.32);

    if (rms >= floor) {
      if (observedQuiet && now - loud > 0.045) peak = Math.min(peak, Math.max(floor * 2, peak * 0.15));
      loud = now;
    }
    if (rms >= floor && rms > peak * 1.65 && now - attack > 0.10) {
      attack = now - dt / 2;
      candidate = lastNote = null;
    }
    peak = Math.max(peak, rms);
    const signal = rms >= floor && now - attack >= 0.023 ? detect(buffer) : null;
    const midi = signal?.midi ?? null;
    if (midi !== candidate) { candidate = midi; since = now; }
    let press = false;
    if (midi !== null && midi === lastNote) {
      heard = now;
    } else if (midi !== null && now - since >= 0.010 && rms > peak * (midi >= 100 ? 0.12 : 0.28)) {
      // Brief transients (particularly the metronome) fade before this point.
      // Give the upper register's strong initial overtones more time to settle.
      const overtone = lastNote !== null && Math.abs(lastNote - midi) % 12 === 0 && rms < floor * 3;
      if (!overtone && now - attack >= (midi >= 80 ? 0.055 : 0.032)) {
        heard = now;
        press = true;
        active = lastNote = midi;
      }
    }
    if (now - heard > (rms < floor ? 0.04 : 0.10)) active = null;
    if (active === null) cents = 0;
    else if (active === midi) cents = signal.cents;
    // A legato pitch change may lack a fresh energy peak. Estimate its onset
    // from the first stable frame and never backdate it into an earlier beat.
    const delay = now - attack <= 0.13 ? now - attack : Math.min(0.13, now - since + 0.032);
    // Compare with the room floor, the autocorrelation cut-off and the
    // halfway point between keys. A margin below one is a tentative pitch.
    const confidence = signal && midi === active
      ? Math.min(peak / (floor * 2), (signal.clarity - 0.70) / 0.13, (50 - Math.abs(cents)) / 12) : 0;
    return { level, midi: active, cents, press, delay, confidence };
  };
}
