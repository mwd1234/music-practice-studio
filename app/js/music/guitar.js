import { midiOf, parsePitch } from './pitch.js';

// Standard tuning at sounding pitch. String 1 is the thinnest, at the top of guitar tab.
const tuning = ['E4', 'B3', 'G3', 'D3', 'A2', 'E2'].map(parsePitch);
export const STRING_COUNT = tuning.length;
export const LAST_FRET = 5;

function openString(string) {
  if (!Number.isInteger(string) || string < 1 || string > STRING_COUNT) throw new RangeError('Invalid guitar string');
  return tuning[string - 1];
}

/** @param {number} string */
export function stringName(string) {
  return openString(string).letter;
}

/** @param {number} string @param {number} [fret] */
export function guitarPitch(string, fret = 0) {
  if (!Number.isInteger(fret) || fret < 0 || fret > LAST_FRET) throw new RangeError('Fret outside the practice board');
  return midiOf(openString(string)) + fret;
}

/**
 * @typedef {'hammer'|'pull'|'slideUp'|'slideDown'} GuitarMove
 * @typedef {{string: number, fret: number, finger: number, stroke?: string, move?: GuitarMove}} GuitarStep
 * @typedef {object} GuitarLesson
 * @property {string} id Stable key for saved progress
 * @property {string} chapter
 * @property {string} title
 * @property {string} intro
 * @property {string[]} tips
 * @property {string} takeaway
 * @property {GuitarStep[]} steps
 * @property {string} [strum] Coaching for the whole shape.
 * @property {string} [chord] When present, hold the entire shape while checking each string.
 */

// In first position, finger 1 (index) covers fret 1 and so on. Chord shapes override this.
function note(string, fret = 0, finger = fret) {
  return { string, fret, finger };
}

// The move belongs to the landing note. Every other step calls for a new pick.
/** @param {GuitarMove} move */
function land(move, string, fret, finger = fret) {
  return { ...note(string, fret, finger), move };
}

/** @type {GuitarLesson[]} */
export const lessons = [
  {
    id: 'open-strings', chapter: 'Getting started', title: 'Meet the strings',
    intro: 'Pluck each open string once, starting with the thickest, low E. Open means no frets pressed.',
    tips: [
      'Rest the guitar on your thigh with the neck angled slightly up. Keep your shoulders loose.',
      'String 6 is closest to your face. String 1 is closest to the floor. Both are called E.',
      'Pluck with your thumb or a pick. Touch the ringing string to quiet it before moving on.',
    ],
    takeaway: 'Try naming all six strings from memory as you pluck from thick to thin.',
    steps: [note(6), note(5), note(4), note(3), note(2), note(1)],
  },
  {
    id: 'first-fret', chapter: 'Getting started', title: 'Your first fret',
    intro: 'Play the thin E string open, then press at fret 1 with your index finger. Listen for the higher note.',
    tips: [
      'Find the first metal strip across the neck, counting from the tuning pegs toward the body.',
      'Place your fingertip just behind that strip on the tuning peg side. Keep your thumb behind the neck.',
      'If the note buzzes, move closer to the strip. Use just enough pressure for a clear sound.',
    ],
    takeaway: 'Lift your finger and put it back three times. Aim to land in the same spot each time.',
    steps: [note(1), note(1, 1), note(1), note(1, 1)],
  },
  {
    id: 'four-fingers', chapter: 'Getting started', title: 'Four fingers',
    intro: 'Give each finger its own fret on string 1. Walk up to fret 4 and back down one note at a time.',
    tips: [
      'Count from your index finger (1) to your middle (2), ring (3) and little finger (4).',
      'Curve your fingers so the tips touch the string. Keep your wrist relaxed as you reach.',
      'On the way back, lift the higher finger before you pluck the next note.',
    ],
    takeaway: 'Repeat slowly and listen for the little finger to sound as clear as the index finger.',
    steps: [note(1, 1), note(1, 2), note(1, 3), note(1, 4), note(1, 3), note(1, 2), note(1, 1)],
  },
  {
    id: 'alternate-picking', chapter: 'Picking & tab', title: 'Alternate picking',
    intro: 'Pick down, up, down, up on the thin E. Repeat on the B string. Leave both strings open.',
    tips: [
      'Hold a pick lightly between your thumb and index finger, with just the tip showing.',
      'Move toward the floor for a downstroke and back toward your face for an upstroke.',
      'Count one, two, three, four evenly. Keep each stroke small to play just one string.',
    ],
    takeaway: 'Close your eyes and listen. Try to make the upstrokes as loud as the downstrokes.',
    steps: [1, 1, 1, 1, 2, 2, 2, 2].map((string, index) => ({
      ...note(string), stroke: index % 2 ? 'Upstroke' : 'Downstroke',
    })),
  },
  {
    id: 'read-tab', chapter: 'Picking & tab', title: 'Read guitar tab',
    intro: 'Read tab from left to right. The line tells you which string to pick, and the number gives the fret.',
    tips: [
      'The top line is string 1, the thin E. The line just below it is string 2, the B.',
      'A zero means play the open string. For 1 use your index finger. For 3 use your ring finger.',
      'When the numbers move up a line, move your pick to the thinner string.',
    ],
    takeaway: 'Read the frets aloud as you play both strings again without looking at your picking hand.',
    steps: [note(2), note(2, 1), note(2, 3), note(1), note(1, 1), note(1, 3)],
  },
  {
    id: 'c-major', chapter: 'Picking & tab', title: 'C major scale',
    intro: 'Climb from C to the next C across four strings. Begin with your ring finger on string 5, fret 3.',
    tips: [
      'Keep your index finger near fret 1, middle near fret 2 and ring near fret 3.',
      'Name the notes as you go. C, D, E, F, G, A, B, C. Leave time to move between strings.',
      'When the next string is open, lift your fretting finger and quiet the previous string.',
    ],
    takeaway: 'Play the scale backward, starting at fret 1 on the B string.',
    steps: [note(5, 3), note(4), note(4, 2), note(4, 3), note(3), note(3, 2), note(2), note(2, 1)],
  },
  {
    id: 'e-minor', chapter: 'Open chords', title: 'E minor', chord: 'Em',
    strum: 'Press the A and D strings at fret 2. Sweep across all six strings, starting with low E.',
    intro: 'Hold both fingers in place for E minor. Check all six strings one at a time, starting at low E.',
    tips: [
      'Put your middle finger on string 5 and your ring finger on string 4, both at fret 2.',
      'Arch your fingertips so the open G string can ring freely.',
      'Let every string ring for a strum. To find a muted note, choose Pick strings and play each one separately.',
    ],
    takeaway: 'Strum down across all six strings once. Listen for the open strings ringing together.',
    steps: [note(6), note(5, 2, 2), note(4, 2, 3), note(3), note(2), note(1)],
  },
  {
    id: 'a-minor', chapter: 'Open chords', title: 'A minor', chord: 'Am',
    strum: 'Hold the A minor shape and strum from the open A through the thin E. Keep the low E quiet.',
    intro: 'Hold the A minor shape and check five strings separately. Start on the open A and skip the low E.',
    tips: [
      'At fret 2, place your middle finger on string 4 and your ring finger on string 3.',
      'Add your index finger at fret 1 on string 2. Keep its first joint curved to clear the thin E.',
      'Keep all three fingers down. If a string sounds dull, check which fingertip is touching it.',
    ],
    takeaway: 'Strum down from string 5. Keep the thick E silent and listen for the thin E at the end.',
    steps: [note(5), note(4, 2, 2), note(3, 2, 3), note(2, 1, 1), note(1)],
  },
  {
    id: 'd-major', chapter: 'Open chords', title: 'D major', chord: 'D',
    strum: 'Hold the three fretted notes together. Strum from the open D, skipping both thick strings.',
    intro: 'Make a small triangle with three fingertips. Check each string from the open D to the thin E.',
    tips: [
      'At fret 2, place your index finger on string 3 and your middle finger on string 1.',
      'Add your ring finger at fret 3 on string 2. Keep all three fingers down.',
      'Find the open D string with your pick before you start. Leave the two thickest strings silent.',
    ],
    takeaway: 'Strum down from string 4. Lift the shape, rebuild it and try the same four strings again.',
    steps: [note(4), note(3, 2, 1), note(2, 3, 3), note(1, 2, 2)],
  },
  {
    id: 'g-major', chapter: 'Open chords', title: 'G major', chord: 'G',
    strum: 'Strum all six strings from low E. Listen for a low G and a high G framing the chord.',
    intro: 'Press the two outside strings at fret 3 and the A string at fret 2. Check all six strings.',
    tips: [
      'Put your middle finger on string 6 at fret 3 and your index finger on string 5 at fret 2.',
      'Reach your ring finger to string 1 at fret 3. Let the D, G and B strings ring open.',
      'If the open D sounds dull, curl your index finger so its side clears the D string.',
    ],
    takeaway: 'Switch from D to G slowly. Move your ring finger from string 2 to string 1 at the same fret.',
    steps: [note(6, 3, 2), note(5, 2, 1), note(4), note(3), note(2), note(1, 3, 3)],
  },
  {
    id: 'c-major-chord', chapter: 'Open chords', title: 'C major', chord: 'C',
    strum: 'Start on string 5 at fret 3. Sweep through the open high E and leave the low E silent.',
    intro: 'Spread three fingers across three frets. Start with C on the A string and check five strings.',
    tips: [
      'Put your index finger on string 2 at fret 1. Leave the thin E free to ring.',
      'Place your middle finger on string 4 at fret 2 and your ring finger on string 5 at fret 3.',
      'Check the open G between your fingers. If it buzzes, curl your middle finger a little more.',
    ],
    takeaway: 'Switch from Am to C. Keep your index and middle fingers planted and move only your ring finger.',
    steps: [note(5, 3, 3), note(4, 2, 2), note(3), note(2, 1, 1), note(1)],
  },
  {
    id: 'a-major', chapter: 'Open chords', title: 'A major', chord: 'A',
    strum: 'Fit three fingertips into fret 2. Strum from the open A through the thin E, skipping the low E.',
    intro: 'Hold strings 4, 3 and 2 at the same fret. Check that the open A and thin E both ring clearly.',
    tips: [
      'At fret 2, put your index finger on string 4, middle on string 3 and ring on string 2.',
      'Stagger your fingertips slightly. Let your index finger sit a little farther from the metal strip.',
      'Keep your ring finger curved to clear the thin E. Pluck that string alone to check it.',
    ],
    takeaway: 'Switch from D to A. Keep your ring finger on string 2 and slide it back from fret 3 to fret 2.',
    steps: [note(5), note(4, 2, 1), note(3, 2, 2), note(2, 2, 3), note(1)],
  },
  {
    id: 'e-major', chapter: 'Open chords', title: 'E major', chord: 'E',
    strum: 'Start with the E minor shape. Add your index finger on string 3 at fret 1 and strum all six strings.',
    intro: 'Change E minor to E major with one finger. Check all six strings and listen for the change on G.',
    tips: [
      'Set your middle finger on string 5 and your ring finger on string 4, both at fret 2.',
      'Place your index finger on string 3 at fret 1. This raises the open G to G sharp.',
      'Pluck the B and thin E strings separately to check that your index finger clears them.',
    ],
    takeaway: 'Switch from E to Am. Move all three fingers one string toward the floor, keeping the same shape.',
    steps: [note(6), note(5, 2, 2), note(4, 2, 3), note(3, 1, 1), note(2), note(1)],
  },
  {
    id: 'lead', chapter: 'Riffs & lead guitar', title: 'E minor pentatonic',
    intro: 'Try a five-note scale used in lead guitar. Pick low E, G, A, B and D, then finish on the next E.',
    tips: [
      'Play just one string at a time. Rest the side of your picking hand on the thicker strings to keep them quiet.',
      'On low E, play open and then fret 3. On A and D, play open and then fret 2.',
      'Aim for the same volume on open and fretted notes. When the notes feel easy, try Play in time at 50 BPM.',
    ],
    takeaway: 'Find G, A and B an octave higher on string 3. Play open, fret 2 and fret 4. You’ll use these notes in the riff drill.',
    steps: [note(6), note(6, 3), note(5), note(5, 2), note(4), note(4, 2)],
  },
  {
    id: 'hammer-ons', chapter: 'Riffs & lead guitar', title: 'Hammer-ons',
    intro: 'Pick the open string. While it rings, tap your middle finger firmly onto fret 2 to sound the higher note.',
    tips: [
      'In tab, 0h2 means pick the open string and hammer on at fret 2. The second note comes from your fretting hand alone.',
      'Land just behind the fret wire. Keep your fingertip curved so it clears the neighboring strings.',
      'Let each pitch settle for a moment. Listen for two clear notes from one pick, then quiet the string and repeat.',
    ],
    takeaway: 'Try three hammer-ons with your picking hand still after the first note of each pair. Listen for even volume.',
    steps: [note(3), land('hammer', 3, 2), note(4), land('hammer', 4, 2)],
  },
  {
    id: 'pull-offs', chapter: 'Riffs & lead guitar', title: 'Pull-offs',
    intro: 'Pick at fret 2. Pull your fingertip slightly toward the floor as it leaves the string so the open note rings.',
    tips: [
      'In tab, 2p0 means pick at fret 2 and pull off to the open string. Keep the pick still for the second note.',
      'Use a tiny sideways pluck with your fretting finger. Lifting straight up can leave the open note too quiet.',
      'Mute the neighboring strings with your picking hand. If the first note bends sharp, pull less.',
    ],
    takeaway: 'Compare the open notes from a pull-off and a normal pluck. Adjust the sideways motion until both sound clear.',
    steps: [note(3, 2), land('pull', 3, 0), note(4, 2), land('pull', 4, 0)],
  },
  {
    id: 'slides', chapter: 'Riffs & lead guitar', title: 'Slides',
    intro: 'On string 3, pick fret 2 and slide to fret 4 with the same finger. Pick again at fret 4 and slide back.',
    tips: [
      'In tab, a rising slash means slide toward the body. A falling slash means slide toward the tuning pegs.',
      'Keep your middle finger lightly pressed. Move your hand and thumb together along the neck.',
      'Look at the landing fret. Stop just behind its wire and hold the note steady so the mic can hear it.',
    ],
    takeaway: 'Listen for one continuous sound between frets. When playing in time, land on the click.',
    steps: [note(3, 2), land('slideUp', 3, 4, 2), note(3, 4, 2), land('slideDown', 3, 2)],
  },
  {
    id: 'riff-drill', chapter: 'Riffs & lead guitar', title: 'Riff drill',
    intro: 'Connect three scale notes on the G string. Pick once, hammer on, slide up and back, then pull off.',
    tips: [
      'A riff is a short idea that repeats. Practice this scale fragment in two parts, first going up and then coming back.',
      'Start on the open G. Hammer on with your middle finger at fret 2, then slide it up to fret 4.',
      'Slide back to fret 2 and pull off to open G. Choose Try again to repeat, or Play in time to land one note per click.',
    ],
    takeaway: 'Repeat the drill at a steady pace. Once every note rings, try changing the rhythm to make your own riff.',
    steps: [note(3), land('hammer', 3, 2), land('slideUp', 3, 4, 2), land('slideDown', 3, 2), land('pull', 3, 0)],
  },
];
