// A photograph supplies staff positions, not absolute pitches. The scan must
// provide a consistent key, clefs and rhythm. Only repair one localized error
// when two raster sizes agree on both staves and the other notes anchor it.
import { diatonicOf, formatPitch, keyAlter, midiOf, FIRST_KEY, LAST_KEY } from './pitch.js';
import { TPQ } from './song.js';

/** @typedef {import('./printed-pixels.js').PixelBar} PixelBar
 * @typedef {import('./printed-pixels.js').Evidence} Evidence
 * @typedef {PixelBar & {second?:Evidence}} ImageBar
 * @typedef {import('./song.js').ScoreMeasure} Measure
 * @typedef {import('./song.js').ScoreEvent} Event
 * @typedef {import('./song.js').SongMeasure} Written
 */
const STAFF = /** @type {const} */ (['upper', 'lower']);
const BASE = { treble: 30, bass: 18 }; // E4 and G2, relative to C0
const sameSteps = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/** @param {PixelBar[]} first @param {PixelBar[]} second @returns {ImageBar[]} */
export function matchImages(first, second) {
  if (!first.length) return second;
  if (first.length !== second.length) return first;
  return first.map((a, i) => {
    const b = second[i];
    if (!a.evidence || !b.evidence || a.page !== b.page || a.evidence.first !== b.evidence.first ||
        Math.abs(a.left - b.left) + Math.abs(a.right - b.right) > (a.right - a.left) * 0.15 ||
        Math.abs(a.top - b.top) + Math.abs(a.bottom - b.bottom) > (a.bottom - a.top) * 0.15) return a;
    return { ...a, second: b.evidence };
  });
}

/** @param {Measure} measure @param {Event} event */
function positions(measure, event) {
  return event.heads.map(h => diatonicOf(h.pitch) - BASE[measure.clefs[event.staff]]);
}

/** @param {Measure} measure @param {ImageBar} bar */
export function imageWarnings(measure, bar) {
  const flags = [];
  for (const staff of STAFF) {
    const label = staff === 'upper' ? 'Right' : 'Left';
    const steps = bar[staff];
    if (!steps) { flags.push(label + ' hand could not be read clearly.'); continue; }
    const events = measure.events.filter(e => e.staff === staff && e.heads.length);
    const chords = bar.evidence?.[staff];
    const seen = events.flatMap(event => positions(measure, event));
    const sequential = chords && events.every(e => e.voicesOnStaff === 1);
    const mismatch = sequential && (chords.length !== events.length ||
      chords.some((c, i) => !sameSteps(c.steps, positions(measure, events[i]))));
    if (mismatch || !sameSteps(steps, seen)) {
      flags.push(label + (seen.length === steps.length
        ? ' hand positions may differ from the page.'
        : ' hand may have ' + (steps.length > seen.length ? 'missing' : 'extra') + ' notes.'));
    } else if (events.some(e => e.voicesOnStaff > 1)) {
      flags.push(label + ' hand has overlapping voices. Check the note lengths.');
    } else if (bar.second && (!bar.second[staff] || !sameSteps(steps, bar.second[staff].flatMap(c => c.steps)))) {
      flags.push(label + ' hand is hard to read at a second size.');
    } else if (sequential && chords.some((c, i) => c.open != null && c.open === bar.second?.[staff]?.[i]?.open &&
        c.open !== ['half', 'whole'].includes(events[i].source.type))) {
      flags.push(label + ' hand note lengths may differ from the page.');
    }
  }
  return flags;
}

/** @param {Measure} measure @param {ImageBar} bar
 * @returns {{event:Event, pitches:string[]}|undefined}
 */
export function imageCorrection(measure, bar) {
  const a = bar.evidence, b = bar.second;
  if (!a || !b || measure.newClefs.length || measure.previousKey != null ||
      measure.events.length < 4 || measure.events.length > 64) return;
  const columns = [];
  let correction;
  for (const staff of STAFF) {
    const events = measure.events.filter(e => e.staff === staff);
    if (!events.length || events.length !== a[staff]?.length || events.length !== b[staff]?.length) return;
    let clear = true;
    for (const [i, event] of events.entries()) {
      const left = a[staff][i], right = b[staff][i], source = event.source;
      const open = source.type === 'half';
      if (event.voicesOnStaff !== 1 || source.tuplet || ['measure', 'whole'].includes(source.type) ||
          event.heads.some(h => h.tiedOn || h.continued || h.pitch.alter !== keyAlter(h.pitch.letter, measure.key)) ||
          source.notes?.some(n => n.tie) || !sameSteps(left.steps, right.steps) ||
          left.open !== open || right.open !== open) return;
      // A preceding accidental may still be in force later in this measure.
      clear &&= left.clear && right.clear;
      columns.push({ event, first: left.x / a.space, second: right.x / b.space });
      const scanned = positions(measure, event);
      if (sameSteps(scanned, left.steps)) continue;
      if (correction || !clear || Math.min(left.confidence, right.confidence) < 0.75) return;
      const missing = left.steps.filter(step => !scanned.includes(step));
      const extra = scanned.filter(step => !left.steps.includes(step));
      // Two copies of the exact same pitch in one chord can result from
      // scanning both edges of a hollow head. Never merge different voices.
      const unique = [...new Set(scanned)];
      if (unique.length !== scanned.length) {
        if (scanned.length !== unique.length + 1 || !sameSteps(unique, left.steps) ||
            source.notes.some(n => n.finger)) return;
        correction = { event, pitches: [...new Set(source.notes.map(n => n.pitch))] };
        continue;
      }
      // Never delete a head on image evidence alone. A pitch change needs a
      // very clear, nearby replacement. Keep rests unless the scan has a gap
      // or a hollow chord is visible in place of a half rest.
      if (!missing.length || missing.length > 4 || new Set(left.steps).size !== left.steps.length ||
          (!scanned.length && !(source.hidden || open))) return;
      if (extra.length && (extra.length !== 1 || missing.length !== 1 ||
          Math.abs(extra[0] - missing[0]) > 2 || Math.min(left.confidence, right.confidence) < 0.8)) return;
      const pitches = [];
      for (const step of left.steps) {
        const degree = BASE[measure.clefs[staff]] + step;
        const letter = 'CDEFGAB'[degree % 7];
        const pitch = { letter, alter: keyAlter(letter, measure.key), octave: Math.floor(degree / 7) };
        if (!letter || midiOf(pitch) < FIRST_KEY || midiOf(pitch) > LAST_KEY) return;
        pitches.push(formatPitch(pitch));
      }
      correction = { event, pitches };
    }
  }
  if (!correction) return;
  // The other hand must anchor this exact attack. Compare the order and
  // spacing of all columns in staff spaces at each resolution.
  if (!columns.some(c => c.event.staff !== correction.event.staff && c.event.tick === correction.event.tick)) return;
  columns.sort((p, q) => p.event.tick - q.event.tick);
  for (let i = 1; i < columns.length; i++) {
    const prev = columns[i - 1], next = columns[i];
    const dx = next.first - prev.first, dy = next.second - prev.second;
    if (next.event.tick === prev.event.tick) {
      if (Math.abs(dx) > 0.42 || Math.abs(dy) > 0.42) return;
    } else if (dx < 0.8 || dy < 0.8) return;
  }
  return correction;
}

// A missed beam can turn a pair of eighths into two overlapping quarters
// padded with invisible rests. Require the printed beam at both resolutions,
// an eighth-note pulse in the other hand, and every head and onset intact.
// A genuine second voice, or any uncertainty about the rhythm, stays put.
/** @param {Written} written @param {Measure} measure @param {ImageBar} bar */
export function repairBeam(written, measure, bar) {
  if (!bar.second || !bar.evidence || written.voices.length !== 3 || measure.events.length > 64) return;
  const staff = STAFF.find(s => written.voices.filter(v => v.staff === s).length === 2);
  const voices = written.voices.filter(v => v.staff === staff);
  if (!staff || voices[0].hand !== voices[1].hand) return;
  const events = measure.events.filter(e => e.staff === staff && e.heads.length).sort((a, b) => a.tick - b.tick);
  const other = measure.events.filter(e => e.staff !== staff);
  if (measure.events.some(e => (!e.heads.length && !e.source.hidden) || e.source.tuplet ||
      e.source.notes?.some(n => n.tie)) || !events.length || events[0].tick !== measure.tick ||
      other.some(e => !e.heads.length || e.ticks !== TPQ / 2)) return;
  let pair = -1;
  for (const [i, event] of events.entries()) {
    const end = events[i + 1]?.tick ?? measure.tick + measure.ticks;
    if (end === event.tick + event.ticks) continue;
    if (end - event.tick !== TPQ / 2 || event.ticks !== TPQ) return;
    if (pair === -1) pair = i;
    else if (i !== pair + 1) return;
  }
  const a = events[pair], b = events[pair + 1];
  if (!a || !b || a.voice === b.voice || a.heads.length !== 1 || b.heads.length !== 1 ||
      b.ticks !== TPQ || (events[pair + 2]?.tick ?? measure.tick + measure.ticks) !== a.tick + TPQ) return;
  const support = staff === 'upper' ? 'lower' : 'upper';
  for (const reading of [bar.evidence, bar.second]) {
    const notes = reading[staff], beat = reading[support];
    if (notes?.length !== events.length || beat?.length !== other.length ||
        !notes[pair].beamToNext || notes[pair + 1].beamToNext || notes[pair - 1]?.beamToNext) return;
    if (other.some((e, i) => beat[i].open !== false || !sameSteps(beat[i].steps, positions(measure, e)))) return;
    for (const [i, event] of events.entries()) {
      const anchor = beat.find((_, j) => other[j].tick === event.tick);
      if (!anchor || Math.abs(anchor.x - notes[i].x) > reading.space * 0.4 ||
          !sameSteps(notes[i].steps, positions(measure, event)) ||
          notes[i].open !== (event.source.type === 'half') || notes[i].confidence < 0.75) return;
    }
  }
  const merged = { ...voices[0], events: events.map(e =>
    e === a || e === b ? { ...e.source, type: /** @type {const} */ ('eighth') } : e.source) };
  const next = { ...written, voices: written.voices.filter(v => v !== voices[1]).map(v => v === voices[0] ? merged : v) };
  return { next, fix: (staff === 'upper' ? 'R' : 'L') + ' · Restored a pair of beamed eighth notes.' };
}
