// Pitch spelling. A pitch keeps its spelling ("Eb4" and "D#4" are different notes on
// the staff) and maps to a MIDI number (both are 63) for sound and keys.

/**
 * @typedef {object} Pitch
 * @property {string} letter  C D E F G A B
 * @property {number} alter   Semitones: -2 to 2
 * @property {number} octave  Scientific octave. Middle C is C4.
 */

const LETTERS = 'CDEFGAB';
const SEMITONES = [0, 2, 4, 5, 7, 9, 11];
const SHARP_ORDER = 'FCGDAEB';
const ALTER_SYMBOL = { '-2': '𝄫', '-1': '♭', 0: '', 1: '♯', 2: '𝄪' };
const ALTER_WORD = { '-2': ' double flat', '-1': ' flat', 0: '', 1: ' sharp', 2: ' double sharp' };

export const MIDDLE_C = 60;
export const FIRST_KEY = 21;
export const LAST_KEY = 108;

/** @param {string} text For example C4, Eb4, F#3, Bbb2 @returns {Pitch} */
export function parsePitch(text) {
  const match = /^([A-G])(bb|b|##|#|x)?(-?\d)$/.exec(text);
  if (!match) throw new Error(`Not a pitch: "${text}"`);
  const alter = { bb: -2, b: -1, '#': 1, '##': 2, x: 2 }[match[2] ?? ''] ?? 0;
  return { letter: match[1], alter, octave: Number(match[3]) };
}

/** @param {Pitch} pitch */
export function formatPitch({ letter, alter, octave }) {
  return letter + ({ '-2': 'bb', '-1': 'b', 0: '', 1: '#', 2: '##' })[alter] + octave;
}

/** @param {Pitch} pitch */
export const midiOf = ({ letter, alter, octave }) =>
  12 * (octave + 1) + SEMITONES[LETTERS.indexOf(letter)] + alter;

/** Steps up the staff from C0, ignoring accidentals. @param {Pitch} pitch */
export const diatonicOf = ({ letter, octave }) => octave * 7 + LETTERS.indexOf(letter);

/** Label without an octave, such as E♭. @param {Pitch} pitch */
export const pitchClassLabel = ({ letter, alter }) => letter + ALTER_SYMBOL[alter];

/** @param {Pitch} pitch */
export const pitchLabel = pitch => pitchClassLabel(pitch) + pitch.octave;

/** For screen readers: "E flat 4". @param {Pitch} pitch */
export const pitchWords = ({ letter, alter, octave }) => `${letter}${ALTER_WORD[alter]} ${octave}`;

/**
 * The accidental the key signature gives a letter.
 * @param {string} letter
 * @param {number} fifths Sharps are positive, flats negative
 */
export function keyAlter(letter, fifths) {
  const index = SHARP_ORDER.indexOf(letter);
  if (fifths > 0) return index < fifths ? 1 : 0;
  return 6 - index < -fifths ? -1 : 0;
}

/**
 * Spell a MIDI number for a key: notes in the key use its accidentals, the rest lean
 * towards flats in flat keys and sharps in sharp keys.
 * @param {number} midi
 * @param {number} fifths
 * @returns {Pitch}
 */
export function spellMidi(midi, fifths = 0) {
  const pitchClass = ((midi % 12) + 12) % 12;
  const candidates = [...LETTERS].flatMap(letter => [-1, 0, 1].map(alter => ({ letter, alter })))
    .filter(({ letter, alter }) => (SEMITONES[LETTERS.indexOf(letter)] + alter + 12) % 12 === pitchClass);
  const cost = ({ letter, alter }) => {
    if (alter === keyAlter(letter, fifths)) return 0;
    if (alter === 0) return 1;
    return Math.sign(alter) === (fifths < 0 ? -1 : 1) ? 2 : 3;
  };
  const { letter, alter } = candidates.sort((a, b) => cost(a) - cost(b))[0];
  const octave = Math.round((midi - alter - SEMITONES[LETTERS.indexOf(letter)]) / 12) - 1;
  return { letter, alter, octave };
}

/** @param {number} midi */
export const isBlackKey = midi => [1, 3, 6, 8, 10].includes(((midi % 12) + 12) % 12);
