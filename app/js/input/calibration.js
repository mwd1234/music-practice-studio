// Calibrate from isolated strikes in the same part of the attack used by
// the chord matcher. Keep only level measurements, never microphone frames.
import { createSpectrum } from './spectrum.js';

/** @typedef {'quiet'|'ready'|'hold'|'release'|'wrong'|'noisy'|'clipping'|'done'} Phase */

const harmonics = Array.from({ length: 10 }, (_, i) => Math.round(12 * Math.log2(i + 1)));

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
}

function measure(midi, levels) {
  const peaks = harmonics.map(step => levels[midi + step] || 0);
  const top = Math.max(...peaks);
  if (!top || peaks[0] < 0.1 * top) return null;
  // A chord or nearby voice can fool the single-pitch detector. Don't
  // teach the matcher strong unrelated peaks as part of this piano key.
  const energy = array => array.reduce((sum, v) => sum + v * v, 0);
  if (energy(peaks) < 0.84 * energy(levels)) return null;
  return [midi, ...peaks.map(value => Math.round(1000 * value / top))];
}

/**
 * @param {number} sampleRate
 * @param {number[]} keys MIDI pitches in prompt order
 */
export function createCalibration(sampleRate, keys, spectrumFor = createSpectrum) {
  const width = Math.round(sampleRate * 0.025);
  const ambient = [], rows = [], offsets = [], tuning = [];
  const levels = new Float32Array(130);
  /** @type {Phase} */
  let phase = 'quiet';
  let noise = null, started = null, released = null, heard = null;
  let peak = 0, tail = 0, spectrum = null, observations = 0;
  let profile = null;

  function state() {
    return { phase, index: rows.length, heard, profile };
  }

  /**
   * @param {Float32Array} samples Latest 120 ms or more, most recent sample last.
   * @param {number} now Input clock in seconds
   * @param {{midi:number|null, cents:number}} mono Uncalibrated pitch reading
   */
  return function read(samples, now, mono) {
    if (profile) return state();
    let power = 0, clipped = false;
    for (let i = samples.length - width; i < samples.length; i++) {
      power += samples[i] ** 2;
      if (Math.abs(samples[i]) >= 0.998) clipped = true;
    }
    const rms = Math.sqrt(power / width);
    if (noise === null) {
      // Restart automatically after an interruption. The median limits
      // the influence of a quiet click or a single unusual observation.
      if (clipped || rms > 0.008 || (mono.midi !== null && rms > 0.003)) {
        phase = clipped ? 'clipping' : 'noisy';
        started = null;
        ambient.length = 0;
      } else {
        phase = 'quiet';
        started ??= now;
        ambient.push(rms);
        if (now - started >= 0.95 && ambient.length >= 10) {
          noise = median(ambient);
          phase = 'ready';
        }
      }
      return state();
    }

    const gate = Math.max(0.002, noise * 3);
    if (phase !== 'ready' && phase !== 'hold') {
      // Let sustained strings decay. Require a gap before listening for
      // the next pitch so a single strike can never count twice.
      if (rms > Math.max(gate * 0.85, peak * 0.06)) released = null;
      else released ??= now;
      if (released !== null && now - released >= 0.09) {
        tail = rms;
        heard = null;
        phase = 'ready';
      }
      return state();
    }
    if (phase === 'ready') {
      // A fading string may still be louder than the room. Wait for
      // a fresh rise instead of immediately starting another measurement.
      if (rms < Math.max(gate, tail * 2)) {
        tail = Math.min(tail, rms);
        return state();
      }
      started = now;
      released = null;
      spectrum = null;
      peak = 0;
      observations = 0;
      tuning.length = 0;
      levels.fill(0);
      phase = 'hold';
    }
    peak = Math.max(peak, rms);
    if (clipped) {
      phase = 'clipping';
      return state();
    }
    const age = now - started;
    if (age < 0.065) return state();
    const midi = keys[rows.length];
    heard = mono.midi;
    observations++;
    if (heard === midi && rms >= gate * 0.75 && Number.isFinite(mono.cents)) {
      tuning.push(mono.cents);
      spectrum ??= spectrumFor(sampleRate, mono.cents);
      const frame = spectrum(samples);
      for (let i = 0; i < levels.length; i++) levels[i] += frame[i];
    }
    if (age < 0.16) return state();

    const cents = tuning.length ? median(tuning) : 0;
    const stable = tuning.length >= 3 && tuning.length >= observations * 0.75
      && tuning.filter(c => Math.abs(c - cents) <= 10).length >= tuning.length * 0.8;
    const row = stable && measure(midi, levels);
    if (!row) {
      if (heard === midi) heard = null;
      phase = 'wrong';
      return state();
    }
    rows.push(row);
    offsets.push(cents);
    if (rows.length === keys.length) {
      const cents = Math.max(-45, Math.min(45, Math.round(median(offsets))));
      profile = { noise, cents, keys: rows };
      phase = 'done';
    } else phase = 'release';
    return state();
  };
}
