// Turns the short, fast-fading piano recording into notes that can be held. Pure
// arithmetic on sample arrays, so it runs in tests.
//
// The recording loses most of a treble note within a second and has nothing after about
// 3.6 seconds. Each note is flattened (its own fade divided out), extended by overlapping
// its steady part, and given the two-stage fade of a real string: quick at first, then
// slow. The hammer attack is left alone.

const ATTACK = 0.06;
const WINDOW = 0.05;
const USABLE = 3.5;
/** Most the recorded level may be raised, so hiss and codec noise stay buried. */
const MAX_BOOST_DB = 26;

/** Decibels below the attack after `t` seconds, for a held key. @param {number} midi @param {number} t */
export function decayDb(midi, t) {
  // Bass strings ring for tens of seconds, the top octave for about one.
  const height = Math.max(0, Math.min(1, (midi - 21) / 87));
  const early = 5 + 11 * height;
  const late = 2.2 + 13 * height ** 2.2;
  const prompt = 0.55;
  return early * (1 - Math.exp(-t / prompt)) + late * t;
}

/**
 * @param {Float32Array} input One mono note starting at its attack
 * @param {number} sampleRate
 * @param {number} midi
 * @param {number} [seconds]   Length to produce
 * @returns {Float32Array}
 */
export function shapeNote(input, sampleRate, midi, seconds = 7) {
  const usable = Math.min(input.length, Math.floor(USABLE * sampleRate));
  const levels = envelope(input, usable, sampleRate);
  const hop = Math.floor(WINDOW * sampleRate / 2);
  const levelAt = i => {
    const x = i / hop, a = Math.min(levels.length - 1, Math.floor(x)), b = Math.min(levels.length - 1, a + 1);
    return levels[a] + (levels[b] - levels[a]) * (x - Math.floor(x));
  };
  const reference = Math.max(...levels.slice(0, 6), 1e-6);
  const floor = reference * 10 ** (-(MAX_BOOST_DB + 24) / 20);

  const flat = new Float32Array(usable);
  for (let i = 0; i < usable; i++) flat[i] = input[i] / Math.max(levelAt(i), floor);
  const steady = extend(flat, Math.floor(seconds * sampleRate), sampleRate, midi);

  const output = new Float32Array(steady.length);
  const attack = Math.floor(ATTACK * sampleRate);
  const blend = Math.floor(0.12 * sampleRate);
  const joinLevel = levelAt(attack);
  for (let i = 0; i < steady.length; i++) {
    const t = Math.max(0, i - attack) / sampleRate;
    const wanted = joinLevel * 10 ** (-decayDb(midi, t) / 20);
    const recorded = i < usable ? input[i] : 0;
    const mix = i <= attack ? 0 : Math.min(1, (i - attack) / blend);
    // Never quieter than recorded while blending, never boosted beyond what is clean.
    const limit = i < usable ? levelAt(i) * 10 ** (MAX_BOOST_DB / 20) : Infinity;
    output[i] = recorded * (1 - mix) + steady[i] * Math.min(wanted, limit) * mix;
  }
  const fade = Math.floor(0.4 * sampleRate);
  for (let i = 0; i < fade; i++) output[output.length - 1 - i] *= i / fade;
  return output;
}

/** RMS level every half window. */
function envelope(input, length, sampleRate) {
  const size = Math.floor(WINDOW * sampleRate), hop = Math.floor(size / 2);
  const levels = [];
  for (let center = 0; center < length; center += hop) {
    let sum = 0, count = 0;
    for (let i = Math.max(0, center - hop); i < Math.min(length, center + hop); i++) { sum += input[i] ** 2; count++; }
    levels.push(Math.sqrt(sum / Math.max(1, count)) + 1e-9);
  }
  return levels;
}

/** Lengthen a level signal by cross-fading copies of its steady part, matched in phase. */
function extend(flat, length, sampleRate, midi) {
  if (length <= flat.length) return flat.slice(0, length);
  const output = new Float32Array(length);
  output.set(flat);
  const overlap = Math.floor(0.25 * sampleRate);
  const from = Math.floor(1.3 * sampleRate);
  const period = Math.ceil(sampleRate / (440 * 2 ** ((midi - 69) / 12)));
  let written = flat.length;
  while (written < length) {
    const join = written - overlap;
    // Slide the copy by up to two cycles to find where it lines up best.
    let best = from, bestScore = -Infinity;
    for (let shift = 0; shift < period * 2; shift++) {
      let score = 0;
      for (let i = 0; i < overlap; i += 3) score += output[join + i] * flat[from + shift + i];
      if (score > bestScore) { bestScore = score; best = from + shift; }
    }
    const count = Math.min(flat.length - best, length - join);
    for (let i = 0; i < count; i++) {
      const w = i < overlap ? i / overlap : 1;
      output[join + i] = i < overlap ? output[join + i] * (1 - w) + flat[best + i] * w : flat[best + i];
    }
    if (join + count <= written) break;
    written = join + count;
  }
  return output;
}

/**
 * The sound of a small room: soft noise that fades and darkens.
 * @param {number} sampleRate @param {number} channel @param {number} [seconds]
 */
export function roomResponse(sampleRate, channel, seconds = 1.5) {
  const length = Math.floor(seconds * sampleRate);
  const output = new Float32Array(length);
  let seed = 7919 * (channel + 1), smooth = 0;
  const preDelay = Math.floor((0.011 + channel * 0.004) * sampleRate);
  for (let i = preDelay; i < length; i++) {
    seed = (seed * 16807) % 2147483647;
    const t = (i - preDelay) / length;
    const damping = 0.35 + 0.5 * t;
    smooth = smooth * damping + (seed / 1073741823.5 - 1) * (1 - damping);
    output[i] = smooth * 10 ** (-60 * t / 20) * Math.min(1, (i - preDelay) / (0.004 * sampleRate));
  }
  return output;
}
