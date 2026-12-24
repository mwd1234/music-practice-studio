/** @typedef {'down'|'up'} Direction */
/** @typedef {{gap:number, brightness:number}} Signature */
/** @typedef {Signature & {direction:Direction, ratio:number, span:number}} StrokeEvidence */
/** @typedef {Record<Direction, Signature>} StrokeProfile */

/** @type {readonly Direction[]} */
export const calibrationSteps = ['down', 'up', 'down', 'up', 'down', 'up'];

function usable(sample) {
  return sample && Number.isFinite(sample.brightness) && Math.abs(sample.brightness) < 10 &&
    Number.isFinite(sample.gap) && sample.gap >= 5 && sample.gap <= 44;
}

/** Validate both newly fitted profiles and profiles from browser storage. */
export function validProfile(profile) {
  return !!(usable(profile?.down) && usable(profile?.up) &&
    Math.abs(profile.down.brightness - profile.up.brightness) >= 0.15);
}

// Known labels help with borderline attacks. Still require independent
// evidence for string order and against a simultaneous chord.
function distinct(sample) {
  return sample && sample.span >= 30 && sample.ratio > 1.022;
}

/** @param {StrokeEvidence|null} sample
 * @param {StrokeProfile|null} [profile] @returns {Direction|null} */
export function classifyStroke(sample, profile = null) {
  if (!sample) return null;
  if (sample.ratio > 1.05) return sample.direction;
  if (!profile || !distinct(sample)) return null;

  // Resolve a close call only when speed and tone support the same
  // direction as string order. Never reverse a stroke or consult the drill.
  const same = profile[sample.direction];
  const other = profile[sample.direction === 'down' ? 'up' : 'down'];
  const spacing = sample.gap / same.gap;
  if (spacing < 0.45 || spacing > 1.8) return null;
  const distance = Math.abs(sample.brightness - same.brightness);
  if (distance > Math.max(.5, Math.abs(same.brightness - other.brightness))) return null;
  return distance < Math.abs(sample.brightness - other.brightness) ? sample.direction : null;
}

/** @param {StrokeEvidence[]} examples @returns {Signature} */
function typical(examples) {
  const median = key => examples.map(e => e[key]).sort((a, b) => a - b)[1];
  return { gap: median('gap'), brightness: median('brightness') };
}

export function createCalibration() {
  /** @type {StrokeEvidence[]} */
  const samples = [];
  /** @type {StrokeProfile|null} */
  let profile = null;
  /** @param {{chord:string|null, evidence:StrokeEvidence|null}} hit */
  function accept({ chord, evidence }) {
    if (samples.length === calibrationSteps.length) return;
    if (chord !== 'Em') return 'chord';
    if (!distinct(evidence) || !usable(evidence)) return 'unclear';
    if (evidence.direction !== calibrationSteps[samples.length]) return 'reversed';
    samples.push(evidence);
    if (samples.length < calibrationSteps.length) return 'next';
    const pair = {
      down: typical(samples.filter(s => s.direction === 'down')),
      up: typical(samples.filter(s => s.direction === 'up')),
    };
    if (!validProfile(pair)) return 'similar';
    profile = pair;
    return 'done';
  }
  return { accept, get count() { return samples.length; }, get profile() { return profile; } };
}
