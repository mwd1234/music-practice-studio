// The metronome follows the transport's score. Only the player supplies the
// strums, so there are no pitched events for the transport to schedule.
import { compileSong, TPQ } from '../music/song.js';

/** @typedef {{beat:number, chord:string, stroke:'down'|'up'}} StrumStep */
/** @typedef {'onTime'|'early'|'late'|'missed'|'wrong'|'wrongWay'|'unclear'} StrumResult */

/**
 * @param {readonly StrumStep[]} steps Zero-based quarter beats on an eighth-note grid.
 * @param {number} bpm
 * @param {number} bars Number of complete 4/4 measures.
 * @param {'mic'|'tap'} mode
 */
export function createStrumRound(steps, bpm, bars, mode) {
  if (!Number.isFinite(bpm) || bpm <= 0) throw new RangeError('Tempo must be positive.');
  if (!Number.isInteger(bars) || bars <= 0) throw new RangeError('Choose a whole number of bars.');
  if (mode !== 'mic' && mode !== 'tap') throw new RangeError('Choose mic or tap input.');
  const score = compileSong({
    format: 'piano-practice/song', version: 1, id: 'strum-round', title: 'Strumming', tempo: { bpm },
    measures: Array.from({ length: bars }, () => ({
      voices: [{ staff: 'upper', events: [{ type: 'measure' }] }],
    })),
  }, { allowSilent: true });

  // Reserve the full space of a skipped stroke. Even when the next target
  // is far away, an attack on a rest cannot earn credit for a nearby beat.
  const window = Math.min(0.30, 15 / bpm); // Half the distance between eighth notes.
  const onTime = Math.min(0.10, 0.65 * window);
  const targets = steps.map(({ beat, chord, stroke }, i) => {
    if (!Number.isInteger(beat * 2) || beat < 0 || beat >= bars * 4 || (i && beat <= steps[i - 1].beat)) {
      throw new RangeError('Strum beats must be in order and within the drill.');
    }
    if (!chord || (stroke !== 'up' && stroke !== 'down')) throw new RangeError('Invalid strum target.');
    const time = score.secondsAt(beat * TPQ);
    return { time, opens: time - window, closes: time + window, stroke, chord, beat };
  });
  const counts = {
    total: targets.length, onTime: 0, early: 0, late: 0,
    missed: 0, wrong: 0, wrongWay: 0, unclear: 0, extra: 0,
  };
  /** @type {StrumResult[]} */
  const results = [];
  // Keep only labels and timing for the results dialog. No acoustic features.
  const replay = [];
  let last = -Infinity, points = 0, streak = 0, bestStreak = 0;

  /** @param {StrumResult} result */
  function close(result, inTime = false) {
    if (result === 'missed') {
      const { beat, chord, stroke } = targets[results.length];
      replay.push({ beat, chord, stroke, result, offset: null });
    }
    results.push(result);
    counts[result]++;
    if (result === 'onTime') {
      points += 100;
      bestStreak = Math.max(bestStreak, ++streak);
    } else if (result === 'unclear') {
      // Credit the shape and timing alone. An ambiguous on-beat attack
      // neither breaks nor advances the streak.
      points += inTime ? 60 : 20;
      if (!inTime) streak = 0;
    } else {
      streak = 0;
      if (result === 'early' || result === 'late') points += 40;
    }
    return result;
  }

  /**
   * @param {number} time Seconds since the first beat, after any input latency allowance.
   * @returns {'missed'|undefined}
   */
  function advance(time) {
    if (!Number.isFinite(time)) return;
    const before = results.length;
    while (results.length < targets.length && time >= targets[results.length].closes) close('missed');
    if (results.length > before) return 'missed';
  }

  /**
   * @param {{chord:string|null, stroke:'down'|'up'|null}|{stroke:'down'|'up'}} input
   * @param {number} time Estimated attack time in seconds relative to beat zero.
   * @returns {StrumResult|'extra'|undefined}
   */
  function strike(input, time) {
    if (!Number.isFinite(time) || time < -0.10 || !input) return;
    if ((mode === 'mic') !== ('chord' in input)) return;
    // Suppress key bounce and repeated reports of the same onset. The first
    // attempt owns its target even if the player immediately tries again.
    if (time - last < 0.075) return;
    const missed = advance(time);
    const target = targets[results.length];
    if (!target) return missed;
    if (time < 0 && target.time !== 0) return;
    last = time;
    if (time < target.opens) {
      replay.push({ beat: Math.round(time * bpm / 30) / 2, result: 'extra',
        heard: 'chord' in input ? input.chord : null, played: input.stroke,
        offset: Math.round((time - Math.round(time * bpm / 30) * 30 / bpm) * 1000) });
      counts.extra++;
      streak = 0;
      points = Math.max(0, points - 40);
      return 'extra';
    }
    const offset = time - target.time;
    const attempt = { beat: target.beat, chord: target.chord, stroke: target.stroke,
      heard: 'chord' in input ? input.chord : null,
      played: input.stroke, offset: Math.round(offset * 1000) };
    const inTime = Math.abs(offset) <= onTime + 1e-6;
    const result = 'chord' in input && input.chord !== target.chord ? 'wrong'
      : !input.stroke ? 'unclear' : input.stroke !== target.stroke ? 'wrongWay'
      : inTime ? 'onTime' : offset < 0 ? 'early' : 'late';
    replay.push({ ...attempt, result });
    return close(result, inTime);
  }

  return {
    score, advance, strike,
    get complete() { return results.length === targets.length; },
    get index() { return results.length; },
    get results() { return results.slice(); },
    get replay() { return replay.slice(); },
    get stats() { return { ...counts }; },
    get streak() { return streak; },
    get bestStreak() { return bestStreak; },
    get points() { return points; },
  };
}
