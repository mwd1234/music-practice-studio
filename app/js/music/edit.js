// Edit the written score on a private copy. All positions are measured in ticks
// so a correction never shifts another voice or depends on the playback tempo.
import { FIRST_KEY, LAST_KEY, midiOf, parsePitch } from './pitch.js';
import { spellLength } from './rhythm.js';
import { compileSong, TPQ } from './song.js';

/**
 * @typedef {import('./song.js').Song} Song
 * @typedef {import('./song.js').SongEvent} SongEvent
 * @typedef {import('./song.js').ScoreNote} ScoreNote
 */

/** @param {Song} song */
function editable(song) {
  const copy = structuredClone(song);
  // A programmatically created song can reuse the same bar or rest several
  // times. Give each written event its own place to edit even in that case.
  copy.measures = copy.measures.map(m => ({ ...m, voices: m.voices.map(v =>
    ({ ...v, events: v.events.map(e => ({ ...e })) })) }));
  return compileSong(copy);
}

// IDs can change after an edit. Check the actual attacks and lengths, since
// unisons in different voices on one staff can interfere with a tie.
/** @param {ScoreNote[]} before @param {ScoreNote[]} after */
function checkUnchanged(before, after) {
  if (before.length !== after.length || before.some((n, i) => {
    const other = after[i];
    return n.tick !== other.tick || n.endTick !== other.endTick ||
      n.staff !== other.staff || n.hand !== other.hand || n.midi !== other.midi;
  })) throw new Error('This change would break a tie. Try adjusting the other note first.');
}

/** @param {number} ticks @param {boolean} [hidden] @returns {SongEvent[]} */
function rests(ticks, hidden = false) {
  return spellLength(ticks).map(value => hidden ? { ...value, hidden } : value);
}

/** @param {SongEvent[]} events @param {string} pitch */
function addHeads(events, pitch) {
  events.forEach((event, i) => {
    /** @type {import('./song.js').SongNote} */
    const note = { pitch };
    if (events.length > 1) note.tie = i === 0 ? 'start' : i === events.length - 1 ? 'stop' : 'both';
    event.notes = [...(event.notes ?? []), note];
  });
}

/**
 * Measure is zero-based. Beat starts at 1 and duration is in the same units
 * as beat (eighth notes in 6/8, quarter notes in 4/4).
 * @param {Song} song
 * @param {{measure: number, hand: import('./song.js').Hand, beat: number, pitch: string, duration: number}} change
 */
export function addNote(song, { measure, hand, beat, pitch, duration }) {
  const score = editable(song);
  const bar = score.measures[measure];
  if (!Number.isInteger(measure) || !bar) throw new Error('Choose a bar in this piece.');
  if (hand !== 'right' && hand !== 'left') throw new Error('Choose the right or left hand.');
  let midi;
  try { midi = midiOf(parsePitch(pitch)); }
  catch { throw new Error('Enter a pitch such as C5, Eb4 or F#4.'); }
  if (midi < FIRST_KEY || midi > LAST_KEY) throw new Error('Choose a piano key from A0 to C8.');

  const unit = 4 * TPQ / bar.time[1];
  const start = bar.tick + Math.round((beat - 1) * unit);
  const length = Math.round(duration * unit);
  const end = start + length;
  if (!Number.isFinite(beat) || beat < 1 || start >= bar.tick + bar.ticks) throw new Error('Choose a beat in this bar.');
  if (!Number.isFinite(duration) || length <= 0 || end > bar.tick + bar.ticks) {
    throw new Error('Choose a positive duration that fits in this bar.');
  }
  if (score.notes.some(n => n.hand === hand && n.midi === midi && n.tick < end && n.endTick > start)) {
    throw new Error('This hand already plays that key here. Choose a different pitch or beat.');
  }

  // Prefer an existing chord, including one written as several tied notes.
  const match = score.notes.find(n => n.hand === hand && n.tick === start && n.endTick === end);
  const chord = match ? bar.events.filter(e => e.heads.some(h => h.noteId === match.id))
    : bar.events.filter(e => e.hand === hand && e.tick === start && e.ticks === length && e.heads.length).slice(0, 1);
  if (chord.length) {
    addHeads(chord.map(e => e.source), pitch);
  } else {
    const events = spellLength(length);
    addHeads(events, pitch);
    const voices = score.song.measures[measure].voices;
    // Split only the rests under the new note, retaining hidden spacer rests.
    let offset = 0;
    const placed = voices.some(voice => {
      // Score events are flattened in the order of the written voices.
      const written = bar.events.slice(offset, offset + voice.events.length);
      offset += written.length;
      const overlap = written.filter(e => e.hand === hand && e.tick < end && e.tick + e.ticks > start);
      if (!overlap.length || overlap.some(e => e.heads.length)) return false;
      const first = overlap[0], last = overlap.at(-1);
      voice.events.splice(voice.events.indexOf(first.source), overlap.length,
        ...rests(start - first.tick, first.source.hidden), ...events,
        ...rests(last.tick + last.ticks - end, last.source.hidden));
      return true;
    });
    if (!placed) {
      const staff = hand === 'right' ? 'upper' : 'lower';
      const hidden = voices.some(v => v.staff === staff);
      voices.push({ staff, hand, events: [
        ...rests(start - bar.tick, hidden), ...events, ...rests(bar.tick + bar.ticks - end, hidden),
      ] });
    }
  }

  const next = compileSong(score.song);
  const added = next.notes.find(n => n.hand === hand && n.midi === midi && n.tick === start && n.endTick === end);
  checkUnchanged(score.notes, next.notes.filter(n => n !== added));
  return next;
}

/** Remove the selected sounding note, including all its tied heads.
 * @param {Song} song @param {number} noteId A ScoreNote.id from the current score
 */
export function removeNote(song, noteId) {
  const score = editable(song);
  const others = score.notes.filter(n => n.id !== noteId);
  if (others.length === score.notes.length) throw new Error('Select a note to remove.');
  if (!others.length) throw new Error('Keep at least one note in the piece.');
  for (const bar of score.measures) {
    const emptied = new Set();
    for (const event of bar.events) {
      if (!event.heads.some(h => h.noteId === noteId)) continue;
      const notes = event.source.notes.filter((_, i) => event.heads[i].noteId !== noteId);
      if (notes.length) event.source.notes = notes;
      else {
        delete event.source.notes; // The same written duration becomes a rest.
        if (event.voice > 0) {
          event.source.hidden = true;
          emptied.add(event.source);
        }
      }
    }
    // A secondary voice filled entirely with spacers would still affect stems.
    if (emptied.size) {
      const measure = score.song.measures[bar.index];
      measure.voices = measure.voices.filter(v => !v.events.some(e => emptied.has(e)) ||
        v.events.some(e => !e.hidden || e.notes?.length));
    }
  }
  const next = compileSong(score.song);
  checkUnchanged(others, next.notes);
  return next;
}
