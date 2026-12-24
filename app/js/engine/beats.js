// Pulse positions come from the same tick/tempo map as notes. Look up only
// the current pulse and its successor, even for long imported pieces.
import { TPQ, measureAt, timeTicks } from '../music/song.js';

/** @typedef {import('../music/song.js').Score} Score */

const EPSILON = 1e-6;

/** @param {Score} score @param {number} seconds */
export function pulseAt(score, seconds) {
  if (!score || seconds >= score.duration - EPSILON) return null;
  const measure = score.measures[measureAt(score, seconds)];
  const [beats, unit] = measure.time;
  // Count compound meters in dotted beats, e.g. two pulses in 6/8.
  const group = unit >= 8 && beats >= 6 && beats % 3 === 0 ? 3 : 1;
  const total = beats / group;
  const span = TPQ * 4 / unit * group;
  // An initial pickup belongs to the end of the bar. Don't accent its first
  // note as a downbeat or stretch it out to a full measure.
  const pickup = measure.index === 0 ? Math.max(0, timeTicks(measure.time) - measure.ticks) : 0;
  const origin = measure.tick - pickup;
  const offset = Math.floor((score.tickAt(seconds + EPSILON) - origin) / span);
  const tick = origin + offset * span;
  const start = score.secondsAt(tick);
  const end = Math.min(measure.end, score.secondsAt(tick + span));
  if (!(end > seconds + EPSILON)) return null;
  return { number: offset + 1, total, measure: measure.index, start, end, pickup: pickup > 0, span };
}

/** @param {Score} score @param {number} seconds @param {boolean} includeStart */
export function nextPulse(score, seconds, includeStart = true) {
  const pulse = pulseAt(score, seconds);
  if (!pulse || (includeStart && pulse.start >= seconds - EPSILON)) return pulse;
  return pulseAt(score, pulse.end);
}

/** The lead-in is steady at the tempo where practice starts, even if the first
 * beat contains another tempo direction. A pickup completes the last count-in bar.
 * @param {Score} score @param {number} position @param {number} time
 * @param {number} rate @param {number} bars */
export function countInFor(score, position, time, rate, bars) {
  if (!bars) return null;
  const beat = pulseAt(score, position);
  if (!beat) return null;
  const tick = score.tickAt(position);
  const period = (score.secondsAt(tick + 1) - position) * beat.span / rate;
  const fraction = Math.max(0, (tick - score.tickAt(beat.start)) / beat.span);
  const { total, measure } = beat;
  // Entering on an offbeat keeps its subdivision. Starting on a later
  // beat counts a complete bar in phase with the music that follows.
  const offset = beat.pickup ? 0 : beat.number - 1;
  const length = (beat.pickup ? (bars - 1) * total + beat.number - 1 : bars * total) + fraction;
  if (!(period > 0 && length > EPSILON)) return null;
  return { start: time, period, length, total, measure, offset, bars, next: 0 };
}

/** @param {ReturnType<typeof countInFor>} count @param {number} index */
export const countNumber = (count, index) => 1 + (index + count.offset) % count.total;
