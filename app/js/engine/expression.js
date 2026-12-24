// Descriptive feedback for one timed pass. The rhythm matcher decides which
// attacks count. This observer has no effect on points, mastery or playback.
/** @typedef {import('../music/song.js').Score} Score
 * @typedef {import('../music/song.js').ScoreNote} Note
 * @typedef {ReturnType<typeof import('./rhythm.js').createRhythm>} Round
 * @typedef {{at:number, lift?:number, velocity?:number}} Touch
 * @typedef {{at:number, down:boolean}} Pedal
 */

const dynamics = ['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff'];
const percent = (n, count) => Math.round(100 * n / count);
const average = values => values.reduce((a, b) => a + b, 0) / values.length;

/** @param {Score} score @param {{from:number,to:number}} range
 * @param {Round} round @param {number} rate */
export function observeExpression(score, range, round, rate) {
  const origin = score.measures[range.from].start;
  const end = score.measures[range.to].end;
  const duration = (end - origin) / rate;
  /** @type {Map<number,Touch>} */
  const hits = new Map();
  /** @type {Map<string|number,Touch>} */
  const held = new Map();
  /** @type {Pedal[]} */
  const edges = [];
  const pedals = new Set();

  /** @param {string|number} id @param {number} midi @param {number} strength
   * @param {number} at @param {Note[]} notes @param {import('./rhythm.js').Feedback['kind']} kind */
  function press(id, midi, strength, at, notes, kind) {
    // Numeric pointer IDs have real up events. Mic pitch estimates and
    // screen-reader clicks have no reliable physical release or velocity.
    const keyboard = typeof id === 'string' && id.startsWith('midi:');
    if (!keyboard && typeof id !== 'number') return;
    held.delete(id);
    if (!['partial', 'onTime', 'early', 'late'].includes(kind)) return;
    const matches = notes.filter(n => n.midi === midi);
    // One key shared by two voices can have two different written lengths.
    if (matches.length !== 1) return;
    const hit = { at, velocity: keyboard ? Math.round(strength * 127) : undefined };
    held.set(id, hit);
    hits.set(matches[0].id, hit);
  }

  function lift(id, at) {
    const hit = held.get(id);
    if (hit && at >= hit.at) hit.lift = at;
    held.delete(id);
  }

  // A split keyboard can send the same CC64 movement on two channels.
  function pedal(channel, down, at) {
    if (at > duration) return;
    const before = pedals.size > 0;
    if (down) pedals.add(channel);
    else pedals.delete(channel);
    if (before === (pedals.size > 0)) return;
    // Count-in taps don't belong to the pass. Keep only the state carried
    // into its first beat.
    if (at < 0) {
      edges.length = 0;
      if (down) edges.push({ at: 0, down });
    } else edges.push({ at, down });
  }

  function finish() {
    const marks = score.measures.slice(0, range.to + 1)
      .flatMap(m => m.directions).sort((a, b) => a.tick - b.tick);
    const levels = marks.filter(m => m.kind === 'dynamic' && dynamics.includes(String(m.value)));
    const strength = new Map();
    const velocities = [], differences = [], lengths = [];
    const previous = new Map();
    let index = 0, connected = 0, detached = 0, overlap = 0, short = 0, long = 0, firstShort, firstQuiet;
    for (const { notes, step } of round.targets) {
      while (levels[index]?.tick <= step.tick) index++;
      for (const note of notes) {
        const hit = hits.get(note.id);
        if (!hit) continue;
        if (hit.velocity !== undefined) {
          velocities.push(hit.velocity);
          if (index) {
            const mark = String(levels[index - 1].value);
            if (!strength.has(mark)) strength.set(mark, []);
            strength.get(mark).push(hit.velocity);
          }
        }
        // The written end joins ties, excludes pedal tails and already
        // reflects tempo changes. Skip unobserved and cropped releases.
        if (hit.lift === undefined || note.end > end || note.end <= note.start) continue;
        const ratio = (hit.lift - hit.at) * rate / (note.end - note.start);
        lengths.push(ratio);
        if (ratio < 0.8) {
          short++;
          firstShort ??= { measure: score.measures[note.measure].number, beat: step.beat, hand: note.hand };
        } else if (ratio > 1.2) long++;
      }
      for (const side of ['left', 'right']) {
        const line = notes.filter(n => n.hand === side);
        if (!line.length) continue;
        const before = previous.get(side);
        const note = line[0], hit = hits.get(note.id);
        previous.delete(side);
        // Avoid inferring a line through chords, skips, repeated keys or
        // rests. An intended gap in the score isn't a broken connection.
        if (line.length !== 1 || !hit) continue;
        if (before?.note.endTick === step.tick && before.note.midi !== note.midi && before.hit.lift !== undefined) {
          const gap = hit.at - before.hit.lift;
          if (gap > 0.08) detached++;
          else if (gap < -0.08) overlap++;
          else connected++;
        }
        previous.set(side, { note, hit });
      }
      // Top-voice exercise. A higher pitch isn't necessarily the melody.
      if (notes.length >= 2 && notes.every(n => hits.get(n.id)?.velocity !== undefined)) {
        const upper = notes.reduce((a, b) => a.midi > b.midi ? a : b);
        const others = notes.filter(n => n !== upper).map(n => hits.get(n.id).velocity);
        const difference = hits.get(upper.id).velocity - Math.max(...others);
        differences.push(difference);
        if (difference <= 0) firstQuiet ??= { measure: score.measures[step.measure].number, beat: step.beat };
      }
    }
    const written = dynamics.filter(d => strength.has(d));
    const contrast = written.length > 1 ? [written[0], written.at(-1)].map(mark =>
      ({ mark, average: Math.round(average(strength.get(mark))) })) : [];
    lengths.sort((a, b) => a - b);
    const middle = Math.floor(lengths.length / 2);
    const median = lengths.length ? Math.round(50 * (lengths[middle] + lengths[Math.floor((lengths.length - 1) / 2)])) : 0;
    const lifts = edges.filter(e => !e.down).length;
    let seconds = 0;
    for (let i = 0; i < edges.length; i += 2) seconds += (edges[i + 1]?.at ?? duration) - edges[i].at;
    const startTick = score.measures[range.from].tick;
    // Starting a passage with the pedal up needs no new release.
    const pedalMarks = marks.filter(m => m.kind === 'pedal' && m.tick >= startTick &&
      !(m.value === 'up' && m.tick === startTick && edges[0]?.at !== 0));
    // Look for the release in a written change, then a fresh pedal down.
    // A single motion can match at most one printed direction.
    let cursor = 0, aligned = 0;
    for (const mark of pedalMarks) {
      const at = (score.secondsAt(mark.tick) - origin) / rate;
      while (cursor < edges.length && edges[cursor].at < at - 0.3) cursor++;
      for (let i = cursor; i < edges.length && edges[i].at <= at + 0.3; i++) {
        if (edges[i].down !== (mark.value === 'down')) continue;
        if (mark.value === 'change' && !(edges[i + 1]?.at <= at + 0.3)) continue;
        cursor = i + (mark.value === 'change' ? 2 : 1);
        aligned++;
        break;
      }
    }
    velocities.sort((a, b) => a - b);
    return {
      duration: { count: lengths.length, median, short, long, firstShort },
      touch: { count: connected + detached + overlap, connected, detached, overlap },
      dynamics: { count: velocities.length, low: velocities[0], high: velocities.at(-1), contrast },
      balance: { count: differences.length, leading: differences.filter(d => d > 0).length, firstQuiet,
        difference: differences.length ? Math.round(average(differences)) : 0 },
      pedal: { count: edges.length, lifts, coverage: percent(seconds, duration), marked: pedalMarks.length, aligned },
    };
  }

  return { press, lift, pedal, finish };
}
