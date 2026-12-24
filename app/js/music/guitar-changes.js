// Each tip works in either direction. These cues use the exact fingerings
// taught in Guitar 101, including the three-finger version of open G.
const moves = [
  ['Em', 'E', 'Leave fingers 2 and 3 planted. Add your index finger on string 3, fret 1 for E. Lift just that finger for Em.'],
  ['Am', 'C', 'Keep fingers 1 and 2 down. Move your ring finger between string 3, fret 2 for Am and string 5, fret 3 for C.'],
  ['A', 'D', 'Slide your ring finger along string 2 between frets 2 and 3. Move your other two fingers together.'],
  ['G', 'C', 'Land the bass note first. Use your middle finger on string 6 for G and your ring finger on string 5 for C. Both are at fret 3.'],
  ['E', 'Am', 'Keep all three fingers in a triangle. Move the whole shape one string toward the floor for Am and back for E.'],
  ['G', 'D', 'Move your ring finger between strings 1 and 2 at fret 3. Use it as a guide while the other fingers land.'],
  ['Em', 'G', 'Start with your middle finger. Move it from string 5, fret 2 for Em to string 6, fret 3 for G.'],
  ['A', 'Am', 'Keep your fingers close to fret 2. For Am, reach back with your index finger to string 2, fret 1.'],
  ['D', 'E', 'Use your index finger to guide the change. Stay on string 3 and move between fret 2 for D and fret 1 for E.'],
  ['C', 'D', 'Place your ring finger at fret 3 first. It travels from string 5 for C to string 2 for D.'],
  ['Em', 'Am', 'Shift fingers 2 and 3 together by one string. Add finger 1 for Am and lift it for Em.'],
  ['Em', 'A', 'Keep all your fretting fingers near fret 2. Start the stroke on string 6 for Em and string 5 for A.'],
  ['Em', 'D', 'Fret 2 is home for both shapes. Aim the middle finger at string 1 for D and string 5 for Em.'],
  ['Am', 'D', 'Follow your index finger from string 2, fret 1 for Am to string 3, fret 2 for D. Start each stroke on the open bass string.'],
  ['Am', 'G', 'Make the reach with your ring finger first. Move it between string 3, fret 2 for Am and string 1, fret 3 for G.'],
  ['Em', 'C', 'Both shapes use string 4 at fret 2. Use your ring finger there for Em and replace it with your middle finger for C.'],
  ['E', 'C', 'Keep your index finger at fret 1. It moves between string 3 for E and string 2 for C.'],
  ['A', 'E', 'Practice moving fingers 2 and 3 as a pair at fret 2. Reach back to fret 1 with your index finger for E.'],
  ['A', 'C', 'Start both strums on string 5. Leave it open for A and land your ring finger on fret 3 for C.'],
  ['A', 'G', 'Use your index finger as a guide at fret 2. It moves between string 4 for A and string 5 for G.'],
  ['E', 'G', 'Strum all six strings for both shapes. Move your middle finger between string 5, fret 2 for E and string 6, fret 3 for G.'],
];

export function partner(chord) {
  const [first, second] = moves.find(([a, b]) => a === chord || b === chord);
  return first === chord ? second : first;
}

export function transitionTip(first, second) {
  return moves.find(([a, b]) => (a === first && b === second) || (a === second && b === first))[2];
}
