// The song model. A Song is plain JSON: what is written on the page. compileSong turns it
// into a Score: absolute times, tied notes joined, pedal and dynamics resolved. The
// notation, keyboard and sound all read the same Score, so they cannot disagree.
//
// The types below describe the file format.

import { parsePitch, midiOf } from './pitch.js';

/** Ticks per quarter note. Divides evenly by 32nds, triplets, quintuplets and septuplets. */
export const TPQ = 10080;

export const NOTE_TYPES = /** @type {const} */ ({
  whole: 4, half: 2, quarter: 1, eighth: 1 / 2, '16th': 1 / 4, '32nd': 1 / 8, '64th': 1 / 16,
});

const DYNAMIC_LEVELS = { ppp: 0.32, pp: 0.42, p: 0.54, mp: 0.66, mf: 0.76, f: 0.87, ff: 0.95, fff: 1 };

/**
 * @typedef {'left'|'right'} Hand
 * @typedef {'upper'|'lower'} Staff
 * @typedef {'treble'|'bass'} Clef
 * @typedef {keyof typeof NOTE_TYPES} NoteType
 *
 * @typedef {object} SongNote
 * @property {string} pitch            Spelled pitch, such as Eb4
 * @property {'start'|'stop'|'both'} [tie]
 * @property {number} [finger]         1 to 5
 *
 * @typedef {object} SongEvent         One note, chord or rest
 * @property {NoteType|'measure'} type 'measure' is a whole-bar rest
 * @property {number} [dots]
 * @property {[number, number]} [tuplet] [3, 2] is three in the time of two
 * @property {SongNote[]} [notes]      Leave out for a rest
 * @property {boolean} [hidden]        A rest that only fills time
 *
 * @typedef {object} SongVoice
 * @property {Staff} staff
 * @property {Hand} [hand]             Defaults to right for the upper staff, left for the lower
 * @property {SongEvent[]} events
 *
 * @typedef {object} SongDirection
 * @property {'dynamic'|'text'|'pedal'|'tempo'} kind
 * @property {number} [at]             Quarter notes from the start of the measure
 * @property {string|number} value     mp · Delicately · down/up/change · BPM
 * @property {boolean} [hidden]        Played but not printed
 *
 * @typedef {object} SongMeasure
 * @property {string} [number]         Printed number. Defaults to its position
 * @property {[number, number]} [time] When it changes
 * @property {number} [key]            When it changes: sharps positive, flats negative
 * @property {Partial<Record<Staff, Clef>>} [clefs] When they change
 * @property {boolean} [pickup]        Shorter than the time signature
 * @property {SongDirection[]} [directions]
 * @property {SongVoice[]} voices
 *
 * @typedef {object} Song
 * @property {'piano-practice/song'} format
 * @property {1} version
 * @property {string} id
 * @property {string} title
 * @property {string} [subtitle]
 * @property {string} [composer]
 * @property {string} [about]
 * @property {{bpm: number}} tempo     Quarter notes per minute
 * @property {{name: string, from: number, to: number}[]} [sections] One-based measures
 * @property {SongMeasure[]} measures
 *
 * @typedef {object} ScoreNote         A sounding note. Tied notes are one ScoreNote
 * @property {number} id
 * @property {number} midi
 * @property {import('./pitch.js').Pitch} pitch
 * @property {Hand} hand
 * @property {Staff} staff
 * @property {number} measure          Zero-based
 * @property {number} tick
 * @property {number} endTick
 * @property {number} start            Seconds at the written tempo
 * @property {number} end
 * @property {number} pedalEnd         When it stops sounding with the pedal in use
 * @property {number} velocity         0 to 1
 * @property {number} [finger]
 *
 * @typedef {object} ScoreEvent        A written note, chord or rest, for notation
 * @property {number} tick
 * @property {number} ticks
 * @property {number} measure
 * @property {Staff} staff
 * @property {Hand} hand
 * @property {number} voice
 * @property {number} voicesOnStaff
 * @property {SongEvent} source
 * @property {{pitch: import('./pitch.js').Pitch, noteId: number, tiedOn: boolean, continued: boolean, finger?: number}[]} heads
 *   `continued` means a tie arrives here, so nothing is struck
 *
 * @typedef {object} ScoreMeasure
 * @property {number} index
 * @property {string} number
 * @property {number} tick
 * @property {number} ticks
 * @property {number} start            Seconds
 * @property {number} end
 * @property {[number, number]} time
 * @property {number} key
 * @property {Record<Staff, Clef>} clefs
 * @property {boolean} newTime
 * @property {number|null} previousKey Set when the key changes here
 * @property {Staff[]} newClefs
 * @property {ScoreEvent[]} events
 * @property {(SongDirection & {tick: number})[]} directions
 *
 * @typedef {object} ScoreStep         Everything struck at one moment
 * @property {number} index
 * @property {number} tick
 * @property {number} start
 * @property {number} measure
 * @property {number} beat             One-based and possibly fractional
 * @property {ScoreNote[]} notes
 *
 * @typedef {object} Score
 * @property {Song} song
 * @property {ScoreMeasure[]} measures
 * @property {ScoreNote[]} notes       In order of onset
 * @property {ScoreStep[]} steps
 * @property {number} ticks
 * @property {number} duration         Seconds at the written tempo
 * @property {number} bpm
 * @property {(tick: number) => number} secondsAt
 * @property {(seconds: number) => number} tickAt
 */

/** @param {SongEvent} event @param {number} measureTicks */
export function eventTicks(event, measureTicks) {
  if (event.type === 'measure') return measureTicks;
  const base = NOTE_TYPES[event.type];
  if (!base) throw new Error(`Unknown note type "${event.type}"`);
  const dotted = base * (2 - 2 ** -(event.dots ?? 0));
  const [actual, normal] = event.tuplet ?? [1, 1];
  return Math.round(dotted * TPQ * normal / actual);
}

/** @param {[number, number]} time */
export const timeTicks = ([beats, unit]) => beats * TPQ * 4 / unit;

/**
 * @param {Song} song
 * @param {{allowSilent?: boolean}} [options] Permit rest-only measures for a metronome drill.
 * @returns {Score}
 */
export function compileSong(song, { allowSilent = false } = {}) {
  if (song?.format !== 'piano-practice/song') throw new Error('This is not a song file.');
  if (song.version !== 1) throw new Error(`Song format version ${song.version} is not supported.`);
  if (!song.measures?.length) throw new Error('This song has no measures.');

  /** @type {ScoreMeasure[]} */
  const measures = [];
  /** @type {[number, number]} */
  let time = [4, 4];
  let key = 0;
  /** @type {Record<Staff, Clef>} */
  let clefs = { upper: 'treble', lower: 'bass' };
  let tick = 0;
  const tempos = [{ tick: 0, bpm: song.tempo.bpm }];
  const dynamics = [{ tick: 0, level: DYNAMIC_LEVELS.mf }];
  /** @type {{tick: number, down: boolean}[]} */
  const pedal = [];
  /** @type {Omit<ScoreNote, 'start'|'end'|'pedalEnd'|'velocity'>[]} */
  const drafts = [];
  /** Notes waiting for their tie to finish, by staff, key and the moment it lands. Another
   * voice may play the same key in between. @type {Map<string, any>} */
  const tied = new Map();

  song.measures.forEach((measure, index) => {
    const where = `Measure ${measure.number ?? index + 1}`;
    const newTime = index === 0 || Boolean(measure.time && String(measure.time) !== String(time));
    const previousKey = index > 0 && measure.key !== undefined && measure.key !== key ? key : null;
    time = measure.time ?? time;
    key = measure.key ?? key;
    const nextClefs = { ...clefs, ...measure.clefs };
    const newClefs = index === 0 ? [] : /** @type {Staff[]} */ (['upper', 'lower']).filter(s => nextClefs[s] !== clefs[s]);
    clefs = nextClefs;

    const full = timeTicks(time);
    const written = measure.voices.map(voice => voice.events.reduce((sum, e) => sum + eventTicks(e, full), 0));
    const ticks = measure.pickup ? Math.max(0, ...written) : full;
    if (ticks <= 0) throw new Error(`${where} is empty.`);

    /** @type {ScoreEvent[]} */
    const events = [];
    measure.voices.forEach((voice, voiceIndex) => {
      if (written[voiceIndex] !== ticks) {
        throw new Error(`${where}: a voice on the ${voice.staff} staff lasts ${written[voiceIndex] / TPQ} quarter notes instead of ${ticks / TPQ}.`);
      }
      const hand = voice.hand ?? (voice.staff === 'upper' ? 'right' : 'left');
      const siblings = measure.voices.filter(v => v.staff === voice.staff);
      let at = tick;
      for (const source of voice.events) {
        const length = eventTicks(source, full);
        const heads = (source.notes ?? []).map(written => {
          const pitch = parsePitch(written.pitch);
          const midi = midiOf(pitch);
          const slot = (staff, when) => `${staff}:${midi}:${when}`;
          // A tie can also cross to the other staff.
          let draft = written.tie === 'stop' || written.tie === 'both'
            ? tied.get(slot(voice.staff, at)) ?? tied.get(slot(voice.staff === 'upper' ? 'lower' : 'upper', at)) : undefined;
          const continues = Boolean(draft);
          if (continues) {
            draft.endTick = Math.max(draft.endTick, at + length);
          } else {
            draft = { id: drafts.length, midi, pitch, hand, staff: voice.staff, measure: index, tick: at, endTick: at + length, finger: written.finger };
            drafts.push(draft);
          }
          const tiedOn = written.tie === 'start' || written.tie === 'both';
          if (tiedOn) tied.set(slot(voice.staff, at + length), draft);
          return { pitch, noteId: draft.id, tiedOn, continued: continues, finger: written.finger };
        });
        events.push({ tick: at, ticks: length, measure: index, staff: voice.staff, hand, source, heads, voice: siblings.indexOf(voice), voicesOnStaff: siblings.length });
        at += length;
      }
    });

    const directions = (measure.directions ?? []).map(d => ({ ...d, tick: tick + Math.round((d.at ?? 0) * TPQ) }));
    for (const d of directions) {
      if (d.kind === 'tempo') tempos.push({ tick: d.tick, bpm: Number(d.value) });
      if (d.kind === 'dynamic' && d.value in DYNAMIC_LEVELS) dynamics.push({ tick: d.tick, level: DYNAMIC_LEVELS[d.value] });
      if (d.kind === 'pedal') {
        if (d.value !== 'down') pedal.push({ tick: d.tick, down: false });
        if (d.value !== 'up') pedal.push({ tick: d.tick, down: true });
      }
    }
    measures.push({
      index, number: measure.number ?? String(index + 1), tick, ticks, start: 0, end: 0,
      time, key, clefs, newTime, previousKey, newClefs, events, directions,
    });
    tick += ticks;
  });

  const total = tick;
  const { secondsAt, tickAt } = tempoMap(tempos);
  for (const m of measures) {
    m.start = secondsAt(m.tick);
    m.end = secondsAt(m.tick + m.ticks);
  }

  const levelAt = lastBefore(dynamics);
  pedal.sort((a, b) => a.tick - b.tick);
  const pedalAt = lastBefore([{ tick: 0, down: false }, ...pedal]);
  const notes = drafts.map(draft => {
    const m = measures[draft.measure];
    return {
      ...draft,
      start: secondsAt(draft.tick),
      end: secondsAt(draft.endTick),
      pedalEnd: secondsAt(Math.max(draft.endTick, pedalRelease(draft.endTick, pedal, pedalAt, measures, total))),
      velocity: levelAt(draft.tick).level * accent(draft.tick - m.tick, m.time),
    };
  }).sort((a, b) => a.tick - b.tick || a.midi - b.midi);

  /** @type {ScoreStep[]} */
  const steps = [];
  for (const note of notes) {
    const last = steps.at(-1);
    if (last?.tick === note.tick) { last.notes.push(note); continue; }
    const m = measures[note.measure];
    steps.push({
      index: steps.length, tick: note.tick, start: note.start, measure: note.measure,
      beat: 1 + (note.tick - m.tick) / (TPQ * 4 / m.time[1]), notes: [note],
    });
  }
  if (!steps.length && !allowSilent) throw new Error('This song has no notes.');

  return { song, measures, notes, steps, ticks: total, duration: secondsAt(total), bpm: song.tempo.bpm, secondsAt, tickAt };
}

/** Beats at the front of the bar are a little stronger. */
function accent(offset, [, unit]) {
  if (offset === 0) return 1;
  return offset % (TPQ * 4 / unit) === 0 ? 0.88 : 0.82;
}

/**
 * When the dampers fall on a note that ends at this tick. Written pedal marks win.
 * Without any, assume the pedal changes with each bar, as a pianist would for slow
 * broken chords.
 */
function pedalRelease(tick, marks, pedalAt, measures, total) {
  if (marks.length) {
    if (!pedalAt(tick - 1).down) return tick;
    return marks.find(m => !m.down && m.tick >= tick)?.tick ?? total;
  }
  const measure = measures.find(m => tick <= m.tick + m.ticks);
  return measure ? measure.tick + measure.ticks : total;
}

/** @template {{tick: number}} T @param {T[]} list @returns {(tick: number) => T} */
function lastBefore(list) {
  const sorted = [...list].sort((a, b) => a.tick - b.tick);
  return tick => {
    let low = 0, high = sorted.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (sorted[middle].tick <= tick) low = middle; else high = middle - 1;
    }
    return sorted[low];
  };
}

/** @param {{tick: number, bpm: number}[]} changes */
function tempoMap(changes) {
  /** @type {{tick: number, seconds: number, rate: number}[]} */
  const segments = [];
  for (const { tick, bpm } of [...changes].sort((a, b) => a.tick - b.tick)) {
    if (!(bpm > 0)) throw new Error(`Tempo must be above zero, not ${bpm}.`);
    const last = segments.at(-1);
    const rate = 60 / bpm / TPQ;
    if (last?.tick === tick) last.rate = rate;
    else segments.push({ tick, seconds: last ? last.seconds + (tick - last.tick) * last.rate : 0, rate });
  }
  /** @param {'tick'|'seconds'} field @param {number} value */
  const segmentFor = (field, value) => {
    let low = 0, high = segments.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (segments[middle][field] <= value) low = middle; else high = middle - 1;
    }
    return segments[low];
  };
  return {
    /** @param {number} tick */
    secondsAt(tick) { const s = segmentFor('tick', tick); return s.seconds + (tick - s.tick) * s.rate; },
    /** @param {number} seconds */
    tickAt(seconds) { const s = segmentFor('seconds', seconds); return s.tick + (seconds - s.seconds) / s.rate; },
  };
}

/** Index of the last step at or before a time. @param {Score} score @param {number} seconds */
export function stepAt(score, seconds) {
  let low = 0, high = score.steps.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (score.steps[middle].start <= seconds + 1e-6) low = middle; else high = middle - 1;
  }
  return low;
}

/** Index of the measure containing a time. @param {Score} score @param {number} seconds */
export function measureAt(score, seconds) {
  let low = 0, high = score.measures.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (score.measures[middle].start <= seconds + 1e-6) low = middle; else high = middle - 1;
  }
  return low;
}
