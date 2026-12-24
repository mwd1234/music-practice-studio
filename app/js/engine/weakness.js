// Measure properties of written attacks. Never infer which physical hand
// played a wrong key. Keep counts and one useful practice location per skill.
/** @typedef {import('../music/song.js').ScoreNote} Note
 * @typedef {import('../history.js').Attempt} Attempt
 * @typedef {import('./practice.js').PracticeHand} Hand
 * @typedef {keyof typeof skills} Kind
 * @typedef {{ kind: Kind, total: number, errors: number, focus?: number, from?: number }} Skill
 * @typedef {{ id: string, rounds: Attempt[] }} Piece
 * @typedef {{ id:string, kind:Kind, title:string, evidence:string, tip:string, total:number,
 *   errors:number, pieces:number, rounds:number, focus:number, from:number, to:number,
 *   hand:Hand, bpm:number, mode:'learn'|'rhythm' }} Observation
 */

const skills = {
  leftLeap: ['Left-hand jumps', 'left-hand jumps of an octave or more',
    'Find the bass note you’re moving to. Look there before you lift your hand, then play the two notes slowly.'],
  rightLeap: ['Right-hand jumps', 'right-hand jumps of an octave or more',
    'Look at the landing key before leaving the first note. Move your hand across and play the pair slowly.'],
  leftChord: ['Left-hand chords', 'left-hand chords',
    'Find the lowest and highest keys first. Add the middle notes, then play the whole shape together.'],
  rightChord: ['Right-hand chords', 'right-hand chords',
    'Find the top note first. Add the lower notes one at a time, then play the whole shape together.'],
  leftPart: ['Left hand in two-hand passages', 'two-hand steps',
    'Play the bass part alone and count aloud. Keep counting when you put both hands back together.'],
  rightPart: ['Right hand in two-hand passages', 'two-hand steps',
    'Trace the right-hand part on its own. Keep the same pulse when you bring the left hand back in.'],
  together: ['Hands together', 'two-hand steps',
    'Prepare both hands before the beat. Pause to check the shape, then press the keys together.'],
  early: ['Coming in early', 'completed timed steps',
    'Count the spaces between notes aloud. Wait for the click before playing the next downbeat.'],
  late: ['Arriving late', 'completed timed steps',
    'Look one note ahead. Get your fingers into position before the beat, then play on the click.'],
  left: ['Left-hand accuracy', 'left-hand steps',
    'Find the first bass note. Name each next note before playing it, then repeat without pausing.'],
  right: ['Right-hand accuracy', 'right-hand steps',
    'Say whether the next note goes up, down or stays put. Play the line slowly, one step at a time.'],
};

export const skillKinds = /** @type {Kind[]} */ (Object.keys(skills));

/** One counter per matcher. Categories can overlap, but a category counts a
 * step just once, even if the player tried several wrong keys on that step. */
export function createSkillCounter() {
  /** @type {Map<Kind, Skill>} */
  const counts = new Map();
  /** @type {{left:Note|null,right:Note|null}} */
  const previous = { left: null, right: null };
  let played = false;

  /** @param {Kind} kind */
  function add(kind, error, focus, from = focus) {
    const item = counts.get(kind) ?? { kind, total: 0, errors: 0 };
    counts.set(kind, item);
    item.total++;
    if (error) {
      item.errors++;
      item.focus = focus;
      item.from = from;
    }
  }

  /** @param {Note[]} notes @param {boolean} wrong
   * @param {'early'|'late'|'onTime'|'missed'} [timing]
   * @param {Note[]} [remaining] @param {Set<number>} [doubtful] */
  function observe(notes, wrong, timing, remaining = [], doubtful) {
    const focus = notes[0].measure;
    const missing = remaining.filter(n => !doubtful?.has(n.midi));
    const error = wrong || missing.length > 0;
    const sounded = remaining.length < notes.length;
    played ||= sounded;
    if (timing && timing !== 'missed') {
      add('early', timing === 'early', focus);
      add('late', timing === 'late', focus);
    }

    const parts = { left: notes.filter(n => n.hand === 'left'), right: notes.filter(n => n.hand === 'right') };
    const together = parts.left.length && parts.right.length;
    // A unison on both staves can be satisfied by just one key.
    if (together && notes.some(n => n.midi !== notes[0].midi)) add('together', error, focus);
    for (const side of /** @type {const} */ (['left', 'right'])) {
      const own = parts[side];
      if (!own.length) continue;
      const before = previous[side];
      // Only a single, actually played pitch can start a measured jump.
      previous[side] = own.length === 1 && !remaining.includes(own[0]) ? own[0] : null;
      let issue = error;
      if (together) {
        // Only a timed partial chord can localize a missing written part.
        // A wrong key in self-paced practice cannot tell us which hand
        // missed. Shared or unclear pitches also give no reliable evidence.
        const other = side === 'left' ? parts.right : parts.left;
        if (!timing || !sounded || own.some(n => doubtful?.has(n.midi) || other.some(o => o.midi === n.midi))) {
          continue;
        }
        issue = own.some(n => missing.includes(n));
        add(side === 'left' ? 'leftPart' : 'rightPart', issue, focus);
      } else add(side, error, focus);
      if (!together && own.some(n => n.midi !== own[0].midi)) {
        add(side === 'left' ? 'leftChord' : 'rightChord', error, focus);
      } else if (own.length === 1 && before && focus - before.measure <= 1 && Math.abs(own[0].midi - before.midi) >= 12) {
        add(side === 'left' ? 'leftLeap' : 'rightLeap', issue, focus, before.measure);
      }
    }
  }
  return { observe, summary: () => played && counts.size ? [...counts.values()].map(item => ({ ...item })) : undefined };
}

/** Older self-paced single-hand results already have exact first-try counts.
 * They cannot tell us about chord shapes, jumps or direction of timing.
 * @param {Attempt} round @returns {Skill[]} */
function measurements(round) {
  if (round.skills) return round.skills;
  if (round.mode !== 'learn' || round.hand === 'both') return [];
  const errors = round.total - round.correct;
  const focus = round.bars.find(bar => bar.correct < bar.total)?.measure;
  return [{ kind: round.hand, total: round.total, errors, focus, from: focus }];
}

/** @param {Kind} kind @param {number} errors @param {number} total */
function observation(kind, errors, total) {
  const count = errors + ' of ' + total + ' ' + skills[kind][1];
  if (kind === 'early' || kind === 'late') return count + ' landed ' + kind;
  if (kind === 'leftPart' || kind === 'rightPart') {
    return count + ' were missing ' + (kind === 'leftPart' ? 'a left' : 'a right') + '-hand note';
  }
  return count + ' had a wrong or missing key';
}

/** Look at the latest 24 full measured rounds across the selected pieces.
 * Filter by the caller's cutoff to keep daily assignments stable.
 * @param {Piece[]} pieces @param {number} [now] @returns {Observation[]} */
export function weaknesses(pieces, now = Date.now()) {
  const recent = pieces.flatMap(({ id, rounds }) => rounds
    .filter(r => r.mode !== 'manual' && !r.run?.single && r.at <= now)
    .map(round => ({ id, round })))
    .sort((a, b) => b.round.at - a.round.at)
    .map(r => ({ ...r, items: measurements(r.round) })).filter(r => r.items.length).slice(0, 24);
  /** @type {Observation[]} */
  const insights = [];
  for (const kind of skillKinds) {
    const samples = recent.map(r => ({ ...r, item: r.items.find(s => s.kind === kind) })).filter(s => s.item);
    const problems = samples.filter(s => s.item.errors && s.item.focus !== undefined);
    // Avoid diagnosing a single performance. Two clean follow-up rounds
    // retire a suggestion even while older mistakes are still in history.
    if (problems.length < 2 || !samples.slice(0, 2).some(s => s.item.errors)) continue;
    const total = samples.reduce((sum, s) => sum + s.item.total, 0);
    const errors = samples.reduce((sum, s) => sum + s.item.errors, 0);
    if (total < 4 || errors / total < 0.2) continue;
    const count = new Set(samples.map(s => s.id)).size;
    const { id, round, item } = problems[0];
    const hand = kind.startsWith('left') ? 'left' : kind.startsWith('right') ? 'right' : round.hand;
    const timing = kind === 'early' || kind === 'late';
    const evidence = observation(kind, errors, total) + ' in ' + samples.length + ' rounds'
      + (count > 1 ? ' across ' + count + ' pieces' : '');
    insights.push({ kind, title: skills[kind][0], tip: skills[kind][2], evidence,
      errors, total, rounds: samples.length, pieces: count, id,
      focus: item.focus, from: item.from ?? item.focus, to: item.focus, hand,
      mode: timing ? 'rhythm' : 'learn', bpm: Math.max(10, round.bpm - 5) });
  }
  // Prefer a specific movement to a second card describing the same misses.
  const causes = new Set(insights.map(s => s.kind));
  return insights.filter(({ kind }) => {
    if (kind === 'left') return !causes.has('leftLeap') && !causes.has('leftChord');
    if (kind === 'right') return !causes.has('rightLeap') && !causes.has('rightChord');
    if (kind === 'together') return !causes.has('leftPart') && !causes.has('rightPart');
    return true;
  }).sort((a, b) => b.errors / (b.total + 3) - a.errors / (a.total + 3));
}
