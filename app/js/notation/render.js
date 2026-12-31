// Draws a measure from the layout as SVG. Shapes that the bundled music font subset does
// not include (sharps, flags, rests) are drawn here in the same weight.

import { svg } from '../ui/dom.js';
import { TPQ } from '../music/song.js';
import { midiOf, pitchLabel, pitchWords } from '../music/pitch.js';
import { glyphs } from './glyphs.js';
import { SPACE, HEAD_WIDTH, staffStep, stemFor, headKey, accidentalsIn, accidentalColumns, voiceNudges, beamGroups, beamRoom, tupletMarks, beamCount, fingerColumns } from './layout.js';

/** @typedef {import('./layout.js').Layout} Layout @typedef {import('../music/song.js').Score} Score */

const STAFF = 4 * SPACE;
const STEM_X = 7.18;
const BEAM = 5.4;
const STAFF_INK = '#303b4f';
const KEY_STEPS = { sharp: [8, 5, 9, 6, 3, 7, 4], flat: [4, 7, 3, 6, 2, 5, 1] };
const TEXT_FONT = 'Georgia, "Times New Roman", serif';
const QUARTER_REST = 'M-3.4-17.5C-.6-13.6 2.4-10.2 5.4-7.2 2.6-4 1.4-2.2 1.6.2 1.8 2.4 3.8 4.8 6.4 8.2L5.6 9C2 7.2-1.4 7-1.8 9.8-2.1 12 .3 14.4 2.4 16.4L1.8 17.2C-2.6 14.8-6.3 11.6-5.9 8.2-5.6 5.4-2.6 4.6.4 5.4L-5.6-2.6C-2.8-5.6-1.3-7.4-1.4-10-1.5-12.4-2.8-14.8-4.2-16.8Z';
const FLAG = 'M0 0C1.4 8.2 4.2 11.2 7.4 15.2 11.4 20.2 12 26.4 7.6 34.2 9.4 26.6 8.2 22 4.6 18.4 3 16.8 1.4 15.8 0 15.2Z';

const line = (x1, y1, x2, y2, width, stroke = 'currentColor') =>
  svg('path', { d: `M${x1} ${y1}L${x2} ${y2}`, fill: 'none', stroke, 'stroke-width': width });
const glyph = (name, x, y, scale, scaleY = scale) =>
  svg('path', { d: glyphs[name], fill: 'currentColor', transform: `translate(${x} ${y}) scale(${scale} ${-scaleY})` });

/** @param {Layout} layout */
function staves(layout, left, right) {
  return Object.values(layout.top).flatMap(top => [0, 1, 2, 3, 4].map(i => line(left, top + i * SPACE, right, top + i * SPACE, 1.13, STAFF_INK)));
}

function accidental(kind, x, y) {
  if (kind === 'natural') return [glyph('natural', x - 5, y + 4.2, 0.039, 0.043)];
  if (kind === 'flat') return [glyph('flat', x - 5, y + 5, 0.044, 0.05)];
  if (kind === 'double-flat') return [glyph('flat', x - 11, y + 5, 0.04, 0.05), glyph('flat', x - 3, y + 5, 0.04, 0.05)];
  if (kind === 'double-sharp') return [line(x - 4, y - 4, x + 4, y + 4, 2.4), line(x - 4, y + 4, x + 4, y - 4, 2.4)];
  return [
    line(x - 2.1, y - 15.5, x - 2.1, y + 17, 1.35), line(x + 2.5, y - 17, x + 2.5, y + 15.5, 1.35),
    line(x - 5.4, y - 3.4, x + 5.8, y - 7, 3.6), line(x - 5.4, y + 7, x + 5.8, y + 3.4, 3.6),
  ];
}

/** @param {number} fifths @param {number} count How many signs to print */
function keySignature(layout, clefs, fifths, x, kind = fifths > 0 ? 'sharp' : 'flat', count = Math.abs(fifths)) {
  const steps = KEY_STEPS[kind === 'natural' ? (fifths > 0 ? 'sharp' : 'flat') : kind].slice(0, count);
  return Object.entries(layout.top).flatMap(([staff, top]) => steps.flatMap((step, i) => {
    const y = top + STAFF - (step - (clefs[staff] === 'bass' ? 2 : 0)) * SPACE / 2;
    return accidental(kind, x + 5 + i * 12, y);
  }));
}

function clef(layout, staff, name, x, scale = 1) {
  const top = layout.top[staff];
  return name === 'treble'
    ? glyph('treble', x, top + STAFF - (1 - scale) * SPACE, 0.0503 * scale)
    : glyph('bass', x, top + SPACE + 644 * 0.055 * scale, 0.055 * scale);
}

/**
 * The fixed panel at the left: brace, hands, clefs and key.
 * @param {Layout} layout
 * @param {import('../music/song.js').ScoreMeasure} measure The measure whose signs apply
 */
export function renderSignature(layout, measure) {
  const { upper, lower } = layout.top;
  const bottom = lower + STAFF;
  const width = 74 + Math.abs(measure.key) * 12;
  const node = svg('svg', { viewBox: `0 0 ${width} ${layout.height}`, 'aria-hidden': 'true' },
    ...staves(layout, 21, width + 1),
    line(21, upper, 21, bottom, 1.55),
    glyph('brace', -5, bottom, 0.104, (bottom - upper) / 1000),
    clef(layout, 'upper', measure.clefs.upper, 26),
    clef(layout, 'lower', measure.clefs.lower, 25),
    ...keySignature(layout, measure.clefs, measure.key, 62),
  );
  return { node, width };
}

/**
 * @param {Score} score
 * @param {Layout} layout
 * @param {number} index
 * @param {Map<number,number>|null} [fingering]
 */
export function renderMeasure(score, layout, index, fingering) {
  const measure = score.measures[index];
  const box = layout.measures[index];
  const { width, signs } = box;
  const bottom = layout.top.lower + STAFF;
  const xOf = tick => layout.xAt(tick) - box.x;
  const last = index === score.measures.length - 1;

  const node = svg('svg', { viewBox: `0 0 ${width} ${layout.height}`, role: 'img', 'aria-label': describe(measure, fingering) },
    ...staves(layout, -0.6, width + (last ? 0 : 0.6)),
    ...(last
      ? [line(width - 7, layout.top.upper, width - 7, bottom, 1.55), line(width - 2, layout.top.upper, width - 2, bottom, 4)]
      : [line(width - 0.8, layout.top.upper, width - 0.8, bottom, 1.55)]),
    svg('text', { class: 'measureNo', x: 9, y: 22 }, measure.number),
  );

  if (signs.clefs !== null) for (const staff of measure.newClefs) node.append(clef(layout, staff, measure.clefs[staff], signs.clefs, 0.8));
  if (signs.key !== null) {
    if (measure.key) node.append(...keySignature(layout, measure.clefs, measure.key, signs.key));
    else node.append(...keySignature(layout, measure.clefs, measure.previousKey, signs.key, 'natural'));
  }
  if (signs.time !== null) node.append(...timeSignature(layout, measure.time, signs.time));

  const accidentals = accidentalsIn(measure), columns = accidentalColumns(measure, accidentals), nudges = voiceNudges(measure);
  const beams = new Map();
  for (const group of beamGroups(measure)) {
    const plan = planBeam(group, measure, layout, xOf, nudges);
    group.forEach((event, i) => beams.set(event, { ...plan, index: i }));
  }
  for (const mark of tupletMarks(measure, fingering)) node.append(...renderTuplet(mark, layout, xOf, beams.get(mark.first)));
  for (const event of measure.events) {
    if (event.source.hidden) continue;
    node.append(...(event.heads.length
      ? renderChord(event, measure, layout, xOf(event.tick), nudges.get(event) ?? 0, accidentals, columns, beams.get(event))
      : [renderRest(event, layout, event.source.type === 'measure' ? (width + (signs.time ?? 0) + (signs.time ? 20 : 0)) / 2 : xOf(event.tick))]));
  }
  node.append(...renderTies(score, layout, index), ...renderNames(measure, layout, xOf), ...renderDirections(measure, layout, xOf));
  for (const { staff, tick, lift, marks } of fingerColumns(measure, fingering)) {
    marks.sort((a, b) => midiOf(a.head.pitch) - midiOf(b.head.pitch));
    marks.forEach(({ head, hand, finger }, i) => node.append(svg('text', {
      class: 'finger ' + hand, x: xOf(tick), y: layout.top[staff] - lift - i * 14,
      'data-note': head.noteId, 'text-anchor': 'middle',
    }, String(finger))));
  }
  return node;
}

function timeSignature(layout, time, x) {
  return Object.values(layout.top).flatMap(top => time.map((number, i) =>
    svg('text', { x, y: top + SPACE * 2 * (i + 1) - 0.4, 'text-anchor': 'middle', 'font-family': '"Times New Roman", Times, serif', 'font-size': 37, 'font-weight': 700, fill: 'currentColor' }, String(number))));
}

function renderChord(event, measure, layout, column, nudge, accidentals, columns, beam) {
  const x = column + nudge;
  const type = event.source.type;
  const base = layout.top[event.staff] + STAFF;
  const yOf = step => base - step * SPACE / 2;
  const heads = event.heads.map(head => ({ head, step: staffStep(head.pitch, measure.clefs[event.staff]), shift: 0 })).sort((a, b) => a.step - b.step);
  const steps = heads.map(h => h.step);
  const stem = beam ?? stemFor(steps, event);
  const dir = stem.down ? 1 : -1;
  const stemX = x - dir * STEM_X;

  // Notes a step apart, or on the same line, sit on opposite sides of the stem.
  const order = stem.down ? [...heads].reverse() : heads;
  order.forEach((h, i) => { if (i && Math.abs(h.step - order[i - 1].step) <= 1 && !order[i - 1].shift) h.shift = -dir * HEAD_WIDTH; });

  const ink = [];
  const ledgers = new Set();
  for (const { step, shift } of heads) {
    for (let s = -2; s >= step; s -= 2) ledgers.add(`${s} ${shift}`);
    for (let s = 10; s <= step; s += 2) ledgers.add(`${s} ${shift}`);
  }
  for (const entry of ledgers) {
    const [s, shift] = entry.split(' ').map(Number);
    ink.push(line(x + shift - 12.2, yOf(s), x + shift + 12.2, yOf(s), 1.85));
  }

  if (type !== 'whole') {
    const near = stem.down ? steps.at(-1) : steps[0];
    const far = stem.down ? steps[0] : steps.at(-1);
    const tip = beam ? beam.tipAt(stemX) : yOf(far) + dir * stem.length;
    ink.push(line(stemX, yOf(near) + dir * 1.6, stemX, tip, 1.8));
    if (beam) ink.push(...renderBeams(beam));
    else for (let i = 0; i < beamCount(event); i++) ink.push(svg('path', { d: FLAG, fill: 'currentColor', transform: `translate(${stemX} ${tip + i * -dir * 9}) scale(1 ${-dir})` }));
  }

  const parts = heads.map(({ head, step, shift }) => svg('g', { class: `head ${event.hand}`, 'data-note': head.noteId }, noteHead(type, x + shift, yOf(step))));
  const leftmost = Math.min(0, ...heads.map(h => h.shift));
  for (const { head, step, shift } of heads) {
    const key = headKey(event, head), kind = accidentals.get(key);
    const y = yOf(step);
    if (kind) ink.push(...accidental(kind, column - 21 - columns.get(key) * 12 + leftmost, y));
    for (let d = 0; d < (event.source.dots ?? 0); d++) ink.push(svg('circle', { cx: x + 15 + d * 6 + Math.max(0, shift), cy: step % 2 ? y : y - SPACE / 2, r: 2.1, fill: 'currentColor' }));
  }
  return [svg('g', { class: `ink ${event.hand}`, 'data-notes': event.heads.map(h => h.noteId).join(' ') }, ...ink), ...parts];
}

function noteHead(type, x, y) {
  const at = { cx: x, cy: y };
  if (type === 'whole') {
    return svg('path', { 'fill-rule': 'evenodd', fill: 'currentColor', transform: `translate(${x} ${y})`, d: 'M-10.6 0A10.6 6.2 0 1 0 10.6 0A10.6 6.2 0 1 0-10.6 0ZM-3.4-3.9C.6-6.6 5.2-1.4 3.8 2.6 2.6 6.2-2.2 4.8-4 1.4-5.2-1-5-2.9-3.4-3.9Z' });
  }
  if (type === 'half') {
    return svg('ellipse', { ...at, rx: 7.6, ry: 4.7, transform: `rotate(-24 ${x} ${y})`, fill: '#fff', stroke: 'currentColor', 'stroke-width': 2.5 });
  }
  return svg('ellipse', { ...at, rx: 8.62, ry: 5.93, transform: `rotate(-23 ${x} ${y})`, fill: 'currentColor' });
}

/** One straight beam for a group, sloped with the notes and clear of every head. */
function planBeam(group, measure, layout, xOf, nudges) {
  const staff = group[0].staff;
  const base = layout.top[staff] + STAFF;
  const all = group.map(event => event.heads.map(h => staffStep(h.pitch, measure.clefs[staff])));
  const extremes = all.flat();
  const down = group[0].voicesOnStaff > 1 ? group[0].voice % 2 === 1 : Math.max(...extremes) + Math.min(...extremes) >= 8;
  const dir = down ? 1 : -1;
  const xs = group.map(event => xOf(event.tick) + (nudges.get(event) ?? 0) - dir * STEM_X);
  const ends = all.map(steps => base - (down ? Math.min(...steps) : Math.max(...steps)) * SPACE / 2);
  const run = xs.at(-1) - xs[0];
  const slope = Math.max(-SPACE * 0.8, Math.min(SPACE * 0.8, (ends.at(-1) - ends[0]) * 0.5)) / run;
  const room = beamRoom(group);
  const offsets = ends.map((y, i) => y + dir * room - slope * (xs[i] - xs[0]));
  const start = down ? Math.max(...offsets, base - STAFF / 2) : Math.min(...offsets, base - STAFF / 2);
  return { down, length: room, group, xs, tipAt: x => start + slope * (x - xs[0]) };
}

function renderBeams({ group, xs, tipAt, down, index }) {
  const inward = down ? -1 : 1;
  const bars = [];
  for (let level = 1; level <= beamCount(group[index]); level++) {
    const next = group[index + 1], previous = group[index - 1];
    let to = null;
    if (next && beamCount(next) >= level) to = xs[index + 1];
    else if (!previous || beamCount(previous) < level) to = xs[index] + (next ? 9 : -9);
    if (to === null) continue;
    const offset = inward * (level - 1) * 8;
    const from = xs[index], thick = inward * BEAM;
    bars.push(svg('path', { fill: 'currentColor', d: `M${from} ${tipAt(from) + offset}L${to} ${tipAt(to) + offset}V${tipAt(to) + offset + thick}L${from} ${tipAt(from) + offset + thick}Z` }));
  }
  return bars;
}

function renderTuplet({ first, last, beamed, below, lift, fingers }, layout, xOf, beam) {
  const left = xOf(first.tick), right = xOf(last.tick), x = (left + right) / 2;
  const top = layout.top[first.staff];
  let y = below ? top + STAFF + lift : top - lift;
  if (beamed) y = below ? beam.tipAt(x) + 16 : Math.min(beam.tipAt(x) - 6, fingers ? top - fingers - 2 : Infinity);
  const parts = [svg('text', { class: 'tuplet', x, y, 'text-anchor': 'middle', 'font-family': TEXT_FONT, 'font-size': 14, 'font-style': 'italic', 'font-weight': 700, fill: 'currentColor' }, String(first.source.tuplet[0]))];
  if (!beamed && right > left) {
    const level = y - 5, hook = level + (below ? -6 : 6);
    parts.push(svg('path', { class: 'tuplet', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2,
      d: `M${left - 9} ${hook}V${level}H${x - 9}M${x + 9} ${level}H${right + 9}V${hook}` }));
  }
  return parts;
}

function renderRest(event, layout, x) {
  const top = layout.top[event.staff];
  const crowded = event.voicesOnStaff > 1 ? (event.voice % 2 ? SPACE * 2 : -SPACE * 2) : 0;
  const middle = top + SPACE * 2 + crowded;
  const { type, dots = 0 } = event.source;
  const parts = [];
  if (type === 'measure' || type === 'whole') parts.push(svg('rect', { x: x - 9, y: top + SPACE + crowded, width: 18, height: 6.3, fill: 'currentColor' }));
  else if (type === 'half') parts.push(svg('rect', { x: x - 9, y: middle - 6.3, width: 18, height: 6.3, fill: 'currentColor' }));
  else if (type === 'quarter') parts.push(svg('path', { d: QUARTER_REST, fill: 'currentColor', transform: `translate(${x} ${middle})` }));
  else {
    const hooks = beamCount(event);
    parts.push(line(x + 5.6, middle - 8, x - 0.4 - hooks * 0.8, middle + 4 + hooks * 7.5, 1.7));
    for (let i = 0; i < hooks; i++) {
      const y = middle - 6 + i * SPACE * 0.8, left = x - 4 - i * 2.4;
      parts.push(svg('circle', { cx: left, cy: y, r: 2.7, fill: 'currentColor' }),
        svg('path', { d: `M${left - 1.6} ${y + 1.8}Q${left + 5} ${y + 3.6} ${left + 9.3} ${y - 1.6}`, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6 }));
    }
  }
  for (let d = 0; d < dots; d++) parts.push(svg('circle', { cx: x + 13 + d * 6, cy: middle - SPACE / 2, r: 2.1, fill: 'currentColor' }));
  return svg('g', { class: 'rest' }, ...parts);
}

function renderTies(score, layout, index) {
  const measure = score.measures[index], box = layout.measures[index];
  const following = [...measure.events, ...(score.measures[index + 1]?.events ?? [])];
  const ties = [];
  for (const event of measure.events) {
    const steps = event.heads.map(h => staffStep(h.pitch, measure.clefs[event.staff]));
    for (const [i, head] of event.heads.entries()) {
      if (!head.tiedOn) continue;
      const next = following.find(e => e.tick === event.tick + event.ticks && e.heads.some(h => h.noteId === head.noteId));
      if (!next) continue;
      const over = event.heads.length > 1 ? steps[i] >= (Math.max(...steps) + Math.min(...steps)) / 2 : stemFor(steps, event).down;
      const bend = over ? -1 : 1;
      const y = layout.top[event.staff] + STAFF - steps[i] * SPACE / 2 + bend * 7;
      const x1 = layout.xAt(event.tick) - box.x + 7, x2 = layout.xAt(next.tick) - box.x - 7, mid = (x1 + x2) / 2;
      ties.push(svg('path', { class: 'tie', fill: 'currentColor', d: `M${x1} ${y}Q${mid} ${y + bend * 13} ${x2} ${y}Q${mid} ${y + bend * 9.4} ${x1} ${y}Z` }));
    }
  }
  return ties;
}

function renderNames(measure, layout, xOf) {
  const columns = new Map();
  for (const event of measure.events) {
    for (const head of event.heads) {
      if (head.continued) continue;
      const id = `${event.staff} ${event.tick}`;
      if (!columns.has(id)) columns.set(id, { event, heads: [] });
      columns.get(id).heads.push({ head, hand: event.hand });
    }
  }
  return [...columns.values()].flatMap(({ event, heads }) => heads
    .sort((a, b) => midiOf(b.head.pitch) - midiOf(a.head.pitch))
    .map(({ head, hand }, row) => svg('text', {
      class: `noteName ${hand}`, 'data-note': head.noteId, 'text-anchor': 'middle', x: xOf(event.tick), y: layout.labels[event.staff] + row * 16,
    }, pitchLabel(head.pitch))));
}

function renderDirections(measure, layout, xOf) {
  const between = (layout.top.upper + STAFF + layout.top.lower) / 2 + 7;
  return measure.directions.filter(d => !d.hidden).flatMap(d => {
    const x = xOf(d.tick);
    const text = (attributes, value) => svg('text', { 'font-family': TEXT_FONT, 'font-style': 'italic', fill: 'currentColor', ...attributes }, String(value));
    if (d.kind === 'dynamic') return [text({ class: 'dynamic', x: x - 17, y: between, 'text-anchor': 'end', 'font-size': 23, 'font-weight': 700 }, d.value)];
    if (d.kind === 'text') return [text({ x: d.tick === measure.tick ? 34 : x, y: 22, 'font-size': 18 }, d.value)];
    if (d.kind === 'tempo') return [text({ x: d.tick === measure.tick ? 34 : x, y: 22, 'font-size': 15, 'font-style': 'normal' }, `♩ = ${d.value}`)];
    if (d.kind === 'pedal') return [text({ x: x - 8, y: layout.height - 5, 'font-size': 15 }, d.value === 'up' ? '✱' : 'Ped.')];
    return [];
  });
}

/** What a screen reader says for a measure. */
function describe(measure, fingering) {
  const name = head => {
    const finger = fingering?.get(head.noteId) ?? head.finger;
    return pitchWords(head.pitch) + (finger ? ' finger ' + finger : '');
  };
  const hands = ['right', 'left'].map(hand => {
    const names = measure.events.filter(e => e.hand === hand && e.heads.some(h => !h.continued))
      .sort((a, b) => a.tick - b.tick)
      .map(e => `beat ${Number(((e.tick - measure.tick) / (TPQ * 4 / measure.time[1]) + 1).toFixed(2))} ${e.heads.filter(h => !h.continued).map(name).join(' and ')}`);
    return names.length ? `${hand} hand: ${names.join(', ')}.` : '';
  }).filter(Boolean);
  return `Measure ${measure.number}. ${hands.join(' ') || 'Rest.'}`;
}
