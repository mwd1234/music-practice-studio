// Where everything goes on the page, in staff units (one staff space is 12.5). No DOM.
//
// Notes are spaced by duration, so the score can scroll past a fixed playhead at a nearly
// constant speed. `xAt` turns any moment into a horizontal position.

import { TPQ, NOTE_TYPES } from '../music/song.js';
import { diatonicOf, keyAlter } from '../music/pitch.js';

export const SPACE = 12.5;
export const TOP_LINE = 49;
export const HEAD_WIDTH = 14.6;
const STAFF = 4 * SPACE;
const MIN_GAP = 76;
const LABEL_ROW = 16;
const LEAD = 26;
const MIN_COLUMN = 34;

/**
 * @typedef {import('../music/song.js').Score} Score
 * @typedef {import('../music/song.js').ScoreMeasure} ScoreMeasure
 * @typedef {import('../music/song.js').ScoreEvent} ScoreEvent
 * @typedef {import('../music/song.js').Staff} Staff
 * @typedef {import('../music/song.js').Clef} Clef
 * @typedef {'sharp'|'flat'|'natural'|'double-sharp'|'double-flat'} Accidental
 *
 * @typedef {object} MeasureBox
 * @property {number} x
 * @property {number} width
 * @property {{tick: number, x: number}[]} columns `x` is from the start of the measure
 * @property {{time: number|null, key: number|null, clefs: number|null}} signs Where changes are printed
 *
 * @typedef {object} Layout
 * @property {number} height
 * @property {Record<Staff, number>} top   Top line of each staff
 * @property {Record<Staff, number>} labels Baseline of the first row of note names
 * @property {number} width
 * @property {MeasureBox[]} measures
 * @property {(tick: number) => number} xAt
 * @property {(x: number) => number} tickAtX
 */

/** Lines and spaces above the bottom line. @param {import('../music/pitch.js').Pitch} pitch @param {Clef} clef */
export const staffStep = (pitch, clef) => diatonicOf(pitch) - (clef === 'treble' ? 30 : 18);

const ACCIDENTAL = { '-2': 'double-flat', '-1': 'flat', 0: 'natural', 1: 'sharp', 2: 'double-sharp' };

/** A head is identified by the note it belongs to and when it is written. */
export const headKey = (event, head) => `${head.noteId}@${event.tick}`;

/**
 * Accidentals to print. One lasts to the end of its bar, at its own octave.
 * @param {ScoreMeasure} measure
 * @returns {Map<string, Accidental>}
 */
export function accidentalsIn(measure) {
  const result = new Map();
  const inForce = new Map();
  for (const event of [...measure.events].sort((a, b) => a.tick - b.tick)) {
    for (const head of event.heads) {
      const { letter, octave, alter } = head.pitch;
      const place = `${event.staff}${letter}${octave}`;
      const expected = inForce.get(place) ?? keyAlter(letter, measure.key);
      if (alter === expected || head.continued) continue;
      inForce.set(place, alter);
      result.set(headKey(event, head), ACCIDENTAL[alter]);
    }
  }
  return result;
}

/** Notes in one column, by staff and moment. @param {ScoreMeasure} measure */
function noteColumns(measure) {
  const columns = new Map();
  for (const event of measure.events) {
    if (!event.heads.length) continue;
    const id = `${event.staff}${event.tick}`;
    if (!columns.has(id)) columns.set(id, []);
    columns.get(id).push(event);
  }
  return [...columns.values()];
}

const headShape = ({ source }) => `${source.type === 'whole' || source.type === 'half' ? source.type : 'filled'}${source.dots ?? 0}`;

/**
 * Two voices struck together a step apart, or on one line as different kinds of note, would
 * be drawn on top of each other. The voice with stems down moves one head to the right.
 * @param {ScoreMeasure} measure
 * @returns {Map<ScoreEvent, number>}
 */
export function voiceNudges(measure) {
  const nudges = new Map();
  for (const events of noteColumns(measure)) {
    const placed = events.map(event => ({ event, heads: event.heads.map(h => ({ step: staffStep(h.pitch, measure.clefs[event.staff]), alter: h.pitch.alter })) }));
    const up = placed.filter(p => p.event.voice % 2 === 0), down = placed.filter(p => p.event.voice % 2 === 1);
    for (const low of down) {
      const clash = up.some(high => high.heads.some(a => low.heads.some(b => Math.abs(a.step - b.step) === 1 ||
        (a.step === b.step && (a.alter !== b.alter || headShape(high.event) !== headShape(low.event))))));
      if (clash) nudges.set(low.event, HEAD_WIDTH);
    }
  }
  return nudges;
}

/**
 * How many places to the left each accidental goes, so that those struck together stay apart.
 * @param {ScoreMeasure} measure
 * @param {Map<string, Accidental>} accidentals
 * @returns {Map<string, number>}
 */
export function accidentalColumns(measure, accidentals) {
  const result = new Map();
  for (const events of noteColumns(measure)) {
    const marked = events.flatMap(event => event.heads.filter(h => accidentals.has(headKey(event, h)))
      .map(h => ({ key: headKey(event, h), step: staffStep(h.pitch, measure.clefs[event.staff]) }))).sort((a, b) => b.step - a.step);
    let previous = Infinity, column = 0;
    for (const { key, step } of marked) {
      column = previous - step < 6 ? column + 1 : 0;
      previous = step;
      result.set(key, column);
    }
  }
  return result;
}

/** Stem direction and length for heads at these steps. @param {number[]} steps @param {ScoreEvent} event */
export function stemFor(steps, event) {
  const high = Math.max(...steps), low = Math.min(...steps);
  const down = event.voicesOnStaff > 1 ? event.voice % 2 === 1 : high + low >= 8;
  const tail = down ? low : high;
  return { down, length: SPACE * Math.max(tail === 4 ? 3.08 : 3.35, Math.abs(tail - 4) / 2) };
}

/** The shortest stem in a beamed group. @param {ScoreEvent[]} group */
export const beamRoom = group => SPACE * (2.7 + 0.7 * (Math.max(...group.map(beamCount)) - 1));

/**
 * Notes under one beam all have stems that meet it, however long that makes them. `tip` is
 * the beam's furthest point, measured up from the bottom line.
 * @param {ScoreMeasure} measure
 * @returns {Map<ScoreEvent, {group: ScoreEvent[], down: boolean, tip: number}>}
 */
function beamStems(measure) {
  return new Map(beamGroups(measure).flatMap(group => {
    const steps = group.flatMap(e => e.heads.map(h => staffStep(h.pitch, measure.clefs[e.staff])));
    const { down } = stemFor(steps, group[0]), room = beamRoom(group);
    const stem = { group, down, tip: down ? Math.min(...steps) * SPACE / 2 - room : Math.max(...steps) * SPACE / 2 + room };
    return group.map(event => /** @type {const} */ ([event, stem]));
  }));
}

/** How far an event reaches above the top line and below the bottom line. */
function reach(event, clef, beam) {
  if (!event.heads.length) return { above: 0, below: 0 };
  const steps = event.heads.map(h => staffStep(h.pitch, clef));
  const high = Math.max(...steps) * SPACE / 2, low = Math.min(...steps) * SPACE / 2;
  const { down, length } = stemFor(steps, event);
  const stem = beam ?? { down, tip: down ? low - length : high + length };
  const stemmed = event.source.type !== 'whole';
  return {
    above: Math.max(0, (stemmed && !stem.down ? Math.max(high + 6, stem.tip) : high + 6) - STAFF),
    below: Math.max(0, -(stemmed && stem.down ? Math.min(low - 6, stem.tip) : low - 6)),
  };
}

// Simultaneous voices share one stack of finger numbers, above both stems.
// Measure the same stack we draw, including personal choices and tied notes.
/** @param {ScoreMeasure} measure @param {Map<number,number>|null} [fingering] */
export function fingerColumns(measure, fingering) {
  const columns = new Map(), beams = beamStems(measure);
  for (const event of measure.events) {
    if (event.source.hidden || !event.heads.length) continue;
    const { staff, tick, hand } = event;
    const id = staff + tick;
    if (!columns.has(id)) columns.set(id, { staff, tick, lift: 6, marks: [] });
    const column = columns.get(id);
    column.lift = Math.max(column.lift, reach(event, measure.clefs[staff], beams.get(event)).above + 4);
    for (const head of event.heads) {
      const finger = fingering?.get(head.noteId) ?? head.finger;
      if (finger && !head.continued) column.marks.push({ head, hand, finger });
    }
  }
  return [...columns.values()].filter(column => column.marks.length);
}

/**
 * Where each triplet's number goes. A beam that joins the whole group carries it. Otherwise it
 * gets a bracket, clear of the stems, rests and finger numbers. `lift` is how far its baseline
 * is above the top line, or below the bottom line for the lower of two voices.
 * @param {ScoreMeasure} measure @param {Map<number,number>|null} [fingering]
 * @returns {{first: ScoreEvent, last: ScoreEvent, beamed: boolean, below: boolean, lift: number, fingers: number}[]}
 */
export function tupletMarks(measure, fingering) {
  const beams = beamStems(measure);
  const stacks = fingerColumns(measure, fingering);
  return tupletGroups(measure).flatMap(events => {
    const shown = events.filter(e => !e.source.hidden);
    if (!shown.length) return [];
    const first = shown[0], last = shown[shown.length - 1], { staff, voicesOnStaff, voice } = first;
    const clef = measure.clefs[staff], beam = beams.get(first);
    const beamed = !!beam && events.every(e => beams.get(e) === beam);
    const below = beamed ? beam.down : voicesOnStaff > 1 && voice % 2 === 1;
    const side = below ? 'below' : 'above';
    // A rest beside another voice is moved out of the way, past the edge of the staff.
    const taken = Math.max(...shown.map(e => (e.heads.length ? reach(e, clef, beams.get(e))[side] : voicesOnStaff > 1 ? 18 : 0)));
    const fingers = below ? 0 : Math.max(0, ...stacks.filter(s => s.staff === staff && s.tick >= first.tick && s.tick <= last.tick)
      .map(s => s.lift + s.marks.length * 14));
    return [{ first, last, beamed, below, fingers, lift: below ? taken + 18 : Math.max(taken + 8, fingers + 2) }];
  });
}

/** @param {number} quarters */
const stretch = quarters => quarters ** 0.62;

/**
 * @param {Score} score
 * @param {number} quarter Width of a quarter note
 * @param {Map<number,number>|null} [fingering]
 * @returns {Layout}
 */
export function layoutScore(score, quarter, fingering) {
  const vertical = layoutRows(score, fingering);
  let x = 0;
  const measures = score.measures.map(measure => {
    const box = layoutMeasure(measure, quarter);
    box.x = x;
    x += box.width;
    return box;
  });
  const width = x;

  /** Every column in the piece, then the end. */
  const points = measures.flatMap(box => box.columns.map(c => ({ tick: c.tick, x: box.x + c.x })));
  points.push({ tick: score.ticks, x: width });

  /** @param {'tick'|'x'} from @param {'tick'|'x'} to @param {number} value */
  const interpolate = (from, to, value) => {
    let low = 0, high = points.length - 2;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (points[middle][from] <= value) low = middle; else high = middle - 1;
    }
    const a = points[low], b = points[low + 1];
    const t = Math.max(0, Math.min(1, (value - a[from]) / (b[from] - a[from])));
    return a[to] + (b[to] - a[to]) * t;
  };

  return {
    ...vertical, width, measures,
    xAt: tick => interpolate('tick', 'x', tick),
    tickAtX: position => interpolate('x', 'tick', position),
  };
}

/** @param {Score} score */
function layoutRows(score, fingering) {
  const rows = { upper: 1, lower: 1 };
  const below = { upper: 15, lower: 15 };
  let above = 0;
  const overlaps = [0];
  for (const measure of score.measures) {
    const counts = new Map(), beams = beamStems(measure);
    let ascent = 0;
    for (const column of fingerColumns(measure, fingering)) {
      const height = column.lift + column.marks.length * 14;
      if (column.staff === 'upper') above = Math.max(above, height);
      else ascent = Math.max(ascent, height);
    }
    for (const event of measure.events) {
      const extent = reach(event, measure.clefs[event.staff], beams.get(event));
      below[event.staff] = Math.max(below[event.staff], extent.below);
      if (event.staff === 'upper') above = Math.max(above, extent.above); else ascent = Math.max(ascent, extent.above);
      const slot = `${event.staff}${event.tick}`;
      const count = (counts.get(slot) ?? 0) + event.heads.filter(h => !h.continued).length;
      counts.set(slot, count);
      rows[event.staff] = Math.max(rows[event.staff], count);
    }
    for (const { first, below: under, lift } of tupletMarks(measure, fingering)) {
      if (under) below[first.staff] = Math.max(below[first.staff], lift - 4);
      else if (first.staff === 'upper') above = Math.max(above, lift + 12);
      else ascent = Math.max(ascent, lift + 12);
    }
    const upperPlays = measure.events.some(e => e.staff === 'upper' && e.heads.length);
    overlaps.push(ascent + 6, upperPlays ? -1 - ascent : 0);
  }
  const upperNames = below.upper + 18 + (rows.upper - 1) * LABEL_ROW + 5;
  const gap = Math.max(MIN_GAP, ...overlaps.map(v => (v < 0 ? upperNames - v - 1 : v)));
  // Leave room over the staff for measure numbers when notes climb above it.
  const upper = TOP_LINE + Math.max(0, above - 14);
  const lower = upper + STAFF + gap;
  const labels = { upper: upper + STAFF + below.upper + 18, lower: lower + STAFF + below.lower + 18 };
  const pedals = score.measures.some(m => m.directions.some(d => d.kind === 'pedal' && !d.hidden));
  return { top: { upper, lower }, labels, height: Math.ceil(labels.lower + (rows.lower - 1) * LABEL_ROW + (pedals ? 30 : 12)) };
}

/** @param {ScoreMeasure} measure @param {number} quarter @returns {MeasureBox} */
function layoutMeasure(measure, quarter) {
  const accidentals = accidentalsIn(measure), places = accidentalColumns(measure, accidentals), nudges = voiceNudges(measure);
  const shown = measure.events.filter(e => e.source.type !== 'measure' && !e.source.hidden);
  const ticks = [...new Set(shown.map(e => e.tick))].sort((a, b) => a - b);
  const end = measure.tick + measure.ticks;
  const at = tick => shown.filter(e => e.tick === tick);
  /** Room for the accidentals in front of a column. */
  const signRoom = (tick, one) => {
    const used = at(tick).flatMap(e => e.heads.map(h => places.get(headKey(e, h)) ?? -1));
    return Math.max(-1, ...used) < 0 ? 0 : one + Math.max(...used) * 12;
  };

  /** @type {MeasureBox['signs']} */
  const signs = { clefs: null, key: null, time: null };
  let lead = LEAD;
  if (measure.newClefs.length) { signs.clefs = 8; lead += 26; }
  if (measure.previousKey !== null) { signs.key = lead - 14; lead += 12 * Math.max(Math.abs(measure.key), Math.abs(measure.previousKey)) + 6; }
  if (measure.newTime) { signs.time = lead; lead += 34; }

  if (!ticks.length) {
    const width = lead + quarter * 2;
    return { x: 0, width, signs, columns: [{ tick: measure.tick, x: lead }] };
  }
  let x = lead + signRoom(ticks[0], 8);
  const columns = ticks.map((tick, i) => {
    const column = { tick, x };
    const next = ticks[i + 1] ?? end;
    const gap = Math.max(MIN_COLUMN + signRoom(next, 14) + Math.max(0, ...at(tick).map(e => nudges.get(e) ?? 0)), quarter * stretch((next - tick) / TPQ));
    x += i === ticks.length - 1 ? Math.max(20, gap - LEAD) : gap;
    return column;
  });
  return { x: 0, width: x, signs, columns };
}

/**
 * Groups of short notes joined by a beam: consecutive, in one voice, within one beat.
 * @param {ScoreMeasure} measure
 * @returns {ScoreEvent[][]}
 */
export function beamGroups(measure) {
  const [beats, unit] = measure.time;
  const span = unit === 8 && beats % 3 === 0 ? TPQ * 1.5 : TPQ;
  const groups = [];
  const voices = new Map();
  for (const event of measure.events) {
    const id = `${event.staff}${event.voice}`;
    const open = voices.get(id);
    const beat = Math.floor((event.tick - measure.tick) / span);
    if (!event.heads.length || beamCount(event) === 0) { voices.delete(id); continue; }
    if (open?.beat === beat) { open.events.push(event); continue; }
    const group = { beat, events: [event] };
    voices.set(id, group);
    groups.push(group);
  }
  return groups.map(g => g.events).filter(g => g.length > 1);
}

/** Whether a length is one plain or dotted note. @param {number} ticks @param {number} slack */
const isPlain = (ticks, slack) => Object.values(NOTE_TYPES).some(quarters => [1, 1.5].some(dot => Math.abs(quarters * TPQ * dot - ticks) <= slack));

/**
 * Triplets and the like, to be numbered: notes in one voice until the group is complete.
 * @param {ScoreMeasure} measure
 * @returns {ScoreEvent[][]}
 */
export function tupletGroups(measure) {
  const groups = [];
  const voices = new Map();
  for (const event of measure.events) {
    const id = `${event.staff}${event.voice}`;
    const { tuplet } = event.source;
    if (!tuplet) { voices.delete(id); continue; }
    let open = voices.get(id);
    if (String(open?.tuplet) !== String(tuplet)) {
      open = { events: [], tuplet, shortest: Infinity, filled: 0 };
      voices.set(id, open);
      groups.push(open);
    }
    open.events.push(event);
    open.filled += event.ticks;
    open.shortest = Math.min(open.shortest, event.ticks);
    // Complete once it holds enough of its shortest note to add up to an ordinary length.
    if (open.filled >= open.shortest * tuplet[0] - tuplet[0] && isPlain(open.filled, tuplet[0])) voices.delete(id);
  }
  return groups.map(g => g.events);
}

/**
 * The measure whose clefs and key apply at a place on the page. Changes printed in the
 * music take over once they have scrolled past.
 * @param {Layout} layout
 * @param {number} x
 */
export function signatureAt(layout, x) {
  let low = 0, high = layout.measures.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    const box = layout.measures[middle];
    const changes = box.signs.clefs !== null || box.signs.key !== null;
    if (box.x + (changes ? box.columns[0].x - 12 : 0) <= x) low = middle; else high = middle - 1;
  }
  return low;
}

/** Beams or flags a note carries. @param {ScoreEvent} event */
export const beamCount = event => ({ eighth: 1, '16th': 2, '32nd': 3, '64th': 4 })[event.source.type] ?? 0;
