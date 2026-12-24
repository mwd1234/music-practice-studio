// A key signature is a signed count of fifths. Keep conventional spellings
// through seven flats or seven sharps, including the three overlapping pairs.
import { FIRST_KEY, LAST_KEY, keyAlter, midiOf, pitchClassLabel } from './pitch.js';

const letters = 'CDEFGAB';
const roman = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
const mod = (n, size) => ((n % size) + size) % size;
export const circle = [0, 1, 2, 3, 4, 5, 6, -5, -4, -3, -2, -1];
export const slot = fifths => mod(fifths, 12);
export const respell = fifths => Math.abs(fifths) < 5 ? null : fifths - Math.sign(fifths) * 12;
export const neighbor = (fifths, turn) => {
  const next = fifths + turn;
  return Math.abs(next) > 7 ? circle[slot(next)] : next;
};

export function signatureName(fifths) {
  const count = Math.abs(fifths);
  return !count ? 'No sharps or flats' : count + (fifths < 0 ? ' flat' : ' sharp') + (count > 1 ? 's' : '');
}

/** @param {number} fifths @param {boolean} [minor] */
export function keyDetails(fifths, minor = false) {
  if (!Number.isInteger(fifths) || Math.abs(fifths) > 7) throw new RangeError('Choose a signature from −7 to 7.');
  const pitch = letter => ({ letter, alter: keyAlter(letter, fifths), octave: 4 });
  // Each ascending fifth advances four letter positions. The relative
  // minor begins on degree six, with all seven spellings unchanged.
  const root = 4 * fifths + (minor ? 5 : 0);
  const scale = Array.from({ length: 7 }, (_, i) => pitch(letters[mod(root + i, 7)]));
  const order = fifths > 0 ? 'FCGDAEB' : 'BEADGCF';
  const signs = [...order.slice(0, Math.abs(fifths))].map(letter => pitchClassLabel(pitch(letter)));
  const names = scale.map(pitchClassLabel);
  const triads = scale.map((_, i) => {
    const notes = [0, 2, 4].map(step => scale[(i + step) % 7]);
    const [base, third, fifth] = notes.map(midiOf);
    const quality = mod(fifth - base, 12) === 6 ? 'diminished'
      : mod(third - base, 12) === 4 ? 'major' : 'minor';
    const numeral = quality === 'major' ? roman[i] : roman[i].toLowerCase() + (quality === 'diminished' ? '°' : '');
    return { numeral, quality, notes, label: names[i] + ({ major: '', minor: 'm', diminished: '°' })[quality] };
  });
  return {
    fifths, minor, scale, names, signs, triads, tonic: names[0],
    name: names[0] + (minor ? ' minor' : ' major'),
    relative: names[minor ? 2 : 5] + (minor ? ' major' : ' minor'),
  };
}

/** Arrange one isolated chord in close position within a C3–C5 keyboard.
 * @param {import('./pitch.js').Pitch[]} notes @param {number} inversion */
export function voicing(notes, inversion = 0) {
  const ordered = [...notes.slice(inversion), ...notes.slice(0, inversion)];
  const midis = [];
  for (const pitch of ordered) {
    let midi = 48 + mod(midiOf(pitch), 12);
    if (midi <= midis.at(-1)) midi += 12;
    midis.push(midi);
  }
  // Keep the triad close to middle C and on the illustrated keyboard.
  // The lesson, reference chord and microphone ask for the same keys.
  if (midis.length === 3 && midis.at(-1) <= 60) {
    for (let i = 0; i < midis.length; i++) midis[i] += 12;
  }
  return { midis, names: ordered.map(pitchClassLabel) };
}

/** Find the same written notes struck together. Doublings may change the
 * spacing. Don't infer a harmony from sustained notes or broken chords.
 * @param {import('./song.js').Score} score @param {string[]} names
 * @param {number} from */
export function triadInPiece(score, names, from) {
  const outside = new Set(score.notes.filter(n => n.midi < FIRST_KEY || n.midi > LAST_KEY).map(n => n.measure));
  let best, rank = Infinity;
  for (const { measure, beat, notes } of score.steps) {
    if (notes.length < 3 || outside.has(measure)) continue;
    const tones = new Set(notes.map(n => pitchClassLabel(n.pitch)));
    if (tones.size !== 3 || !names.every(name => tones.has(name))) continue;
    const bass = pitchClassLabel(notes.reduce((a, b) => a.midi < b.midi ? a : b).pitch);
    // Prefer the selected inversion, starting from the current measure.
    const distance = mod(measure - from, score.measures.length) + (names[0] === bass ? 0 : score.measures.length);
    if (distance >= rank) continue;
    rank = distance;
    best = { measure, beat, bass, number: score.measures[measure].number };
    if (!rank) break;
  }
  return best;
}

function shuffle(items, random) {
  const values = items.slice();
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [values[i], values[j]] = [values[j], values[i]];
  }
  return values;
}

export const quizTopics = ['Signatures', 'Neighbors', 'Relatives', 'Chords', 'By ear'];

/** Each quiz uses five distinct signatures and exactly one right answer
 * per question. Avoid ambiguous enharmonic labels at the circle's seam.
 * @param {number} topic @param {()=>number} [random] */
export function quizQuestions(topic, random = Math.random) {
  const choose = arr => Math.floor(random() * arr.length);
  const qualities = shuffle(['major', 'minor', 'diminished', 'major', 'minor'], random);
  return shuffle(circle, random).slice(0, 5).map((fifths, i) => {
    const minor = random() < 0.5;
    const key = keyDetails(fifths, minor);
    const from = circle.map(n => keyDetails(n, !minor).name);
    let question, answer, choices, reason;
    /** @type {number|undefined} */
    let staff;
    /** @type {number[]|undefined} */
    let sound;
    if (topic === 0) {
      if (i % 2) {
        staff = fifths;
        question = 'Which ' + (minor ? 'minor' : 'major') + ' key has this signature?';
        answer = key.name;
        choices = circle.map(n => keyDetails(n, minor).name);
      } else {
        question = 'Which signature belongs to ' + key.name + '?';
        answer = signatureName(fifths);
        choices = circle.map(signatureName);
      }
      reason = key.name + ' shares its signature with ' + key.relative + '. ' +
        (key.signs.length ? 'Look for ' + key.signs.join(', ') + '.' : 'Both use only white keys.');
    } else if (topic === 1) {
      const clockwise = random() < 0.5;
      const next = neighbor(fifths, clockwise ? 1 : -1);
      question = 'Starting on ' + key.tonic + ', go one step ' + (clockwise ? 'clockwise' : 'counterclockwise') + '. Where do you land?';
      answer = keyDetails(next, minor).tonic;
      choices = circle.filter(i => slot(i) !== slot(next) && i !== fifths).map(i => keyDetails(i, minor).tonic);
      reason = 'Count up ' + (clockwise ? 'seven semitones for a perfect fifth' : 'five semitones for a perfect fourth') +
        ' from ' + key.tonic + ' to ' + answer + '.';
    } else if (topic === 2) {
      question = 'What is the relative ' + (minor ? 'major' : 'minor') + ' of ' + key.name + '?';
      answer = key.relative;
      choices = from;
      reason = 'Start on scale degree ' + (minor ? '3' : '6') + ' of ' + key.name + ' and keep the signature.';
    } else {
      const pool = topic === 4 ? key.triads.filter(t => t.quality === qualities[i]) : key.triads;
      const chord = pool[choose(pool)];
      const tones = voicing(chord.notes);
      if (topic === 3) {
        question = 'Which triad is ' + chord.numeral + ' in ' + key.name + '?';
        answer = chord.label;
        choices = key.triads.map(item => item.label);
        reason = 'Stack alternate scale notes. ' + tones.names.join(' · ') + ' make a ' + chord.quality + ' triad.';
      } else {
        question = 'Which kind of triad do you hear?';
        sound = tones.midis;
        answer = chord.quality;
        choices = ['major', 'minor', 'diminished'];
        reason = chord.label + ' uses ' + tones.names.join(' · ') + '. Above the root, count ' +
          (sound[1] - sound[0]) + ' and ' + (sound[2] - sound[0]) + ' semitones.';
      }
    }
    const others = shuffle(choices.filter(s => s !== answer), random).slice(0, 3);
    return { question, answer, choices: shuffle([answer, ...others], random), reason, sound, staff };
  });
}
