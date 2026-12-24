// Fade hints is opt-in. Only its full, timed rounds count toward the next
// level. The history for one piece is the sole source of progress.
/** @typedef {import('../history.js').Attempt} Attempt */
export const assistanceNames = ['Note Run', 'Guided score', 'Key lights', 'Independent'];

/** @param {Attempt} round */
function clean(round) {
  return round.correct === round.total && round.hardest === null && round.bars.every(bar => !bar.wrong);
}

/** Newest first. A manual level choice takes effect with the next completed
 * round. Keep earned levels across tempo changes, never a half-finished pair.
 * @param {Attempt[]} rounds
 * @param {Pick<Attempt, 'from'|'to'|'hand'|'total'|'bpm'>} passage */
export function assistanceFor(rounds, { from, to, hand, total, bpm }) {
  const [last, previous] = rounds.filter(r => r.assistance !== undefined && r.mode === 'rhythm'
    && !r.run?.single && r.from === from && r.to === to && r.hand === hand && r.total === total);
  const level = last?.assistance ?? 0;
  const first = last && clean(last);
  const pair = first && previous?.assistance === level && previous.bpm === last.bpm && clean(previous);
  if (pair && level < assistanceNames.length - 1) {
    return { level: level + 1, streak: 0, complete: false };
  }
  const streak = first && last.bpm === bpm ? (pair ? 2 : 1) : 0;
  return { level, streak, complete: streak === 2 };
}

/** Compare whole rounds within the history view's current hand filter.
 * @param {Attempt[]} rounds */
export function assistanceSummary(rounds) {
  const levels = assistanceNames.map(name => ({ name, rounds: 0, clean: 0, best: 0 }));
  for (const round of rounds) {
    if (round.assistance === undefined) continue;
    const level = levels[round.assistance];
    level.rounds++;
    if (clean(round)) {
      level.clean++;
      level.best = Math.max(level.best, round.bpm);
    }
  }
  return levels;
}
