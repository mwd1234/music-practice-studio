// Estimate the order in which the strings of a recognized open shape rang.
// Neither the requested chord nor the exercise's timing enters this detector.
export function createStrokeReader(sampleRate) {
  // The analyser may hold less than 200 ms. Keep just the attack, starting
  // before the onset so a string already ringing has a measurable baseline.
  const before = Math.round(0.064 * sampleRate);
  const attack = new Float32Array(before + Math.round(0.27 * sampleRate));
  let filled = 0;
  function start() { filled = 0; }
  function capture(samples, delay) {
    if (filled === attack.length || filled < 0) return;
    const end = before + Math.round(delay * sampleRate);
    const first = samples.length - end + filled;
    if (first < 0) { filled = -1; return; } // A missing frame can hide the first string.
    const until = Math.min(end, attack.length);
    if (until <= filled) return;
    attack.set(samples.subarray(first, first + until - filled), filled);
    filled = until;
  }

  const stride = Math.max(1, Math.floor(sampleRate / 8000));
  const rate = sampleRate / stride;
  const mono = new Float32Array(Math.floor(attack.length / stride));
  const hop = Math.round(rate * 0.005);
  const width = Math.round(rate * 0.070);
  const lag = 5; // Compare windows 25 ms apart.
  const frames = 1 + Math.floor((mono.length - width) / hop);
  const window = Float32Array.from({ length: width }, (_, i) => 1 - Math.cos(2 * Math.PI * i / width));
  const x = new Float32Array(mono.length), y = new Float32Array(mono.length);
  const real = new Float32Array(frames), imag = new Float32Array(frames);
  const flux = new Float32Array(frames);

  // Project onto each harmonic with a continuous phase across windows. A
  // complex difference finds re-plucks even when the new vibration partly
  // cancels the old one. Favor rising energy over a string being muted.
  function addHarmonic(curve, frequency) {
    const omega = 2 * Math.PI * frequency / rate;
    for (let i = 0; i < mono.length; i++) {
      x[i] = mono[i] * Math.cos(i * omega);
      y[i] = mono[i] * Math.sin(i * omega);
    }
    let peak = 0;
    for (let i = 0; i < frames; i++) {
      let a = 0, b = 0;
      for (let j = 0, offset = i * hop; j < width; j++) {
        a += x[offset + j] * window[j];
        b += y[offset + j] * window[j];
      }
      real[i] = a;
      imag[i] = b;
      if (i < lag) continue;
      const c = real[i - lag], d = imag[i - lag];
      flux[i] = Math.hypot(a - c, b - d) + 0.4 * (Math.hypot(a, b) - Math.hypot(c, d));
      peak = Math.max(peak, flux[i]);
    }
    if (!peak) return;
    for (let i = lag; i < frames; i++) curve[i] += flux[i] / peak;
  }

  function attackCurve(midi, _, notes) {
    const curve = new Float32Array(frames);
    const fundamental = 440 * 2 ** ((midi - 69) / 12);
    for (let h = 1; h <= 3; h++) {
      // Don't give a low string credit for another string's fundamental.
      if (h > 1 && notes.includes(midi + Math.round(12 * Math.log2(h)))) continue;
      addHarmonic(curve, fundamental * h);
    }
    return curve;
  }

  // Compare the bright pick attack with this same chord as it fills out.
  // Dividing first-difference energy by total energy cancels mic gain.
  function brightness(from, to) {
    let detail = 0, power = 0;
    const end = Math.round(rate * to);
    for (let i = Math.round(rate * from); i < end; i++) {
      detail += (mono[i] - mono[i - 1]) ** 2;
      power += mono[i] ** 2;
    }
    return Math.log((detail + 1e-12) / (power + 1e-12));
  }

  /** @param {number[]|undefined} notes Pitches from thickest to thinnest.
   * @returns {import('./guitar-calibration.js').StrokeEvidence|null} */
  function measure(notes) {
    if (!notes || filled !== attack.length) return null;
    for (let i = 0, k = 0; i < mono.length; i++) {
      let sum = 0;
      for (let j = 0; j < stride; j++) sum += attack[k++];
      mono[i] = sum / stride;
    }
    const curves = notes.map(attackCurve);
    const last = notes.length - 1;
    // Align the midpoint of each pair of windows with the pick attack.
    // Score each possible sweep duration in 5 ms steps up to 220 ms.
    const onset = Math.round((before / stride - width / 2) / hop + lag / 2);
    let down = 0, up = 0, block = 0, downSpan = 0, upSpan = 0;
    for (let span = 0; span <= 44; span++) {
      for (let start = onset - 3; start <= onset + 2 && start + span < frames; start++) {
        let forward = 0, backward = 0;
        for (let i = 0; i <= last; i++) {
          const offset = Math.round(span * i / last);
          forward += curves[i][start + offset];
          backward += curves[i][start + span - offset];
        }
        if (span <= 2) block = Math.max(block, forward, backward);
        if (span >= 5) {
          if (forward > down) { down = forward; downSpan = span; }
          if (backward > up) { up = backward; upSpan = span; }
        }
      }
    }
    // The runner-up includes the near-simultaneous fit (0–10 ms).
    const runnerUp = Math.max(block, Math.min(down, up));
    if (!runnerUp) return null;
    const span = (down > up ? downSpan : upSpan) * 5;
    return {
      direction: down > up ? 'down' : 'up',
      ratio: Math.max(down, up) / runnerUp,
      span, gap: span / last,
      // The buffer starts 64 ms before the pick. Skip the initial click.
      brightness: brightness(.075, .115) - brightness(.120, .200),
    };
  }
  return { start, capture, measure };
}
