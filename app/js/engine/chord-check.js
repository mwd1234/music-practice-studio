import { keyDetails, voicing } from '../music/fifths.js';
import { midiOf, pitchLabel, spellMidi } from '../music/pitch.js';

/** @param {number} fifths @param {boolean} minor @param {number} degree @param {number} inversion */
export function chordPrompt(fifths, minor, degree, inversion) {
  const key = keyDetails(fifths, minor);
  const chord = key.triads[degree];
  const { midis, names } = voicing(chord.notes, inversion);
  const labels = midis.map((midi, i) => {
    // Keep the signature's spelling and octave even across B♯ and C♭.
    const pitch = chord.notes[(i + inversion) % 3];
    return pitchLabel({ ...pitch, octave: pitch.octave + (midi - midiOf(pitch)) / 12 });
  });
  const name = key.names[degree] + ' ' + chord.quality;
  const position = ['Root position', 'First inversion', 'Second inversion'][inversion];
  const context = chord.numeral + ' in ' + key.name + ' · ' + position;
  return { fifths, name, context, labels, midis, names, root: midiOf(chord.notes[0]) };
}

/** Each attempt stands alone. A chord needs a single clear attack in
 * the pictured register. Never fill gaps using notes from an earlier try.
 * @param {ReturnType<typeof chordPrompt>} prompt
 * @param {import('../input/microphone.js').ChordStrike} strike */
export function checkStrike({ midis, labels, fifths }, { heard, uncertain }) {
  const played = [...new Set(heard)].sort((a, b) => a - b);
  const status = midis.map(m => played.includes(m) ? 'heard' : uncertain.includes(m) ? 'uncertain' : 'missing');
  const missing = labels.filter((_, i) => status[i] === 'missing');
  const doubtful = labels.filter((_, i) => status[i] === 'uncertain');
  const extra = played.filter(m => !midis.includes(m)).map(m => pitchLabel(spellMidi(m, fifths)));
  const ambiguous = !played.length || doubtful.length > 0 || uncertain.some(m => !midis.includes(m));
  const correct = !missing.length && !extra.length && !ambiguous;
  const differentOctave = !ambiguous && extra.length && played.length === midis.length &&
    midis.every((m, i) => m - played[i] === midis[0] - played[0]) && (midis[0] - played[0]) % 12 === 0;
  const parts = [];
  if (differentOctave) parts.push('Right shape. Move ' + (played[0] < midis[0] ? 'up' : 'down') + ' to ' + labels[0] + '.');
  else if (!played.length && !doubtful.length) parts.push('Try a little closer to the mic, without the pedal.');
  else {
    if (missing.length) parts.push('I missed ' + missing.join(', ') + '.');
    if (doubtful.length) parts.push('I couldn’t confirm ' + doubtful.join(', ') + '.');
    if (extra.length) parts.push('I also heard ' + extra.join(', ') + '.');
  }
  return { status, correct, ambiguous, detail: parts.join(' ') };
}
