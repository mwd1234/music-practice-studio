// One strike per pluck or strum. A tap identifies a position, while mic
// checks use the sounding pitch or the detected chord.
import { TPQ } from '../music/song.js';
import { spellMidi } from '../music/pitch.js';
import { guitarPitch, LAST_FRET, STRING_COUNT } from '../music/guitar.js';

/** @param {number} string */
const validString = string => Number.isInteger(string) && string >= 1 && string <= STRING_COUNT;

/** @param {number} midi */
const validMidi = midi => Number.isInteger(midi) && midi >= 0 && midi <= 127;

/**
 * Signed distance from the chosen open string, including any whole semitones.
 * @param {number} string
 * @param {number|null} midi
 * @param {number} cents
 * @returns {number|null}
 */
export function tuningOffset(string, midi, cents) {
  if (!validString(string) || !validMidi(midi) || !Number.isFinite(cents)) return null;
  return (midi - guitarPitch(string, 0)) * 100 + cents;
}

// A real slide may pass through another stable pitch. Wait for the landing
// without charging for a passing fret. Taps still need the exact position.
/** @param {import('../music/guitar.js').GuitarStep|import('../music/guitar.js').GuitarLesson|undefined} previous
 * @param {import('../music/guitar.js').GuitarStep} target @param {number} midi */
export function passingSlideNote(previous, target, midi) {
  if (target.move !== 'slideUp' && target.move !== 'slideDown') return false;
  if (!previous || !('string' in previous) || previous.string !== target.string) return false;
  const start = guitarPitch(previous.string, previous.fret);
  const end = guitarPitch(target.string, target.fret);
  return midi > Math.min(start, end) && midi < Math.max(start, end);
}

/** Build a single note or isolated downstroke for the shared transport.
 * @param {{string:number, fret:number}[]} positions
 * @returns {{duration:number, notes:import('../music/song.js').ScoreNote[]}} */
export function guitarPreview(positions) {
  const strum = positions.length > 1;
  const duration = strum ? 1.65 : 1.1;
  return {
    duration,
    notes: positions.map(({ string, fret }, id) => {
      const midi = guitarPitch(string, fret);
      const start = id * 0.018;
      return {
        id, midi, pitch: spellMidi(midi), hand: 'right', staff: 'upper', measure: 0,
        tick: Math.round(start * TPQ), endTick: Math.round(duration * TPQ),
        start, end: duration, pedalEnd: duration, velocity: strum ? 0.48 : 0.76,
      };
    }),
  };
}

/** @param {import('../music/guitar.js').GuitarStep[]} steps
 * @param {string} [chord] Grade the entire shape as one attack. */
export function createRound(steps, chord) {
  const total = chord ? 1 : steps.length;
  /** @type {('clean'|'corrected')[]} */
  const results = [];
  let clean = 0, streak = 0, bestStreak = 0, mistakes = 0, missed = false;

  /**
   * @param {{string: number, fret: number}|{midi: number}|{chord: string|null}} input
   * @returns {'correct'|'wrong'|'ignored'}
   */
  function strike(input) {
    const target = steps[results.length];
    if (!target || results.length >= total || !input) return 'ignored';

    let correct;
    if ('chord' in input) {
      if (!chord) return 'ignored';
      correct = input.chord === chord;
    } else if (chord) return 'ignored';
    else if ('midi' in input) {
      if (!validMidi(input.midi)) return 'ignored';
      if (passingSlideNote(steps[results.length - 1], target, input.midi)) return 'ignored';
      correct = input.midi === guitarPitch(target.string, target.fret);
    } else {
      const { string, fret } = input;
      if (!validString(string) || !Number.isInteger(fret) || fret < 0 || fret > LAST_FRET) return 'ignored';
      correct = string === target.string && fret === target.fret;
    }

    if (!correct) {
      mistakes++;
      missed = true;
      streak = 0;
      return 'wrong';
    }

    results.push(missed ? 'corrected' : 'clean');
    if (!missed) {
      clean++;
      streak++;
      bestStreak = Math.max(streak, bestStreak);
    }
    missed = false;
    return 'correct';
  }

  return {
    strike,
    get index() { return results.length; },
    get complete() { return results.length === total; },
    get results() { return results.slice(); },
    get streak() { return streak; },
    get bestStreak() { return bestStreak; },
    get mistakes() { return mistakes; },
    get missed() { return missed; },
    get accuracy() { return results.length ? Math.round(100 * clean / results.length) : 0; },
  };
}
