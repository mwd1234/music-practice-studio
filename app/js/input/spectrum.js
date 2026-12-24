// A short, zero-padded spectrum for piano pitch measurements. Use the same
// window and peak interpolation in every browser (no analyser smoothing).
const SIZE = 4096;
const TAU = 2 * Math.PI;
export const spectrumSeconds = 0.112;

/** Reuse the FFT tables and working memory for the life of one microphone. */
export function createSpectrum(sampleRate, tuningCents = 0) {
  const stride = Math.max(1, Math.floor(sampleRate / 12000));
  const rate = sampleRate / stride;
  const length = Math.round(rate * spectrumSeconds);
  const reverse = new Uint16Array(SIZE);
  const real = new Float32Array(SIZE), imaginary = new Float32Array(SIZE);
  const cos = new Float32Array(SIZE / 2), sin = new Float32Array(SIZE / 2);
  const power = new Float32Array(SIZE / 2);
  const window = new Float32Array(length);
  for (let i = 0; i < SIZE; i++) reverse[i] = (reverse[i >> 1] >> 1) | (i & 1 ? SIZE >> 1 : 0);
  for (let i = 0; i < SIZE / 2; i++) {
    cos[i] = Math.cos(TAU * i / SIZE);
    sin[i] = -Math.sin(TAU * i / SIZE);
  }
  for (let i = 0; i < length; i++) window[i] = (1 - Math.cos(TAU * i / length)) / stride;

  /** @param {Float32Array} input */
  function analyze(input) {
    real.fill(0);
    imaginary.fill(0);
    for (let i = 0, k = input.length; i < length; i++) {
      let sum = 0;
      for (let j = 0; j < stride; j++) sum += input[--k];
      real[reverse[i]] = sum * window[i];
    }
    for (let half = 1; half < SIZE; half *= 2) {
      const step = SIZE / (half * 2);
      for (let base = 0; base < SIZE; base += half * 2) {
        for (let i = base, j = 0; i < base + half; i++, j += step) {
          const k = i + half;
          const x = real[k] * cos[j] - imaginary[k] * sin[j];
          const y = real[k] * sin[j] + imaginary[k] * cos[j];
          real[k] = real[i] - x;
          imaginary[k] = imaginary[i] - y;
          real[i] += x;
          imaginary[i] += y;
        }
      }
    }
    for (let i = 0; i < power.length; i++) power[i] = real[i] ** 2 + imaginary[i] ** 2;
  }

  // Store a peak at the nearest piano pitch. Interpolation between bins
  // matters in the bass where a semitone can be just a few Hz.
  const levels = new Float32Array(130);
  return function peaks(input) {
    analyze(input);
    levels.fill(0);
    let max = 0, energy = 0;
    for (let i = 1; i < power.length - 1; i++) {
      energy += power[i];
      if (i * rate / SIZE >= 26) max = Math.max(max, power[i]);
    }
    // Broad percussion/noise should not turn into a handful of random keys.
    if (!max || max < energy * 0.018) return levels;
    for (let i = Math.floor(26 * SIZE / rate); i < power.length - 1; i++) {
      const b = power[i];
      if (b < max * 0.0003 || b <= power[i - 1] || b < power[i + 1]) continue;
      const a = power[i - 1], c = power[i + 1];
      const offset = (a - c) / (2 * (a + c - 2 * b));
      const frequency = (i + offset) * rate / SIZE;
      const pitch = 69 + 12 * Math.log2(frequency / 440) - tuningCents / 100;
      const midi = Math.round(pitch);
      if (midi < 21 || Math.abs(pitch - midi) > 0.45) continue;
      const amplitude = Math.sqrt(b + (c - a) * offset / 4) * 2 / length;
      levels[midi] = Math.max(amplitude, levels[midi]);
    }
    return levels;
  };
}
