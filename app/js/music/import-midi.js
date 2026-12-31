// MIDI to Song. A MIDI file records keys and timing but not notation, so the rhythm is
// rounded to a grid, spelling follows the key and the hands are worked out from the tracks.

import { TPQ, timeTicks } from './song.js';
import { MIDDLE_C, spellMidi, formatPitch } from './pitch.js';
import { spellLength } from './rhythm.js';

/** @param {Uint8Array} bytes */
export function readMidi(bytes) {
  try { return readChunks(bytes); } catch (error) {
    if (error instanceof RangeError) throw new Error('This MIDI file is damaged or incomplete.');
    throw error;
  }
}

function readChunks(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = at => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (tag(0) !== 'MThd') throw new Error('This is not a MIDI file.');
  const division = view.getUint16(12);
  if (division & 0x8000) throw new Error('This MIDI file uses film timing, which has no beats to read.');
  /** @type {{name: string, notes: {tick: number, end: number, midi: number, velocity: number}[]}[]} */
  const tracks = [];
  const tempos = [], times = [], keys = [], pedal = [];

  let chunk = 8 + view.getUint32(4);
  while (chunk + 8 <= bytes.length) {
    const size = view.getUint32(chunk + 4), end = Math.min(bytes.length, chunk + 8 + size);
    if (tag(chunk) === 'MTrk') tracks.push(...readTrack(chunk + 8, end));
    chunk += 8 + size;
  }
  return { division, tracks, tempos, times, keys, pedal };

  function readTrack(at, end) {
    let tick = 0, status = 0, running = 0, name = '';
    /** Notes by channel, because one track may hold several instruments. */
    const channels = new Map();
    /** Notes still held on each key, oldest first. @type {Map<number, any[]>} */
    const open = new Map();
    const variable = () => {
      let value = 0, byte;
      do { byte = bytes[at++]; value = value * 128 + (byte & 127); } while (byte & 128 && at < end);
      return value;
    };
    while (at < end) {
      tick += variable();
      status = bytes[at] & 128 ? bytes[at++] : running;
      if (status < 0xf0) running = status;
      if (status === 0xff) {
        const type = bytes[at++], length = variable();
        if (type === 0x51) tempos.push({ tick, bpm: 60e6 / (view.getUint32(at - 1) & 0xffffff) });
        // A damaged signature with no beats would never reach the end of the piece.
        else if (type === 0x58) { if (bytes[at] > 0 && bytes[at + 1] <= 6) times.push({ tick, time: [bytes[at], 2 ** bytes[at + 1]] }); }
        else if (type === 0x59) keys.push({ tick, key: view.getInt8(at) });
        else if (type === 0x03) name = new TextDecoder().decode(bytes.subarray(at, at + length));
        at += length;
        if (type === 0x2f) break;
        continue;
      }
      if (status === 0xf0 || status === 0xf7) { const length = variable(); at += length; continue; }
      const kind = status >> 4, channel = status & 15;
      const a = bytes[at++], b = kind === 0xc || kind === 0xd ? 0 : bytes[at++];
      if (channel === 9) continue; // Drums
      const id = channel * 128 + a;
      if (kind === 9 || kind === 8) {
        const held = open.get(id) ?? [];
        if (kind === 9 && b > 0) {
          // Repeated notes often overlap: the key is struck again just before its release
          // arrives. The new strike ends the old note, and that release belongs to it.
          const previous = held.at(-1);
          if (previous) previous.end = tick;
          const note = { tick, end: tick, midi: a, velocity: b };
          held.push(note);
          open.set(id, held);
          if (!channels.has(channel)) channels.set(channel, []);
          channels.get(channel).push(note);
        } else if (held.length) {
          const oldest = held.shift();
          if (oldest.end === oldest.tick) oldest.end = tick;
          for (const note of held) note.released = tick;
        }
      } else if (kind === 0xb && a === 64) pedal.push({ tick, down: b >= 64 });
    }
    // A strike that never got a release of its own stops at the last one heard for that key.
    for (const held of open.values()) for (const note of held) if (note.end === note.tick) note.end = note.released ?? note.tick;
    return [...channels.values()].map(notes => ({ name, notes: notes.filter(n => n.end > n.tick) })).filter(t => t.notes.length);
  }
}

/** @param {Uint8Array} bytes @param {string} name @returns {import('./import.js').Imported} */
export function songFromMidi(bytes, name) {
  const midi = readMidi(bytes);
  if (!midi.tracks.length) throw new Error('This MIDI file has no notes.');
  const warnings = ['MIDI files do not record notation, so rhythm, spelling and hands are an estimate.'];
  const scale = TPQ / midi.division;
  const notes = splitHands(midi.tracks, warnings).filter(n => n.midi >= 21 && n.midi <= 108);
  const grid = chooseGrid(notes.map(n => n.tick * scale));
  const snap = tick => Math.round(tick * scale / grid) * grid;
  const placed = notes.map(n => ({ midi: n.midi, hand: n.hand, start: snap(n.tick), end: Math.max(snap(n.tick) + grid, snap(n.end)) }));

  const ordered = list => [...list].sort((a, b) => a.tick - b.tick);
  const at = (list, tick, field, fallback) => ordered(list).filter(c => c.tick * scale <= tick + 1).at(-1)?.[field] ?? fallback;
  const last = Math.max(...placed.map(n => n.end));
  /** @type {import('./song.js').SongMeasure[]} */
  const measures = [];
  let time, key;
  const tempos = changesOnly(ordered(midi.tempos).map(c => ({ ...c, bpm: Math.round(c.bpm * 100) / 100 })), 'bpm');
  // Some keyboards send the pedal's position all the way down. Only up and down matter here.
  const pedal = changesOnly([{ tick: 0, down: false }, ...ordered(midi.pedal)], 'down').slice(1);
  for (let start = 0; start < last;) {
    const nextTime = at(midi.times, start, 'time', [4, 4]), nextKey = Math.max(-7, Math.min(7, at(midi.keys, start, 'key', 0)));
    const length = timeTicks(nextTime);
    const within = list => list.filter(c => Math.round(c.tick * scale) >= start && Math.round(c.tick * scale) < start + length);
    const directions = [
      ...within(tempos).filter(c => c.tick > 0).map(c => ({ kind: /** @type {const} */ ('tempo'), at: (c.tick * scale - start) / TPQ, value: c.bpm })),
      ...within(pedal).map(c => ({ kind: /** @type {const} */ ('pedal'), at: (c.tick * scale - start) / TPQ, value: c.down ? 'down' : 'up' })),
    ];
    measures.push({
      ...(String(nextTime) !== String(time) && { time: nextTime }), ...(nextKey !== key && { key: nextKey }),
      // A performance has hundreds of small changes. They are all played, but printing them helps nobody.
      ...(directions.length && { directions: directions.length <= 8 ? directions : directions.map(d => ({ ...d, hidden: true })) }),
      voices: /** @type {const} */ (['right', 'left']).map(hand => ({
        staff: hand === 'right' ? /** @type {const} */ ('upper') : /** @type {const} */ ('lower'), hand,
        events: writeVoice(placed.filter(n => n.hand === hand), start, length, nextKey),
      })),
    });
    time = nextTime; key = nextKey; start += length;
  }
  return {
    song: {
      format: 'piano-practice/song', version: 1, id: `file:${name}`, title: name, about: 'Opened from a MIDI file.',
      tempo: { bpm: Math.round(at(midi.tempos, 0, 'bpm', 120) * 100) / 100 }, measures,
    },
    warnings,
  };
}

/** Leave out entries that repeat the one before. */
const changesOnly = (list, field) => list.filter((c, i) => i === 0 || c[field] !== list[i - 1][field]);

/** Two tracks are taken as two hands. Otherwise the keyboard is divided at middle C. */
function splitHands(tracks, warnings) {
  const average = ({ notes }) => notes.reduce((sum, n) => sum + n.midi, 0) / notes.length;
  if (tracks.length === 2) {
    const [low, high] = [...tracks].sort((a, b) => average(a) - average(b));
    return [...high.notes.map(n => ({ ...n, hand: 'right' })), ...low.notes.map(n => ({ ...n, hand: 'left' }))];
  }
  if (tracks.length > 2) warnings.push('It has several instruments, which were combined.');
  return tracks.flatMap(t => t.notes).map(n => ({ ...n, hand: n.midi >= MIDDLE_C ? 'right' : 'left' }));
}

/** Sixteenths, unless the notes sit clearly better on triplets. @param {number[]} starts */
function chooseGrid(starts) {
  const error = grid => starts.reduce((sum, t) => sum + Math.abs(t - Math.round(t / grid) * grid), 0);
  const straight = TPQ / 4, triplet = TPQ / 3;
  return error(triplet) < error(straight) * 0.5 ? triplet : straight;
}

/** One line of chords and rests for a hand in a measure. */
function writeVoice(notes, start, length, key) {
  const end = start + length;
  const inside = notes.filter(n => n.start < end && n.end > start);
  if (!inside.length) return [{ type: /** @type {const} */ ('measure') }];
  const cuts = [...new Set([start, end, ...inside.flatMap(n => [n.start, n.end])])].filter(t => t >= start && t <= end).sort((a, b) => a - b);
  return cuts.slice(0, -1).flatMap((from, i) => {
    const to = cuts[i + 1];
    const sounding = inside.filter(n => n.start <= from && n.end >= to);
    const unique = [...new Map(sounding.map(n => [n.midi, n])).values()].sort((a, b) => a.midi - b.midi);
    const values = spellLength(to - from);
    return values.map((value, part) => ({
      ...value,
      ...(unique.length && { notes: unique.map(n => {
        const arrives = n.start < from || part > 0, leaves = n.end > to || part < values.length - 1;
        return { pitch: formatPitch(spellMidi(n.midi, key)), ...((arrives || leaves) && { tie: /** @type {'both'|'stop'|'start'} */ (arrives && leaves ? 'both' : arrives ? 'stop' : 'start') }) };
      }) }),
    }));
  });
}
