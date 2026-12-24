// Standard open-chord harmony exercises. The learner supplies all the sound.
// Choose the hand motion separately so the same exercise works in any key.
export const progressions = [
  { chords: ['G', 'C', 'D'], degrees: 'I · IV · V', key: 'G' },
  { chords: ['D', 'G', 'A'], degrees: 'I · IV · V', key: 'D' },
  { chords: ['A', 'D', 'E'], degrees: 'I · IV · V', key: 'A' },
  { chords: ['G', 'D', 'Em', 'C'], degrees: 'I · V · vi · IV', key: 'G' },
  { chords: ['Em', 'C', 'G', 'D'], degrees: 'vi · IV · I · V', key: 'G' },
  { chords: ['G', 'Em', 'C', 'D'], degrees: 'I · vi · IV · V', key: 'G' },
  { chords: ['C', 'G', 'Am', 'Em'], degrees: 'I · V · vi · iii', key: 'C' },
].map(p => ({ ...p, id: p.chords.join('-').toLowerCase() }));

// Keep the hand moving on every half beat. An air stroke passes over the
// strings without making contact. The metronome clicks on whole beats only.
export const patterns = [
  {
    id: 'basic', title: 'Steady downs',
    touch: (beat, up) => !up,
    cue: 'Strum down on each click. Bring your hand back up without touching the strings.',
  },
  {
    id: 'lift', title: 'Add two upstrokes',
    touch: (beat, up) => !up || beat % 2 === 0,
    cue: 'Strum down on every click. Brush back up halfway after beats 2 and 4.',
  },
  {
    id: 'alternate', title: 'Down and up',
    touch: () => true,
    cue: 'Strum down on each click and up on every “and” between clicks. Keep both motions small.',
  },
  {
    id: 'skip', title: 'Skip beat three',
    touch: (beat, up) => up ? beat !== 1 : beat !== 3,
    cue: 'Swing down past the strings on beat 3. Let the chord ring, then catch the next upstroke.',
  },
];

/** @param {typeof patterns[number]} pattern */
export function handMotion(pattern) {
  return Array.from({ length: 8 }, (_, i) => {
    const beat = 1 + Math.floor(i / 2), up = i % 2 === 1;
    const contact = pattern.touch(beat, up);
    /** @type {'up'|'down'} */
    const stroke = up ? 'up' : 'down';
    return { count: up ? '&' : String(beat), stroke, contact };
  });
}

/** @param {typeof progressions[number]} progression
 * @param {typeof patterns[number]} pattern @param {number} loops
 * @param {number} [barCount] Exact length of a timed workout block. */
export function drill(progression, pattern, loops, barCount = progression.chords.length * loops) {
  if (![1, 2, 4].includes(loops)) throw new RangeError('Choose one, two or four passes.');
  const bars = Array.from({ length: barCount }, (_, i) => progression.chords[i % progression.chords.length]);
  const motion = handMotion(pattern);
  const slots = bars.flatMap((chord, i) => motion.map((move, j) => ({
    ...move, chord, beat: i * 4 + j / 2,
  })));
  const steps = slots.filter(slot => slot.contact);
  const switches = steps.map((step, i) => ({ step, i })).filter(({ step, i }) => i > 0 && step.chord !== steps[i - 1].chord);
  return { bars, motion, slots, steps, switches, chords: progression.chords };
}
