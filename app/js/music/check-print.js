// A second reading of the printed page. Only reconcile simple, fully aligned
// bars. The scanner supplies timing, the engraving supplies staff positions.
import { compileSong, TPQ } from './song.js';
import { formatPitch, keyAlter, midiOf, parsePitch, FIRST_KEY, LAST_KEY } from './pitch.js';
import { imageWarnings, imageCorrection, repairBeam } from './image-check.js';
import { isHead } from './printed-bars.js';

/** @typedef {import('./song.js').Song} Song
 * @typedef {import('./song.js').SongMeasure} SongMeasure
 * @typedef {import('./song.js').ScoreMeasure} Measure
 * @typedef {import('./printed-bars.js').PrintedBar} PrintedBar
 * @typedef {import('./image-check.js').ImageBar} ImageBar
 * @typedef {{page?:number, box?:import('./printed-bars.js').Box, method: 'symbols'|'image'|'none',
 *   fixes: string[], flags: string[], original?:SongMeasure}} BarCheck
 * @typedef {{bars:BarCheck[], rotation?:number}} PrintCheck
 */
const STAFF = /** @type {const} */ (['upper', 'lower']);
const BASE = { treble: 30, bass: 18 }; // E4 and G2, measured from C0
const ALTER = { flat: -1, natural: 0, sharp: 1 };
const HAND = { upper: 'R', lower: 'L' };
const alignment = 'Could not line up this measure with the original. Check both hands.';
const mismatch = 'The printed notes and scan do not line up. Check the rhythm and voices.';

class NeedsReview extends Error {}

function requireMatch(ok, reason = mismatch) {
  if (!ok) throw new NeedsReview(reason);
}

// Resolve repeated key signatures independently of the pitches in MusicXML.
// A matched pair of cancellation signs on both staves is a strong anchor.
function signature(bar, measure, nextKey, previousKey) {
  requireMatch(bar.glyphs.length <= 256 && bar.curves.length <= 64);
  const middle = (bar.upper + bar.lower) / 2 - 2 * bar.space;
  const staffOf = g => g.y < middle ? 'upper' : 'lower';
  const step = g => {
    const raw = (bar[staffOf(g)] - g.y) * 2 / bar.space;
    requireMatch(Math.abs(raw - Math.round(raw)) < 0.21, 'Check a note between the two staves.');
    return Math.round(raw);
  };
  for (const staff of STAFF) {
    const symbols = bar.glyphs.filter(g => staffOf(g) === staff);
    const clefs = symbols.filter(g => ['bass', 'treble'].includes(g.kind));
    const confirmed = bar.first
      ? clefs.length === 1 && clefs[0].kind === measure.clefs[staff] && !symbols.some(g => isHead(g) && g.x < clefs[0].x)
      : !clefs.length && !measure.newClefs.length;
    requireMatch(confirmed, 'Check the clef and octave.');
  }
  const signs = bar.glyphs.filter(g => g.kind in ALTER).sort((a, b) => a.x - b.x);
  const firstHead = Math.min(...bar.glyphs.filter(isHead).map(h => h.x));
  const leading = signs.filter(g => g.x < firstHead);
  const high = leading.filter(g => staffOf(g) === 'upper'), low = leading.filter(g => staffOf(g) === 'lower');
  let key = bar.first ? 0 : previousKey;
  let written = false;
  if (high.length && high.length === low.length && high.length <= 7 &&
    high.every((g, i) => Math.abs(g.x - low[i].x) < bar.space * 0.3 && g.kind === low[i].kind && g.kind === high[0].kind)) {
    const cancel = high[0].kind === 'natural';
    const fifths = cancel ? measure.key || measure.previousKey : ALTER[high[0].kind] * high.length;
    const positions = fifths < 0 ? [4, 7, 3, 6, 2, 5, 1] : [8, 5, 9, 6, 3, 7, 4];
    if (measure.clefs.upper === 'treble' && measure.clefs.lower === 'bass' &&
        high.every((g, i) => step(g) === positions[i] && step(low[i]) === positions[i] - 2) &&
        (!cancel || Math.abs(fifths) === high.length)) {
      key = cancel ? 0 : fifths;
      written = true;
      signs.splice(0, leading.length);
    }
  }
  // Do not propagate a guessed key through an unknown number of later bars.
  requireMatch(key === measure.key || (written && nextKey === key),
    'Check where the key signature changes.');
  return { staffOf, step, key, signs };
}

// Pair consecutive chord heads by their horizontal alignment, including
// seconds which engravers displace to the other side of the stem.
function chords(glyphs, space, step) {
  const groups = [];
  for (const g of glyphs.filter(isHead).sort((a, b) => a.x - b.x)) {
    const last = groups.at(-1);
    const dx = last && (g.x - last.x) / space;
    if (!last || (dx > 0.22 && !(dx >= 0.85 && dx <= 1.43 && last.heads.some(h => Math.abs(step(h) - step(g)) === 1)))) {
      groups.push({ x: g.x, heads: [] });
    }
    groups.at(-1).heads.push(g);
  }
  return groups;
}

/** @param {PrintedBar} bar @param {Measure} measure @param {ReturnType<typeof signature>} context */
function compareSymbols(bar, measure, context) {
  const { space, glyphs } = bar;
  requireMatch(!bar.obscured && !glyphs.some(g => g.kind === 'unknown'), 'Some printed symbols could not be identified.');
  requireMatch(!glyphs.some(g => g.kind === 'rest'), 'Check the printed rests and rhythm.');
  const { staffOf, step, key, signs } = context;
  const matches = [];
  const omitted = new Set();
  const fixes = [];
  if (key !== measure.key) fixes.push(key ? 'Moved the key change to this bar.' : 'Cancelled the key signature here.');
  for (const staff of STAFF) {
    const symbols = glyphs.filter(g => staffOf(g) === staff);
    const all = measure.events.filter(e => e.staff === staff);
    const active = new Set(all.filter(e => e.heads.length).map(e => e.voice));
    requireMatch(active.size <= 1 && all.length > 0, 'Check overlapping voices on this staff.');
    const events = all.filter(e => !active.size || active.has(e.voice));
    const groups = chords(symbols, space, step);
    requireMatch(groups.length && groups.length === events.length);
    if (events.length < all.length) {
      requireMatch(all.filter(e => !events.includes(e)).every(e => !e.heads.length && e.ticks === measure.ticks));
      omitted.add(staff);
      fixes.push('Removed an extra full-bar rest (' + HAND[staff] + ').');
    }
    const dots = symbols.filter(g => g.kind === 'dot').sort((a, b) => a.x - b.x);
    const accidentals = new Map();
    for (const [j, event] of events.entries()) {
      const group = groups[j];
      const source = event.source;
      const shape = ['whole', 'half'].includes(source.type) ? source.type : 'filled';
      requireMatch(!source.tuplet && group.heads.every(g => g.kind === shape), 'Check the printed note lengths.');
      const pitches = [];
      for (const g of group.heads) {
        const degree = BASE[measure.clefs[staff]] + step(g);
        const letter = 'CDEFGAB'[degree % 7];
        for (const sign of signs.filter(s => staffOf(s) === staff && step(s) === step(g) &&
          g.x > s.x && g.x - s.x < 3.2 * space)) {
          accidentals.set(degree, ALTER[sign.kind]);
          signs.splice(signs.indexOf(sign), 1);
        }
        const pitch = { letter, octave: Math.floor(degree / 7), alter: accidentals.get(degree) ?? keyAlter(letter, key) };
        requireMatch(midiOf(pitch) >= FIRST_KEY && midiOf(pitch) <= LAST_KEY);
        pitches.push(formatPitch(pitch));
      }
      requireMatch(new Set(pitches).size === pitches.length);
      const byX = dots.filter(d => d.x > group.x && d.x < (groups[j + 1]?.x ?? Infinity) && d.x - group.x <= space * 4);
      requireMatch(byX.length === (source.dots ?? 0) * pitches.length && (!byX.length || byX[0] === dots[0]), 'Check the dotted rhythm.');
      dots.splice(0, byX.length);
      matches.push({ event, group, pitches, staff });
    }
    requireMatch(!dots.length, 'Check the dotted rhythm.');
  }
  requireMatch(!signs.length, 'Check the accidentals.');
  // A displaced or omitted barline must not shift a run of automatic changes.
  // Confirm both hands agree on the same sequence of columns.
  matches.sort((a, b) => a.event.tick - b.event.tick);
  let anchors = 0;
  for (const [i, { group, event, pitches }] of matches.entries()) {
    const previous = matches[i - 1];
    if (previous) {
      const dx = (group.x - previous.group.x) / space;
      requireMatch(event.tick === previous.event.tick ? Math.abs(dx) < 0.42 : dx > 0.75);
    }
    if (pitches.some(p => event.source.notes?.some(n => n.pitch === p))) anchors++;
  }
  requireMatch(anchors >= matches.length / 2, alignment);

  const replacements = new Map();
  for (const { event, pitches, staff } of matches) {
    const notes = event.source.notes ?? [];
    const missing = pitches.filter(p => !notes.some(n => n.pitch === p));
    const extra = notes.filter(n => !pitches.includes(n.pitch));
    if (!missing.length && !extra.length) continue;
    requireMatch(!notes.some(n => n.tie) && !bar.curves.length, 'Check the pitches in the tie.');
    requireMatch(extra.length <= 1 && (!extra.length || missing.length === 1) &&
      missing.length <= 5 && (notes.length || event.source.hidden || event.source.type === 'half') &&
      (notes.length || matches.some(m => m.staff !== staff && m.event.tick === event.tick)), 'Check the chord and any missing notes.');
    if (extra.length) requireMatch(anchors >= 2 || matches.length === 2);
    replaceChord(measure, event, pitches, replacements, fixes);
  }
  requireMatch(replacements.size <= Math.max(1, Math.floor(matches.length / 4)), alignment);

  restoreTies(bar, matches, replacements, fixes);
  const removeDynamic = measure.directions.some(d => d.kind === 'dynamic') && !glyphs.some(g => g.kind === 'dynamic');
  if (removeDynamic) fixes.push('Removed a volume marking absent from the PDF.');
  return { replacements, omitted, key, removeDynamic, fixes };
}

// Both readers retain fingers and ties on unchanged pitches.
function replaceChord(measure, event, pitches, replacements, fixes) {
  const staff = event.staff, notes = event.source.notes ?? [];
  const missing = pitches.filter(p => !notes.some(n => n.pitch === p));
  const extra = notes.filter(n => !pitches.includes(n.pitch));
  const beat = 1 + (event.tick - measure.tick) / (TPQ * 4 / measure.time[1]);
  const where = HAND[staff] + ' · Beat ' + Number(beat.toFixed(2)) + ' · ';
  const byPitch = (a, b) => midiOf(parsePitch(a)) - midiOf(parsePitch(b));
  const duplicate = notes.findIndex((n, i) => notes.findIndex(other => other.pitch === n.pitch) !== i);
  if (duplicate !== -1 && !extra.length && !missing.length) {
    fixes.push(where + 'Removed a duplicate ' + notes[duplicate].pitch);
    replacements.set(event.source, { ...event.source, notes: notes.filter((_, i) => i !== duplicate) });
    return;
  } else if (extra.length) {
    fixes.push(where + extra[0].pitch + ' → ' + missing[0]);
  } else fixes.push(where + 'Added ' + missing.sort(byPitch).join(' + '));
  const updated = [...notes.filter(n => !extra.includes(n)), ...missing.map(pitch => ({ pitch }))];
  updated.sort((a, b) => byPitch(a.pitch, b.pitch));
  const { hidden, ...value } = event.source;
  replacements.set(event.source, { ...value, notes: updated });
}

// A slur can look like a tie. Require a level arc between successive,
// same-pitch noteheads, with both ends beside that particular head.
function restoreTies({ curves, space }, matches, replacements, fixes) {
  const reason = 'Check the ties or slurs.';
  const starts = new Set(), stops = new Set();
  for (const c of curves) {
    const candidates = [];
    requireMatch(Math.abs(c.y2 - c.y1) < 0.18 * space && c.x2 > c.x1 &&
      Math.abs(c.cy1 - c.y1) > 0.25 * space && (c.cy1 - c.y1) * (c.cy2 - c.y2) > 0, reason);
    for (const [i, from] of matches.entries()) {
      const to = matches.slice(i + 1).find(m => m.staff === from.staff);
      if (!to) continue;
      from.pitches.forEach((p, k) => {
        const a = from.group.heads[k], b = to.group.heads[to.pitches.indexOf(p)];
        if (b && (c.x1 - a.x) / space > 0.8 && (c.x1 - a.x) / space < 2.2 &&
          Math.abs(c.x2 - b.x) < 0.7 * space && Math.abs(c.y1 - a.y) < space * 0.4 &&
          Math.abs(c.y2 - b.y) < space * 0.4 && (c.cy1 - c.y1) * (c.y1 - a.y) >= 0) {
          candidates.push([from.event.source.notes.find(n => n.pitch === p), to.event.source.notes.find(n => n.pitch === p)]);
        }
      });
    }
    requireMatch(candidates.length === 1, reason);
    starts.add(candidates[0][0]);
    stops.add(candidates[0][1]);
  }
  const changed = new Set();
  for (const { event } of matches) {
    const original = event.source;
    const notes = original.notes?.map(n => {
      const tie = starts.has(n) ? stops.has(n) ? 'both' : 'start' : stops.has(n) ? 'stop' : undefined;
      requireMatch(!n.tie || n.tie === tie, reason);
      if (!tie || n.tie === tie) return n;
      changed.add(n.pitch);
      return { ...n, tie };
    });
    if (notes?.some((n, i) => n !== original.notes[i])) replacements.set(original, { ...original, notes });
  }
  for (const pitch of changed) fixes.push('Restored the tie on ' + pitch + '.');
}

/** @param {SongMeasure} written @param {Measure} measure @param {ReturnType<typeof compareSymbols>} changes */
function applyChanges(written, measure, { key, removeDynamic, omitted, replacements }) {
  const next = { ...written };
  if (key !== measure.key) next.key = key;
  if (removeDynamic) {
    next.directions = next.directions.filter(d => d.kind !== 'dynamic');
    if (!next.directions.length) delete next.directions;
  }
  next.voices = written.voices.filter(v => !omitted.has(v.staff) || v.events.some(e => e.notes?.length))
    .map(v => ({ ...v, events: v.events.map(e => replacements.get(e) ?? e) }));
  return next;
}

/** @param {Song} song @param {string} [reason] @returns {{song: Song, check:PrintCheck}} */
export function unchecked(song, reason = alignment) {
  return { song, check: { bars: song.measures.map(() => ({ method: 'none', fixes: [], flags: [reason] })) } };
}

/** @param {Song} song @param {(PrintedBar | ImageBar)[]} printed @returns {{song: Song, check:PrintCheck}} */
export function checkPrint(song, printed) {
  if (song.measures.length !== printed.length) return unchecked(song);
  const score = compileSong(song);
  const result = structuredClone(song);
  /** @type {PrintCheck} */
  const check = { bars: [] };
  let key;
  for (const [i, bar] of printed.entries()) {
    const m = score.measures[i];
    const { left, top, right, bottom } = 'box' in bar ? bar.box : bar;
    /** @type {BarCheck} */
    const report = { page: bar.page, box: { left, top, right, bottom }, method: 'image', fixes: [], flags: [] };
    check.bars.push(report);
    if (!('glyphs' in bar)) {
      key = undefined;
      const beam = repairBeam(song.measures[i], m, bar);
      const correction = imageCorrection(m, bar);
      if (beam) {
        result.measures[i] = structuredClone(beam.next);
        report.fixes.push(beam.fix);
        report.original = structuredClone(song.measures[i]);
      } else if (correction) {
        const replacements = new Map();
        replaceChord(m, correction.event, correction.pitches, replacements, report.fixes);
        const changed = { replacements, omitted: new Set(), key: m.key, removeDynamic: false, fixes: report.fixes };
        result.measures[i] = structuredClone(applyChanges(song.measures[i], m, changed));
        report.original = structuredClone(song.measures[i]);
      } else {
        report.flags = imageWarnings(m, bar);
        if (!bar.upper && !bar.lower) report.method = 'none';
      }
      continue;
    }
    report.method = 'symbols';
    try {
      // After a failed clef or signature reading, wait for the next system
      // before interpreting staff positions again.
      const previousKey = key;
      key = undefined;
      requireMatch(bar.first || previousKey != null, 'Check the clefs and key at the start of this line.');
      const context = signature(bar, m, song.measures[i + 1]?.key, previousKey);
      key = context.key;
      const changed = compareSymbols(bar, m, context);
      if (changed.fixes.length) {
        result.measures[i] = structuredClone(applyChanges(song.measures[i], m, changed));
        report.fixes = changed.fixes;
        report.original = structuredClone(song.measures[i]);
      }
    } catch (e) {
      report.flags.push(e instanceof NeedsReview ? e.message : mismatch);
    }
  }
  // Fail closed on malformed drafts. No mutation has been made to the scan.
  try {
    const checked = compileSong(result);
    if (checked.ticks !== score.ticks || checked.duration !== score.duration) return unchecked(song);
  } catch {
    return unchecked(song);
  }
  return { song: result, check };
}
