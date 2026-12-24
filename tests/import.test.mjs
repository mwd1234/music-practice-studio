import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { DOMParser } from '@xmldom/xmldom';
import { compileSong } from '../app/js/music/song.js';
import { songFromMusicXml } from '../app/js/music/import-musicxml.js';
import { songFromMidi } from '../app/js/music/import-midi.js';
import { scoreInsideZip } from '../app/js/music/import.js';
import { pitchLabel } from '../app/js/music/pitch.js';

const note = (pitch, duration, extra = '', before = '') => {
  const [, step, alter, octave] = /^([A-G])(#|b)?(\d)$/.exec(pitch) ?? [];
  const body = step ? `<pitch><step>${step}</step>${alter ? `<alter>${alter === '#' ? 1 : -1}</alter>` : ''}<octave>${octave}</octave></pitch>` : '<rest/>';
  return `<note>${before}${body}<duration>${duration}</duration>${extra}</note>`;
};
const score = (measures, head = '') => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">${head}<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">${measures}</part></score-partwise>`;
const START = `<attributes><divisions>2</divisions><key><fifths>1</fifths></key><time><beats>3</beats><beat-type>4</beat-type></time><staves>2</staves>
  <clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>`;
const read = xml => { const r = songFromMusicXml(xml, 'my-file', new DOMParser()); return { ...r, score: compileSong(r.song) }; };

test('MusicXML: two staves, a chord, a tie over the bar, dynamics, pedal and fingering', () => {
  const { song, score: s, warnings } = read(score(`
    <measure number="1">${START}
      <direction><direction-type><dynamics><p/></dynamics></direction-type><sound tempo="96"/></direction>
      <direction><direction-type><pedal type="start"/></direction-type></direction>
      ${note('D5', 2, '<voice>1</voice><type>quarter</type><staff>1</staff><notations><technical><fingering>5</fingering></technical></notations>')}
      ${note('F#5', 4, '<tie type="start"/><voice>1</voice><type>half</type><staff>1</staff>')}
      <backup><duration>6</duration></backup>
      ${note('G3', 6, '<voice>5</voice><type>half</type><dot/><staff>2</staff>')}
      ${note('B3', 6, '<voice>5</voice><type>half</type><dot/><staff>2</staff>', '<chord/>')}
    </measure>
    <measure number="2">
      ${note('F#5', 2, '<tie type="stop"/><voice>1</voice><type>quarter</type><staff>1</staff>')}
      ${note('rest', 4, '<voice>1</voice><type>half</type><staff>1</staff>')}
      <backup><duration>6</duration></backup>
      <direction><direction-type><pedal type="stop"/></direction-type></direction>
      ${note('rest', 6, '<voice>5</voice><staff>2</staff>')}
    </measure>`, '<work><work-title>Test Piece</work-title></work><identification><creator type="composer">A. Person</creator></identification>'));
  assert.equal(song.title, 'Test Piece');
  assert.equal(song.composer, 'A. Person');
  assert.equal(s.bpm, 96);
  assert.deepEqual(warnings, []);
  assert.deepEqual(s.notes.map(n => [pitchLabel(n.pitch), n.hand, n.tick / 10080, n.endTick / 10080]), [
    ['G3', 'left', 0, 3], ['B3', 'left', 0, 3], ['D5', 'right', 0, 1], ['F♯5', 'right', 1, 4],
  ]);
  assert.equal(s.notes[2].finger, 5);
  assert.equal(s.measures[0].key, 1);
  assert.deepEqual(s.measures[1].events.filter(e => e.staff === 'lower').map(e => e.source.type), ['measure']);
  // The pedal lifts at bar 2, so the first notes stop there and the tied one plays out.
  assert.ok(Math.abs(s.notes[2].pedalEnd - 3 * 60 / 96) < 1e-9);
});

test('MusicXML: triplets, a pickup and a file without written note types', () => {
  const triplet = p => note(p, 2, '<voice>1</voice><type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>');
  const { score: s } = read(score(`
    <measure number="0" implicit="yes"><attributes><divisions>6</divisions><time><beats>2</beats><beat-type>4</beat-type></time><clef><sign>G</sign></clef></attributes>${triplet('C4')}${triplet('D4')}${triplet('E4')}</measure>
    <measure number="1">${note('F4', 9)}${note('G4', 3)}</measure>`));
  assert.equal(s.measures[0].ticks, 10080);
  assert.deepEqual(s.notes.map(n => n.tick), [0, 3360, 6720, 10080, 25200]);
  assert.equal(s.measures[1].events[0].source.dots, 1);
});

test('MusicXML: says what it leaves out, and refuses what it cannot read', () => {
  const { warnings } = read(score(`<measure number="1">${START}<note><grace/><pitch><step>C</step><octave>5</octave></pitch></note>${note('D5', 6, '<staff>1</staff>')}<barline><repeat direction="backward"/></barline></measure>`));
  assert.ok(warnings.some(w => /Grace/.test(w)) && warnings.some(w => /Repeats/.test(w)));
  assert.throws(() => read('<score-timewise version="4.0"/>'), /partwise/);
  assert.throws(() => read(score(`<measure number="1">${START}${note('D5', 9, '<staff>1</staff>')}</measure>`)), /more beats/);
});

/** Builds a MIDI file from [delta, ...bytes] events. */
function midiFile(...tracks) {
  const length = n => { const out = [n & 127]; while ((n >>= 7)) out.unshift((n & 127) | 128); return out; };
  const u32 = n => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const ascii = s => [...s].map(c => c.charCodeAt(0));
  const body = tracks.map(events => events.flatMap(([delta, ...data]) => [...length(delta), ...data]).concat([0, 0xff, 0x2f, 0]));
  return Uint8Array.from([...ascii('MThd'), ...u32(6), 0, 1, 0, tracks.length, 1, 0xe0, ...body.flatMap(b => [...ascii('MTrk'), ...u32(b.length), ...b])]);
}

test('MIDI: timing is rounded, hands come from tracks and long notes are tied', () => {
  const bytes = midiFile(
    [[0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20], [0, 0xff, 0x58, 4, 3, 2, 24, 8], [0, 0xff, 0x59, 2, 0xfd, 0]],
    [[6, 0x90, 75, 80], [470, 75, 0], [6, 77, 80], [1430, 77, 0]], // Running status, slightly late
    [[0, 0x91, 48, 70], [1440, 0x81, 48, 0]],
  );
  const { song } = songFromMidi(bytes, 'tune');
  const s = compileSong(song);
  assert.equal(s.bpm, 120);
  assert.equal(s.measures[0].key, -3);
  assert.deepEqual(s.measures[0].time, [3, 4]);
  assert.deepEqual(s.notes.map(n => [pitchLabel(n.pitch), n.hand, n.tick / 10080, n.endTick / 10080]), [
    ['C3', 'left', 0, 3], ['E♭5', 'right', 0, 1], ['F5', 'right', 1, 4],
  ]);
  assert.equal(s.measures.length, 2);
});

test('MIDI: a single track is divided at middle C, and a bad file is refused', () => {
  const s = compileSong(songFromMidi(midiFile([[0, 0x90, 48, 80], [0, 64, 80], [480, 48, 0], [0, 64, 0]]), 'one').song);
  assert.deepEqual(s.notes.map(n => n.hand), ['left', 'right']);
  assert.throws(() => songFromMidi(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]), 'x'), /not a MIDI/);
  assert.throws(() => songFromMidi(midiFile([]), 'x'), /no notes/);
});

test('compressed .mxl files are unpacked, following the container', async () => {
  const files = { 'META-INF/container.xml': '<container><rootfiles><rootfile full-path="inner/score.xml"/></rootfiles></container>', 'inner/score.xml': '<score-partwise>é</score-partwise>' };
  const u16 = n => [n & 255, n >> 8], u32 = n => [...u16(n & 0xffff), ...u16(n >>> 16)];
  const local = [], central = [];
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text), data = deflateRawSync(raw), n = [...Buffer.from(name)];
    const sizes = [...u32(0), ...u32(data.length), ...u32(raw.length), ...u16(n.length), ...u16(0)];
    central.push(...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(8), ...u32(0), ...sizes, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(local.length), ...n);
    local.push(...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(8), ...u32(0), ...sizes, ...n, ...data);
  }
  const end = [...u32(0x06054b50), ...u32(0), ...u16(2), ...u16(2), ...u32(central.length), ...u32(local.length), ...u16(0)];
  assert.equal(await scoreInsideZip(Uint8Array.from([...local, ...central, ...end])), '<score-partwise>é</score-partwise>');
});
