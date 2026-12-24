// A short retry keeps the score's written positions and note identities.
// Reuse the normal matcher so the keyboard, MIDI and mic all see the same keys.
import { createPractice } from './practice.js';

/** @typedef {import('../music/song.js').Score} Score
 * @typedef {import('../music/song.js').ScoreNote} Note
 * @typedef {import('./practice.js').PracticeHand} Hand
 * @typedef {import('./rhythm.js').MissedStep} MissedStep
 * @typedef {{from:number, to:number, hand:Hand, single:boolean, bpm:number, game:boolean}} Round
 */

/** Find the previous attack *for this hand*. A rest, the other hand or a
 * continuation of a tie mustn't become an extra key to strike.
 * @param {Score} score @param {Round} round @param {number} index @param {Hand} hand */
function pair(score, round, index, hand) {
  const steps = [];
  for (let i = index; i >= 0 && steps.length < 2; i--) {
    const step = score.steps[i];
    if (step.measure < round.from) break;
    let notes = step.notes.filter(n => hand === 'both' || n.hand === hand);
    if (!notes.length) continue;
    if (round.single) notes = [notes.reduce((a, b) => a.midi >= b.midi ? a : b)];
    steps.unshift({ ...step, notes });
  }
  const notes = steps.flatMap(s => s.notes);
  const range = { from: steps[0].measure, to: steps.at(-1).measure };
  // A two-hand selection can contain a passage played by only one hand.
  const side = notes.every(n => n.hand === notes[0].hand) ? notes[0].hand : 'both';
  return { steps, notes, range, hand: side };
}

/** @param {Score} score @param {MissedStep} step @param {Round} round */
export function transitionPractice(score, step, round) {
  const tick = step.missing[0].tick;
  const index = score.steps.findIndex(s => s.tick === tick);
  if (index < 0 || step.measure < round.from || step.measure > round.to) {
    throw new RangeError('The change must be in the practice passage.');
  }
  const together = pair(score, round, index, round.hand);
  const side = step.missing[0].hand;
  // Isolate only when this simplifies the movement. A top-note round
  // should never turn back into a full chord during its short retry.
  const isolated = !round.single && together.hand === 'both' && step.missing.every(n => n.hand === side)
    ? pair(score, round, index, side) : null;
  let stage = isolated ?? together;
  let streak = 0;
  let retry = false;
  const start = () => createPractice({ ...score, steps: stage.steps });
  let session = start();
  return {
    get session() { return session; },
    get range() { return stage.range; },
    get hand() { return stage.hand; },
    get streak() { return streak; },
    get retry() { return retry; },
    get goal() { return stage === together ? 2 : 1; },
    /** @param {Note} note */
    includes(note) { return stage.notes.includes(note); },
    get demo() {
      const { notes, steps } = stage;
      const rate = round.bpm * 0.75 / score.bpm;
      // Stop shortly after landing even if the last chord is tied for bars.
      const duration = Math.min(score.steps[index + 1]?.start ?? score.duration,
        steps.at(-1).start + rate * 1.2, Math.max(...notes.map(n => n.end)));
      return { notes, start: steps[0].start, duration, rate };
    },
    restart() {
      streak = 0;
      retry = false;
      session = start();
    },
    // The caller can return to the original round once both passes land.
    advance() {
      if (!session.done) return true;
      retry = session.firstTry !== session.total;
      if (retry) streak = 0;
      else if (stage !== together) stage = together;
      else if (++streak === 2) return false;
      session = start();
      return true;
    },
  };
}
