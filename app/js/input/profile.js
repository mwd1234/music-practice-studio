// A calibration holds measurements, never samples or a device identifier.
/** @typedef {{cents:number, noise:number, keys:number[][]}} PianoProfile */
export const calibrationKeys = [48, 55, 60, 64, 67, 72, 76, 79];

/** Validate the entire local record before using it in either detector. */
export function readCalibration(text) {
  try {
    const { version, enabled, profile } = JSON.parse(text);
    if (version !== 1 || typeof enabled !== 'boolean') return null;
    const { cents, noise, keys } = profile;
    if (!Number.isFinite(cents) || Math.abs(cents) > 45 ||
        !Number.isFinite(noise) || noise < 0 || noise > 0.1 ||
        !Array.isArray(keys) || keys.length !== calibrationKeys.length) return null;
    for (const [i, row] of keys.entries()) {
      if (!Array.isArray(row) || row.length !== 11 || row[0] !== calibrationKeys[i] ||
          row.some(x => !Number.isFinite(x) || x < 0 || x > 1000) || Math.max(...row) !== 1000) return null;
    }
    return { enabled, profile: { cents, noise, keys } };
  } catch { return null; }
}

/**
 * Interpolate shapes between the two surrounding measurements. Trust
 * measured keys most. Retain the stock instruments outside the sampled range.
 * @param {number} midi
 * @param {number[][]} rows
 */
export function personalShape(midi, rows) {
  const upper = rows.findIndex(row => row[0] >= midi);
  if (upper < 0 || midi < rows[0][0]) return null;
  const right = rows[upper];
  if (right[0] === midi) return right.slice(1);
  const left = rows[upper - 1];
  const fraction = (midi - left[0]) / (right[0] - left[0]);
  return left.slice(1).map((partial, i) => partial + (right[i + 1] - partial) * fraction);
}
