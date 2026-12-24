// MusicXML to Song. Reads partwise scores: notes, chords, voices, ties, tuplets, keys,
// times, clefs, tempo, dynamics, pedal and fingering. Anything left out is reported.

import { TPQ, NOTE_TYPES, eventTicks, timeTicks } from './song.js';
import { spellLength } from './rhythm.js';

const ALTER = { '-2': 'bb', '-1': 'b', 0: '', 1: '#', 2: '##' };
const DYNAMICS = ['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff'];

/** @param {Element|Document} node @param {string} name @returns {Element[]} */
const children = (node, name) => [...node.childNodes].filter(c => c.nodeName === name).map(c => /** @type {Element} */ (c));
const child = (node, ...path) => path.reduce((at, name) => (at ? children(at, name)[0] : undefined), node);
const textOf = (node, ...path) => child(node, ...path)?.textContent?.trim();
const numberOf = (node, ...path) => { const t = textOf(node, ...path); return t === undefined || t === '' ? undefined : Number(t); };

/**
 * @param {string} xml
 * @param {string} name Used if the file has no title
 * @param {{parseFromString(text: string, type: any): any}} parser
 * @returns {import('./import.js').Imported}
 */
export function songFromMusicXml(xml, name, parser) {
  return songFromPartwise(musicXmlRoot(xml, parser), name);
}

/** @param {string} xml @param {{parseFromString(text: string, type: any): any}} parser
 * @returns {Element} */
export function musicXmlRoot(xml, parser) {
  // The document type only points at a web address. Leave it out so nothing tries to use it.
  const document = parser.parseFromString(xml.replace(/^\uFEFF/, '').replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/, ''), 'application/xml');
  const root = document.documentElement;
  if (root?.nodeName === 'score-timewise') throw new Error('This is a “timewise” MusicXML file. Export it again as “partwise”.');
  if (root?.nodeName !== 'score-partwise') throw new Error('This MusicXML file could not be read.');
  return root;
}

/** @param {Element} root @param {string} name @returns {import('./import.js').Imported} */
export function songFromPartwise(root, name) {
  const warnings = new Set();
  const parts = children(root, 'part');
  if (!parts.length) throw new Error('This score has no parts.');
  const staffCount = part => Math.max(1, ...children(part, 'measure').flatMap(m => children(m, 'attributes')).map(a => numberOf(a, 'staves') ?? 1));
  const piano = parts.find(p => staffCount(p) >= 2);
  // A piano part has two staves. Some programs write the hands as two parts instead.
  const chosen = piano ? [piano] : parts.slice(0, 2);
  if (parts.length > chosen.length) warnings.add('This score has several instruments. Only the piano part was opened.');

  const readings = chosen.map((part, i) => readPart(part, i, chosen.length > 1, warnings));
  const count = Math.max(...readings.map(r => r.length));
  /** @type {import('./song.js').SongMeasure[]} */
  const measures = [];
  let time = /** @type {[number, number]} */ ([4, 4]);
  let bpm;
  for (let i = 0; i < count; i++) {
    const [first, ...rest] = readings.map(r => r[i]).filter(Boolean);
    const { length, implicit, ...measure } = first;
    let longest = length;
    for (const other of rest) {
      longest = Math.max(longest, other.length);
      measure.voices = [...measure.voices, ...other.voices];
      measure.directions = [...(measure.directions ?? []), ...(other.directions ?? [])];
      if (other.clefs) measure.clefs = { ...measure.clefs, ...other.clefs };
    }
    time = measure.time ?? time;
    const full = timeTicks(time);
    const target = longest < full && longest > 0 && (implicit || i === 0 || i === count - 1) ? longest : full;
    if (target < full) measure.pickup = true;
    if (longest > full) throw new Error(`Measure ${measure.number} has more beats than its time signature allows.`);
    measure.voices = finishVoices(measure.voices, target, full);
    const tempo = measure.directions?.find(d => d.kind === 'tempo');
    if (i === 0 && tempo && !tempo.at) { bpm = Number(tempo.value); measure.directions = measure.directions.filter(d => d !== tempo); }
    if (!measure.directions?.length) delete measure.directions;
    measures.push(measure);
  }

  const title = textOf(root, 'work', 'work-title') || textOf(root, 'movement-title') || credit(root, 'title') || name;
  const creators = child(root, 'identification') ? children(child(root, 'identification'), 'creator') : [];
  const composer = creators.find(c => c.getAttribute('type') === 'composer')?.textContent?.trim();
  return {
    song: {
      format: 'piano-practice/song', version: 1, id: `file:${name}`, title, ...(composer && { composer }),
      about: 'Opened from a MusicXML file.', tempo: { bpm: bpm ?? 90 }, measures,
    },
    warnings: [...warnings],
  };
}

function credit(root, type) {
  return children(root, 'credit').find(c => textOf(c, 'credit-type') === type) && textOf(children(root, 'credit').find(c => textOf(c, 'credit-type') === type), 'credit-words');
}

/** @param {Element} part */
function readPart(part, partIndex, oneStaffEach, warnings) {
  let divisions = 1;
  const staffOf = number => /** @type {import('./song.js').Staff} */ ((oneStaffEach ? partIndex + 1 : number) >= 2 ? 'lower' : 'upper');
  return children(part, 'measure').map((element, index) => {
    /** @type {any} */
    const measure = { number: element.getAttribute('number') || String(index + 1), implicit: element.getAttribute('implicit') === 'yes', directions: [], length: 0 };
    /** @type {Map<string, {staff: import('./song.js').Staff, order: number, items: any[]}>} */
    const voices = new Map();
    const ticks = value => Math.round(value * TPQ / divisions);
    let at = 0, chordStart = 0, last = /** @type {any} */ (null);

    for (const node of /** @type {Element[]} */ ([...element.childNodes])) {
      if (node.nodeName === 'attributes') {
        divisions = numberOf(node, 'divisions') ?? divisions;
        const fifths = numberOf(node, 'key', 'fifths');
        if (fifths !== undefined) measure.key = fifths;
        if (child(node, 'time', 'beats')) {
          const beats = textOf(node, 'time', 'beats').split('+').reduce((sum, n) => sum + Number(n), 0);
          measure.time = [beats, numberOf(node, 'time', 'beat-type')];
        }
        for (const clef of children(node, 'clef')) {
          const sign = textOf(clef, 'sign');
          if (sign !== 'G' && sign !== 'F') { warnings.add('A clef other than treble or bass is shown as the nearest of those.'); }
          if (child(clef, 'clef-octave-change')) warnings.add('Octave clefs are not drawn.');
          if (at > 0 && at < measure.length) warnings.add('Clef changes in the middle of a measure are drawn at its start.');
          measure.clefs = { ...measure.clefs, [staffOf(Number(clef.getAttribute('number')) || 1)]: sign === 'F' ? 'bass' : 'treble' };
        }
      } else if (node.nodeName === 'backup') {
        at -= ticks(numberOf(node, 'duration'));
      } else if (node.nodeName === 'forward') {
        at += ticks(numberOf(node, 'duration'));
        measure.length = Math.max(measure.length, at);
      } else if (node.nodeName === 'note') {
        if (child(node, 'grace')) { warnings.add('Grace notes are left out.'); continue; }
        if (child(node, 'cue')) continue;
        const duration = ticks(numberOf(node, 'duration') ?? 0);
        const chord = Boolean(child(node, 'chord'));
        if (!chord) chordStart = at;
        const staff = staffOf(numberOf(node, 'staff') ?? 1);
        const note = readNote(node);
        const marks = child(node, 'notations');
        if (marks && ['slur', 'articulations', 'ornaments', 'arpeggiate', 'fermata'].some(name => child(marks, name))) warnings.add('Slurs, articulation and ornaments are not shown or played.');
        if (chord && last && note) {
          last.notes.push(note);
        } else {
          const id = `${staff} ${textOf(node, 'voice') ?? '1'}`;
          if (!voices.has(id)) voices.set(id, { staff, order: voices.size, items: [] });
          last = { at: chordStart, duration, written: readValue(node, duration), notes: note ? [note] : null, whole: child(node, 'rest')?.getAttribute('measure') === 'yes', hidden: node.getAttribute('print-object') === 'no' };
          if (duration > 0) voices.get(id).items.push(last);
          at += duration;
        }
        measure.length = Math.max(measure.length, at);
      } else if (node.nodeName === 'direction' || node.nodeName === 'sound') {
        const offset = at + ticks(numberOf(node, 'offset') ?? 0);
        measure.directions.push(...readDirection(node).map(d => ({ ...d, ...(offset > 0 && { at: offset / TPQ }) })));
      } else if (node.nodeName === 'barline' && (child(node, 'repeat') || child(node, 'ending'))) {
        warnings.add('Repeats are played once, straight through.');
      }
    }
    measure.voices = [...voices.values()];
    return measure;
  });
}

function readNote(node) {
  const pitch = child(node, 'pitch');
  if (!pitch) return null;
  const alter = Math.round(numberOf(pitch, 'alter') ?? 0);
  const ties = children(node, 'tie').map(t => t.getAttribute('type'));
  const tie = ties.includes('start') ? (ties.includes('stop') ? 'both' : 'start') : ties.includes('stop') ? 'stop' : undefined;
  const finger = numberOf(node, 'notations', 'technical', 'fingering');
  return { pitch: `${textOf(pitch, 'step')}${ALTER[alter] ?? ''}${textOf(pitch, 'octave')}`, ...(tie && { tie }), ...(finger >= 1 && finger <= 5 && { finger }) };
}

/** The written value, if it agrees with the length. */
function readValue(node, duration) {
  const type = textOf(node, 'type');
  if (!(type in NOTE_TYPES)) return null;
  const dots = children(node, 'dot').length;
  const actual = numberOf(node, 'time-modification', 'actual-notes'), normal = numberOf(node, 'time-modification', 'normal-notes');
  const value = { type, ...(dots && { dots }), ...(actual && normal && { tuplet: [actual, normal] }) };
  return Math.abs(eventTicks(/** @type {any} */ (value), 0) - duration) <= 2 ? value : null;
}

/** @returns {import('./song.js').SongDirection[]} */
function readDirection(node) {
  /** @type {import('./song.js').SongDirection[]} */
  const found = [];
  const tempo = Number((node.nodeName === 'sound' ? node : child(node, 'sound'))?.getAttribute('tempo'));
  if (tempo > 0) found.push({ kind: 'tempo', value: Math.round(tempo * 100) / 100 });
  for (const type of children(node, 'direction-type')) {
    const words = textOf(type, 'words');
    if (words) found.push({ kind: 'text', value: words });
    const dynamic = [...(child(type, 'dynamics')?.childNodes ?? [])].find(d => DYNAMICS.includes(d.nodeName));
    if (dynamic) found.push({ kind: 'dynamic', value: dynamic.nodeName });
    const pedal = child(type, 'pedal')?.getAttribute('type');
    const value = { start: 'down', stop: 'up', change: 'change' }[pedal];
    if (value) found.push({ kind: 'pedal', value });
  }
  return found;
}

/** Make every voice fill its measure exactly, and give each staff something to show. */
function finishVoices(voices, target, full) {
  const ordered = [...voices].sort((a, b) => (a.staff === b.staff ? a.order - b.order : a.staff === 'upper' ? -1 : 1));
  const result = [];
  for (const staff of /** @type {const} */ (['upper', 'lower'])) {
    const here = ordered.filter(v => v.staff === staff && v.items.length);
    if (!here.length || (here.length === 1 && here[0].items.every(i => !i.notes && !i.hidden) && target === full && (here[0].items[0].whole || here[0].items.length === 1))) {
      result.push({ staff, events: target === full ? [{ type: 'measure' }] : fill(target) });
      continue;
    }
    for (const { items } of here) {
      const events = [];
      let at = 0;
      for (const item of items) {
        if (item.at > at) events.push(...fill(item.at - at, true));
        events.push(...write(item));
        at = item.at + item.duration;
      }
      if (at < target) events.push(...fill(target - at, true));
      result.push({ staff, events: settle(events, target, full) });
    }
  }
  return result;
}
const fill = (ticks, hidden = false) => spellLength(ticks).map(v => ({ ...v, ...(hidden && { hidden }) }));

function write({ written, duration, notes, hidden }) {
  const values = written ? [written] : spellLength(duration);
  return values.map((value, i) => ({
    ...value,
    ...(!notes && hidden && { hidden }),
    ...(notes && { notes: notes.map(note => {
      const arrives = i > 0 || note.tie === 'stop' || note.tie === 'both';
      const leaves = i < values.length - 1 || note.tie === 'start' || note.tie === 'both';
      const { tie, ...plain } = note;
      return { ...plain, ...((arrives || leaves) && { tie: arrives && leaves ? 'both' : arrives ? 'stop' : 'start' }) };
    }) }),
  }));
}

/** Tuplets in files that round their lengths can leave a voice a few ticks out. */
function settle(events, target, full) {
  const total = events.reduce((sum, e) => sum + eventTicks(e, full), 0);
  if (total !== target) throw new Error('This score has a rhythm that does not fill its measure.');
  return events;
}
