// A quarter-note drill for the shared rhythm matcher. The transport plays
// only clicks. The player supplies every pitch.
import { guitarPitch } from '../music/guitar.js';
import { compileSong } from '../music/song.js';
import { formatPitch, spellMidi } from '../music/pitch.js';
import { createRhythm } from './rhythm.js';
import { passingSlideNote } from './guitar.js';

/** @typedef {import('../music/guitar.js').GuitarLesson} GuitarLesson */
/** @typedef {import('../music/guitar.js').GuitarStep} GuitarStep */

export const STRUM_BEATS = 4;

/** @param {GuitarLesson} lesson @param {number} bpm */
export function timedRound(lesson, bpm, strumming = false) {
  const targets = strumming ? Array.from({ length: STRUM_BEATS }, () => lesson) : lesson.steps;
  return matchBeats(lesson.id, lesson.title, bpm, targets);
}

/**
 * One downstroke per beat. The preview and matcher use the same order.
 * @param {GuitarLesson[]} pair @param {number} hold Beats before switching shapes.
 */
export function changeTargets(pair, hold) {
  if (pair.length !== 2 || !pair[0]?.chord || !pair[1]?.chord || pair[0].chord === pair[1].chord) {
    throw new RangeError('Choose two different chords.');
  }
  if (![1, 2, 4].includes(hold)) throw new RangeError('Switch chords every 1, 2 or 4 beats.');
  return Array.from({ length: 16 }, (_, beat) => pair[Math.floor(beat / hold) % 2]);
}

/** @param {GuitarLesson[]} pair @param {number} bpm @param {number} hold */
export function timedChanges(pair, bpm, hold) {
  return matchBeats('chord-changes', 'Chord changes', bpm, changeTargets(pair, hold));
}

/**
 * Each beat asks for one picked string or the whole shape from a chord lesson.
 * @param {string} id @param {string} title @param {number} bpm
 * @param {(GuitarStep|GuitarLesson)[]} targets
 */
function matchBeats(id, title, bpm, targets) {
  const pitches = targets.map(target => ('steps' in target ? target.steps : [target])
    .map(step => guitarPitch(step.string, step.fret)));
  const score = compileSong({
    format: 'piano-practice/song', version: 1, id, title, tempo: { bpm },
    measures: Array.from({ length: Math.ceil(targets.length / 4) }, (_, bar) => ({
      voices: [{ staff: 'upper', events: Array.from({ length: 4 }, (_, beat) => {
        const keys = pitches[bar * 4 + beat] ?? [];
        return { type: 'quarter', notes: keys.map(midi => ({ pitch: formatPitch(spellMidi(midi)) })) };
      }) }],
    })),
  });
  const rhythm = createRhythm(score);
  /** @type {string[]} */
  const results = [];
  let wrong = false;
  function advance(time) {
    const missed = rhythm.advance(time);
    if (missed) {
      while (results.length < rhythm.completed) results.push('missed');
      wrong = false;
    }
    return missed?.kind;
  }
  function strike(input, time) {
    // Choose the target at the measured onset, even when a frame arrived late.
    const miss = advance(time);
    const target = targets[rhythm.completed];
    if (!target || ('steps' in target) !== ('chord' in input)) return miss;
    // A matching chord is a single attack. Submit its complete voicing at
    // the measured onset so a partial or different shape earns no credit.
    let keys = pitches[rhythm.completed];
    if ('steps' in target) {
      if (input.chord !== target.chord) keys = [-1];
    } else if ('midi' in input) {
      const previous = targets[rhythm.completed - 1];
      if (results.at(-1) !== 'missed' && passingSlideNote(previous, target, input.midi)) return miss;
      keys = [input.midi];
    } else if (input.string !== target.string || input.fret !== target.fret) {
      keys = [-1];
    }
    let kind;
    for (const key of keys) kind = rhythm.press(key, time).kind;
    if (kind === 'ignored') return miss;
    if (kind === 'wrong') wrong = true;
    if (results.length < rhythm.completed) {
      results.push(kind === 'onTime' && !wrong ? 'clean' : 'corrected');
      wrong = false;
    }
    return kind;
  }
  return {
    score, advance, strike, results,
    get complete() { return rhythm.done; },
    get index() { return rhythm.completed; },
    get streak() { return rhythm.run.streak; },
    get bestStreak() { return rhythm.run.best; },
    get stats() { return rhythm.stats; },
  };
}
