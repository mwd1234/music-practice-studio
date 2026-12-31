// MusicXML to Song. Reads partwise scores: notes, chords, voices, ties, tuplets, keys,
// times, clefs, tempo, dynamics, pedal and fingering. Anything left out is reported.

import { TPQ, NOTE_TYPES, eventTicks, timeTicks } from './song.js';
import { parsePitch, formatPitch, midiOf, diatonicOf, spellMidi } from './pitch.js';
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
  const document = parser.parseFromString(withoutDocumentType(xml.replace(/^\uFEFF/, '')), 'application/xml');
  const root = document.documentElement;
  if (root?.nodeName === 'score-timewise') throw new Error('This is a “timewise” MusicXML file. Export it again as “partwise”.');
  if (root?.nodeName !== 'score-partwise') throw new Error('This MusicXML file could not be read.');
  return root;
}

/** The document type only points at a web address. Leave it out so nothing tries to use it.
 * @param {string} xml */
function withoutDocumentType(xml) {
  const start = xml.indexOf('<!DOCTYPE');
  if (start < 0) return xml;
  const opens = /[[>]/g, closes = /\]\s*>/g;
  opens.lastIndex = start;
  const first = opens.exec(xml);
  if (!first) return xml;
  if (first[0] === '>') return xml.slice(0, start) + xml.slice(opens.lastIndex);
  closes.lastIndex = opens.lastIndex;
  return closes.exec(xml) ? xml.slice(0, start) + xml.slice(closes.lastIndex) : xml;
}

const PIANO = /piano|klavier|keyboard|clavier|right hand|left hand|\b[rl]\. ?h\b|\b[rl]h\b/i;

/** A piano part has two staves. Some programs write the hands as two parts instead.
 * @param {Element} root @param {Element[]} parts @param {Set<string>} warnings */
function chooseParts(root, parts, warnings) {
  if (parts.length === 1) return parts;
  const list = child(root, 'part-list');
  const labels = new Map((list ? children(list, 'score-part') : []).map(p => [p.getAttribute('id'), textOf(p, 'part-name')]));
  const labelOf = part => labels.get(part.getAttribute('id')) ?? '';
  const staffCount = part => Math.max(1, ...children(part, 'measure').flatMap(m => children(m, 'attributes')).map(a => numberOf(a, 'staves') ?? 1));
  const pitched = parts.filter(p => children(p, 'measure').some(m => children(m, 'note').some(n => child(n, 'pitch'))));
  const named = pitched.filter(p => PIANO.test(labelOf(p))), wide = pitched.filter(p => staffCount(p) >= 2);
  const chosen = wide.length ? [wide.find(p => named.includes(p)) ?? wide[0]]
    : named.length >= 2 ? named.slice(0, 2)
      : named.length && pitched.length > 2 ? named
        : pitched.length ? pitched.slice(0, 2) : parts.slice(0, 1);
  if (chosen.length < parts.length) {
    const names = chosen.map(p => labelOf(p).slice(0, 40)).filter(Boolean);
    const opened = names.length === chosen.length ? names.join(' and ') : chosen.length > 1 ? 'two of them' : 'one of them';
    warnings.add(`This score has ${parts.length} parts. Only ${opened} ${chosen.length > 1 ? 'were' : 'was'} opened.`);
  }
  return chosen;
}

/** @param {Element} root @param {string} name @returns {import('./import.js').Imported} */
export function songFromPartwise(root, name) {
  const warnings = new Set();
  const parts = children(root, 'part');
  if (!parts.length) throw new Error('This score has no parts.');
  const chosen = chooseParts(root, parts, warnings);
  const readings = chosen.map((part, i) => readPart(part, i, chosen.length > 1, warnings));
  const count = Math.max(...readings.map(r => r.length));
  /** @type {import('./song.js').SongMeasure[]} */
  const measures = [];
  let time = /** @type {[number, number]} */ ([4, 4]);
  let bpm;
  const lengths = Array.from({ length: count }, (_, i) => Math.max(0, ...readings.map(r => r[i]?.length ?? 0)));
  // A bar can be split in two around a repeat, with each half shorter than the time signature.
  const joined = (i, full) => i >= 0 && i + 1 < count && lengths[i] + lengths[i + 1] === full &&
    readings.some(r => r[i]?.turnAfter || r[i + 1]?.turnBefore);
  for (let i = 0; i < count; i++) {
    const [first, ...rest] = readings.map(r => r[i]).filter(Boolean);
    const { length, implicit, turnBefore, turnAfter, ...measure } = first;
    const longest = lengths[i];
    for (const other of rest) {
      measure.voices = [...measure.voices, ...other.voices];
      measure.directions = [...(measure.directions ?? []), ...(other.directions ?? [])];
      if (other.clefs) measure.clefs = { ...measure.clefs, ...other.clefs };
    }
    time = measure.time ?? time;
    const full = timeTicks(time);
    const target = longest < full && longest > 0 && (implicit || i === 0 || i === count - 1 || joined(i, full) || joined(i - 1, full)) ? longest : full;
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
  let divisions = 1, shift = /** @type {{chromatic: number, diatonic: number}|null} */ (null);
  let waiting = /** @type {any} */ ({}); // Clefs and keys written at the end of a bar, for the next one
  const staffOf = number => /** @type {import('./song.js').Staff} */ ((oneStaffEach ? partIndex + 1 : number) >= 2 ? 'lower' : 'upper');
  return children(part, 'measure').map((element, index) => {
    /** @type {any} */
    const measure = { number: element.getAttribute('number') || String(index + 1), implicit: element.getAttribute('implicit') === 'yes', directions: [], length: 0, ...waiting };
    waiting = {};
    /** Changes written after the first beat. @type {{at: number, clefs?: any, key?: number}[]} */
    const later = [];
    /** @type {Map<string, {staff: import('./song.js').Staff, order: number, items: any[]}>} */
    const voices = new Map();
    // Kept unrounded, so lengths a file rounded one by one still land on the beat.
    const ticks = value => value * TPQ / divisions;
    let at = 0, chordStart = 0, last = /** @type {any} */ (null);

    for (const node of /** @type {Element[]} */ ([...element.childNodes])) {
      if (node.nodeName === 'attributes') {
        divisions = numberOf(node, 'divisions') || divisions;
        if (child(node, 'transpose')) shift = readTranspose(child(node, 'transpose'));
        if (shift) warnings.add('Transposing instruments are shown at the pitch you hear.');
        const fifths = numberOf(node, 'key', 'fifths');
        if (fifths !== undefined) {
          const key = soundingKey(fifths, shift);
          if (at > 0) later.push({ at, key }); else measure.key = key;
        }
        if (child(node, 'time', 'beats')) {
          const beats = textOf(node, 'time', 'beats').split('+').reduce((sum, n) => sum + Number(n), 0);
          measure.time = [beats, numberOf(node, 'time', 'beat-type')];
        }
        for (const clef of children(node, 'clef')) {
          const sign = textOf(clef, 'sign');
          if (sign !== 'G' && sign !== 'F') { warnings.add('A clef other than treble or bass is shown as the nearest of those.'); }
          if (child(clef, 'clef-octave-change')) warnings.add('Octave clefs are not drawn.');
          const clefs = { [staffOf(Number(clef.getAttribute('number')) || 1)]: sign === 'F' ? 'bass' : 'treble' };
          if (at > 0) later.push({ at, clefs }); else measure.clefs = { ...measure.clefs, ...clefs };
        }
      } else if (node.nodeName === 'backup') {
        at = Math.max(0, at - ticks(numberOf(node, 'duration') ?? 0));
      } else if (node.nodeName === 'forward') {
        at += ticks(numberOf(node, 'duration') ?? 0);
        measure.length = Math.max(measure.length, at);
      } else if (node.nodeName === 'note') {
        if (child(node, 'grace')) { warnings.add('Grace notes are left out.'); continue; }
        const duration = ticks(numberOf(node, 'duration') ?? 0);
        const chord = Boolean(child(node, 'chord'));
        if (!chord) chordStart = at;
        if (child(node, 'cue')) {
          // Unlike grace notes, cue notes take up time in their voice.
          warnings.add('Small cue notes are left out.');
          if (!chord) { at += duration; measure.length = Math.max(measure.length, at); last = null; }
          continue;
        }
        if (child(node, 'unpitched')) warnings.add('Percussion is left out.');
        const staff = staffOf(numberOf(node, 'staff') ?? 1);
        const note = readNote(node, shift);
        const marks = child(node, 'notations');
        if (marks && ['slur', 'articulations', 'ornaments', 'arpeggiate', 'fermata'].some(name => child(marks, name))) warnings.add('Slurs, articulation and ornaments are not shown or played.');
        if (chord && last) {
          if (note) last.notes = [...(last.notes ?? []), note];
        } else if (!chord) {
          const id = `${staff} ${textOf(node, 'voice') ?? '1'}`;
          if (!voices.has(id)) voices.set(id, { staff, order: voices.size, items: [] });
          const from = Math.round(at);
          last = { at: from, duration: Math.round(at + duration) - from, ...readValue(node, duration, TPQ / divisions), notes: note ? [note] : null, whole: child(node, 'rest')?.getAttribute('measure') === 'yes', hidden: node.getAttribute('print-object') === 'no' };
          if (duration > 0) voices.get(id).items.push(last);
          at += duration;
        }
        measure.length = Math.max(measure.length, at);
      } else if (node.nodeName === 'direction' || node.nodeName === 'sound') {
        const offset = at + ticks(numberOf(node, 'offset') ?? 0);
        measure.directions.push(...readDirection(node).map(d => ({ ...d, ...(offset > 0 && { at: Math.round(offset) / TPQ }) })));
        const sound = node.nodeName === 'sound' ? node : child(node, 'sound');
        if (['dacapo', 'dalsegno', 'tocoda'].some(jump => sound?.getAttribute(jump))) warnings.add('Repeats are played once, straight through.');
      } else if (node.nodeName === 'barline') {
        if (child(node, 'repeat') || child(node, 'ending')) warnings.add('Repeats are played once, straight through.');
        if (child(node, 'repeat') || ['light-light', 'light-heavy', 'heavy-light'].includes(textOf(node, 'bar-style'))) {
          measure[node.getAttribute('location') === 'left' ? 'turnBefore' : 'turnAfter'] = true;
        }
      }
    }
    measure.length = Math.round(measure.length);
    for (const { at: when, ...change } of later) {
      if (Math.round(when) >= measure.length) waiting = { ...waiting, ...change, ...(change.clefs && { clefs: { ...waiting.clefs, ...change.clefs } }) };
      else {
        warnings.add(`${change.clefs ? 'Clef' : 'Key'} changes in the middle of a measure are drawn at its start.`);
        if (change.clefs) measure.clefs = { ...measure.clefs, ...change.clefs }; else measure.key = change.key;
      }
    }
    measure.voices = [...voices.values()];
    return measure;
  });
}

/** @param {Element} node */
function readTranspose(node) {
  const octaves = numberOf(node, 'octave-change') || 0, semitones = numberOf(node, 'chromatic') || 0;
  if (!octaves && !semitones) return null;
  return { chromatic: semitones + octaves * 12, diatonic: (numberOf(node, 'diatonic') ?? Math.round(semitones * 7 / 12)) + octaves * 7 };
}

/** The key a transposing instrument sounds in. A semitone is seven steps round the circle of fifths. */
function soundingKey(fifths, shift) {
  if (!shift) return fifths;
  const turn = ((shift.chromatic * 7) % 12 + 12) % 12, key = fifths + (turn > 6 ? turn - 12 : turn);
  return key > 7 ? key - 12 : key < -7 ? key + 12 : key;
}

/** @param {string} written @param {{chromatic: number, diatonic: number}|null} shift */
function soundingPitch(written, shift) {
  if (!shift) return written;
  const pitch = parsePitch(written), midi = midiOf(pitch) + shift.chromatic, steps = diatonicOf(pitch) + shift.diatonic;
  const natural = { letter: 'CDEFGAB'[((steps % 7) + 7) % 7], alter: 0, octave: Math.floor(steps / 7) };
  const alter = midi - midiOf(natural);
  return formatPitch(Math.abs(alter) <= 2 ? { ...natural, alter } : spellMidi(midi));
}

/** @param {Element} node @param {{chromatic: number, diatonic: number}|null} shift */
function readNote(node, shift) {
  const pitch = child(node, 'pitch');
  if (!pitch) return null;
  const alter = Math.round(numberOf(pitch, 'alter') ?? 0);
  const ties = children(node, 'tie').map(t => t.getAttribute('type'));
  const tie = ties.includes('start') ? (ties.includes('stop') ? 'both' : 'start') : ties.includes('stop') ? 'stop' : undefined;
  const finger = numberOf(node, 'notations', 'technical', 'fingering');
  return { pitch: soundingPitch(`${textOf(pitch, 'step')}${ALTER[alter] ?? ''}${textOf(pitch, 'octave')}`, shift), ...(tie && { tie }), ...(finger >= 1 && finger <= 5 && { finger }) };
}

/** The written value, if it agrees with the length. Files that cannot divide a beat evenly
 * round each note of a tuplet, so those may be out by one of the file's own units (`grain`).
 * @returns {{written: any, slack: number}} */
function readValue(node, duration, grain) {
  const type = textOf(node, 'type');
  if (!(type in NOTE_TYPES)) return { written: null, slack: 0 };
  const dots = children(node, 'dot').length;
  const actual = numberOf(node, 'time-modification', 'actual-notes'), normal = numberOf(node, 'time-modification', 'normal-notes');
  const value = { type, ...(dots && { dots }), ...(actual && normal && { tuplet: [actual, normal] }) };
  const off = Math.abs(eventTicks(/** @type {any} */ (value), 0) - duration);
  if (off <= 2) return { written: value, slack: off && 2 };
  return value.tuplet && off <= grain && grain <= TPQ / 8 ? { written: value, slack: Math.ceil(grain) } : { written: null, slack: 0 };
}

/** Quarter notes per minute from a printed mark such as ♩ = 96. @param {Element} node */
function readMetronome(node) {
  const mark = children(node, 'direction-type').map(type => child(type, 'metronome')).find(Boolean);
  const beat = NOTE_TYPES[textOf(mark, 'beat-unit')], perMinute = Number(/\d+(\.\d+)?/.exec(textOf(mark, 'per-minute') ?? '')?.[0]);
  const quarters = beat * (2 - 2 ** -(mark ? children(mark, 'beat-unit-dot').length : 0)) * perMinute;
  return quarters >= 5 && quarters <= 1000 ? quarters : 0;
}

/** @returns {import('./song.js').SongDirection[]} */
function readDirection(node) {
  /** @type {import('./song.js').SongDirection[]} */
  const found = [];
  const tempo = Number((node.nodeName === 'sound' ? node : child(node, 'sound'))?.getAttribute('tempo')) || readMetronome(node);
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
      const events = [], slack = Math.max(0, ...items.map(i => i.slack));
      let at = 0;
      for (const item of items) {
        if (item.at - at > slack) events.push(...fill(item.at - at, true));
        events.push(...write(item));
        at = (Math.abs(item.at - at) <= slack ? at : item.at) + (item.written ? eventTicks(item.written, 0) : item.duration);
      }
      if (target - at > slack) events.push(...fill(target - at, true));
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

function settle(events, target, full) {
  const total = events.reduce((sum, e) => sum + eventTicks(e, full), 0);
  if (total !== target) throw new Error('This score has a rhythm that does not fill its measure.');
  return events;
}
