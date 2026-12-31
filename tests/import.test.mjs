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

const inOrder = s => s.notes.map(n => [pitchLabel(n.pitch), n.hand, n.tick / 10080, n.endTick / 10080]);
/** Several one-staff parts, given as [name, measures]. */
const ensemble = (...parts) => `<score-partwise version="4.0"><part-list>${parts.map(([name], i) => `<score-part id="P${i}"><part-name>${name}</part-name></score-part>`).join('')}</part-list>${parts.map(([, measures], i) => `<part id="P${i}">${measures}</part>`).join('')}</score-partwise>`;
const bar = (content, { number = 1, divisions = 1, time = 4, extra = '' } = {}) => `<measure number="${number}"><attributes><divisions>${divisions}</divisions><key><fifths>0</fifths></key><time><beats>${time}</beats><beat-type>4</beat-type></time>${extra}</attributes>${content}</measure>`;

test('MusicXML: the piano is found by name when its hands are separate parts, and the notice is true', () => {
  const { score: s, warnings } = read(ensemble(['Voice', bar(note('G5', 4))], ['Piano RH', bar(note('E5', 4))], ['Piano LH', bar(note('C2', 4))]));
  assert.deepEqual(inOrder(s), [['C2', 'left', 0, 4], ['E5', 'right', 0, 4]]);
  assert.deepEqual(warnings, ['This score has 3 parts. Only Piano RH and Piano LH were opened.']);
  const quartet = read(ensemble(['Violin', bar(note('G5', 4))], ['Viola', bar(note('E4', 4))], ['Cello', bar(note('C2', 4))]));
  assert.deepEqual(quartet.warnings, ['This score has 3 parts. Only Violin and Viola were opened.']);
});

test('MusicXML: tuplets keep their written value when a file has to round their lengths', () => {
  const tuplet = (pitch, duration, type, actual, normal) => note(pitch, duration, `<type>${type}</type><time-modification><actual-notes>${actual}</actual-notes><normal-notes>${normal}</normal-notes></time-modification>`);
  for (const [divisions, lengths, type, actual, normal] of /** @type {[number, number[], string, number, number][]} */ ([
    [1024, [341, 341, 342], 'eighth', 3, 2], [256, [85, 85, 86], 'eighth', 3, 2], [480, [69, 68, 69, 68, 69, 68, 69], '16th', 7, 4],
  ])) {
    const { score: s } = read(ensemble(['Piano', bar(lengths.map(d => tuplet('C4', d, type, actual, normal)).join('') + note('G4', divisions * 3, '<type>half</type><dot/>'), { divisions })]));
    assert.deepEqual(s.notes.map(n => n.tick), [...lengths.map((_, i) => i * 10080 / actual), 10080], `${divisions} units in a quarter note`);
    assert.ok(s.measures[0].events.filter(e => e.staff === 'upper').slice(0, actual).every(e => e.source.tuplet?.[0] === actual));
  }
});

test('a tie over the bar survives the same key in another voice, and can change staff', () => {
  const voice = (n, extra = '') => `${extra}<voice>${n}</voice><staff>1</staff>`;
  const { score: s } = read(score(`<measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      ${note('E5', 3, voice(1))}${note('C5', 1, voice(1, '<tie type="start"/>'))}<backup><duration>4</duration></backup>${note('C5', 1, voice(2))}${note('A4', 3, voice(2))}</measure>
    <measure number="2">${note('C5', 4, voice(1, '<tie type="stop"/>'))}</measure>`));
  assert.deepEqual(inOrder(s).filter(([p]) => p === 'C5'), [['C5', 'right', 0, 1], ['C5', 'right', 3, 8]]);
  const crossing = read(score(`<measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>${note('C4', 4, '<tie type="start"/><voice>1</voice><staff>1</staff>')}</measure>
    <measure number="2">${note('C4', 4, '<tie type="stop"/><voice>1</voice><staff>2</staff>')}</measure>`));
  assert.deepEqual(inOrder(crossing.score), [['C4', 'right', 0, 8]]);
});

test('MusicXML: a transposing instrument is opened at the pitch it sounds', () => {
  const clarinet = '<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>';
  const { score: s, warnings } = read(ensemble(['Flute', bar(note('C5', 4))], ['Clarinet in B flat', bar(note('D5', 2) + note('F#5', 2), { extra: clarinet })]));
  assert.deepEqual(inOrder(s), [['C5', 'right', 0, 4], ['C5', 'left', 0, 2], ['E5', 'left', 2, 4]]);
  assert.deepEqual(warnings, ['Transposing instruments are shown at the pitch you hear.']);
  const alone = read(ensemble(['Clarinet in B flat', bar(note('D5', 4), { extra: clarinet })]));
  assert.equal(alone.score.measures[0].key, -2, 'its written C major sounds in B flat');
});

test('MusicXML: cue notes and drums are left out without moving the music', () => {
  const cue = p => note(p, 1).replace('<note>', '<note><cue/>');
  const { score: s, warnings } = read(ensemble(['Piano', bar(note('C4', 4)) + bar(cue('A5') + cue('B5') + note('E5', 1) + note('F5', 1), { number: 2 }) + bar(note('C4', 4), { number: 3 })]));
  assert.deepEqual(inOrder(s), [['C4', 'right', 0, 4], ['E5', 'right', 6, 7], ['F5', 'right', 7, 8], ['C4', 'right', 8, 12]]);
  assert.deepEqual(warnings, ['Small cue notes are left out.']);
  const hit = chord => `<note>${chord ? '<chord/>' : ''}<unpitched/><duration>4</duration></note>`;
  const band = read(ensemble(['Lead', bar(note('C5', 4))], ['Drums', bar(hit() + hit(true))]));
  assert.deepEqual(inOrder(band.score), [['C5', 'right', 0, 4]]);
  assert.deepEqual(band.warnings, ['This score has 2 parts. Only Lead was opened.']);
  const mixed = read(ensemble(['Piano', bar(hit() + note('C5', 4, '', '<chord/>'))]));
  assert.deepEqual(inOrder(mixed.score), [['C5', 'right', 0, 4]]);
});

test('MusicXML: a printed metronome mark sets the speed when there is no playback tempo', () => {
  const mark = (beat, rate, dot = '') => `<direction><direction-type><metronome><beat-unit>${beat}</beat-unit>${dot}<per-minute>${rate}</per-minute></metronome></direction-type></direction>`;
  assert.equal(read(ensemble(['Piano', bar(mark('quarter', '152') + note('C4', 4))])).score.bpm, 152);
  assert.equal(read(ensemble(['Piano', bar(mark('quarter', 'c. 60', '<beat-unit-dot/>') + note('C4', 4))])).score.bpm, 90);
  assert.equal(read(ensemble(['Piano', bar(mark('half', '50') + note('C4', 4))])).score.bpm, 100);
});

test('MusicXML: clefs and keys at the end of a bar belong to the next one, and jumps are mentioned', () => {
  const change = '<attributes><key><fifths>2</fifths></key><clef><sign>F</sign></clef></attributes>';
  const ends = read(ensemble(['Piano', bar(note('C4', 4) + change) + bar(note('C3', 4), { number: 2 }).replace('<key><fifths>0</fifths></key>', '')]));
  assert.deepEqual(ends.score.measures.map(m => [m.key, m.clefs.upper]), [[0, 'treble'], [2, 'bass']]);
  assert.deepEqual(ends.warnings, []);
  const middle = read(ensemble(['Piano', bar(note('C4', 2) + change + note('C3', 2))]));
  assert.match(middle.warnings.join(), /Clef changes/);
  const jump = read(ensemble(['Piano', bar(note('C4', 4) + '<direction><direction-type><words>D.C.</words></direction-type><sound dacapo="yes"/></direction>')]));
  assert.match(jump.warnings.join(), /Repeats are played once/);
});

test('MusicXML: a bar split around a repeat keeps its two short halves', () => {
  const plain = (n, content) => `<measure number="${n}">${content}</measure>`;
  const { score: s } = read(ensemble(['Piano', bar(note('C4', 3), { time: 3 }) + plain(2, note('D4', 2) + '<barline location="right"><repeat direction="backward"/></barline>') + plain(3, note('E4', 1)) + plain(4, note('F4', 3))]));
  assert.deepEqual(s.notes.map(n => n.tick / 10080), [0, 3, 5, 6]);
  // Without a repeat, a short bar is padded so that later bars stay in time.
  const padded = read(ensemble(['Piano', bar(note('C4', 3), { time: 3 }) + plain(2, note('D4', 2)) + plain(3, note('E4', 1)) + plain(4, note('F4', 3))]));
  assert.deepEqual(padded.score.notes.map(n => n.tick / 10080), [0, 3, 6, 9]);
});

const noteOn = (delta, midi) => [delta, 0x90, midi, 80], noteOff = (delta, midi) => [delta, 0x80, midi, 0];
const beats = list => list.map(n => [n.midi, n.tick / 10080, n.endTick / 10080]);
const open = (...tracks) => compileSong(songFromMidi(midiFile(...tracks), 'x').song);

test('MIDI: a reset message at the start does not delay the music', () => {
  const s = open([[0, 0xf0, 5, 0x7e, 0x7f, 9, 1, 0xf7], noteOn(0, 60), noteOff(480, 60)]);
  assert.deepEqual(beats(s.notes), [[60, 0, 1]]);
});

test('MIDI: repeated notes that touch or overlap all keep their length', () => {
  for (const late of [0, 10]) {
    const s = open([noteOn(0, 60), noteOn(480, 60), noteOff(late, 60), noteOff(480 - late, 60), noteOn(0, 64), noteOff(480, 64)]);
    assert.deepEqual(beats(s.notes), [[60, 0, 1], [60, 1, 2], [64, 2, 3]], `${late} ticks of overlap`);
  }
  const unreleased = open([noteOn(0, 60), noteOn(480, 60), noteOff(480, 60)]);
  assert.deepEqual(beats(unreleased.notes), [[60, 0, 1], [60, 1, 2]]);
});

test('MIDI: a busy bar still changes speed and lifts the pedal, without printing every change', () => {
  const pedal = (delta, value) => [delta, 0xb0, 64, value];
  const tempo = (delta, bpm) => { const us = Math.round(60e6 / bpm); return [delta, 0xff, 0x51, 3, us >> 16, (us >> 8) & 255, us & 255]; };
  const quarters = n => Array.from({ length: n }, () => [noteOn(0, 60), noteOff(480, 60)]).flat();
  const slowing = open([tempo(0, 120), ...Array.from({ length: 9 }, (_, i) => tempo(i ? 200 : 1920, 113 - i * 6.625))], quarters(16));
  assert.ok(Math.abs(slowing.secondsAt(slowing.ticks) - slowing.secondsAt(12 * 10080) - 4) < 1e-6, 'the last bar is at 60');
  assert.ok(slowing.measures[1].directions.every(d => d.hidden));
  const wobble = Array.from({ length: 10 }, (_, i) => pedal(i ? 100 : 1920, i % 2 ? 0 : 127));
  const s = open(quarters(16), [pedal(0, 127), noteOn(0, 40), noteOff(480, 40), ...wobble.map(([d, ...rest], i) => [i ? d : d - 480, ...rest])]);
  assert.ok(s.notes.filter(n => n.measure >= 2).every(n => n.pedalEnd === n.end), 'the pedal is up after bar 2');
  assert.ok(s.notes[0].pedalEnd > s.notes[0].end, 'a pedal pressed before the first note holds it');
  const partway = open([...Array.from({ length: 60 }, (_, i) => pedal(i ? 4 : 0, 70 + i))], quarters(4));
  assert.equal(partway.measures[0].directions.length, 1, 'small movements of the pedal are one press');
  assert.equal(partway.measures[0].directions[0].hidden, undefined);
});

test('MIDI: without a tempo it plays at 120, and damaged files stop with a clear message', () => {
  assert.equal(open([noteOn(0, 60), noteOff(480, 60)]).bpm, 120);
  const zeroBeats = open([[0, 0xff, 0x58, 4, 0, 2, 24, 8], noteOn(0, 60), noteOff(480, 60)]);
  assert.deepEqual(zeroBeats.measures[0].time, [4, 4]);
  assert.throws(() => songFromMidi(Uint8Array.from([0x4d, 0x54, 0x68, 0x64, 0, 0]), 'x'), /damaged or incomplete/);
});

test('hostile files are refused quickly', { timeout: 20_000 }, async () => {
  const started = performance.now();
  assert.throws(() => songFromMusicXml('<!DOCTYPE '.repeat(200_000), 'x', { parseFromString: () => ({}) }), /could not be read/);
  assert.ok(performance.now() - started < 2000);
  const withEntities = songFromMusicXml(ensemble(['Piano', bar(note('C4', 4))]).replace('<score-partwise', '<!DOCTYPE score-partwise [<!ENTITY a "]">\n]  ><score-partwise'), 'x', new DOMParser());
  assert.equal(compileSong(withEntities.song).notes.length, 1);

  // A small file that claims to unpack to 1,000 bytes and really unpacks to far more.
  const zip = (raw, claimed, cut = 0) => {
    const u16 = n => [n & 255, n >> 8], u32 = n => [...u16(n & 0xffff), ...u16(n >>> 16)], name = [...Buffer.from('a.xml')];
    const data = deflateRawSync(raw).subarray(cut), sizes = [...u32(0), ...u32(data.length), ...u32(claimed), ...u16(5), ...u16(0)];
    const local = Buffer.concat([Buffer.from([...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(8), ...u32(0), ...sizes, ...name]), data]);
    const central = [...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(8), ...u32(0), ...sizes, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...name];
    return new Uint8Array(Buffer.concat([local, Buffer.from([...central, ...u32(0x06054b50), ...u32(0), ...u16(1), ...u16(1), ...u32(central.length), ...u32(local.length), ...u16(0)])]));
  };
  await assert.rejects(scoreInsideZip(zip(Buffer.alloc(110 * 1024 * 1024, 32), 1000)), /too large once unpacked/);
  await assert.rejects(scoreInsideZip(zip(Buffer.from('<score-partwise/>'.repeat(99)), 1000, 3)), /damaged/);
});
