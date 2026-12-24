// A practice chart has one chord per four-beat bar. Only the player's own
// files supply the changes. Unknown symbols must be reviewed before a run.
import { guitarPitch, lessons } from './guitar.js';
import { midiOf, parsePitch } from './pitch.js';
import { musicXmlRoot, songFromPartwise } from './import-musicxml.js';
import { songFromMidi } from './import-midi.js';
import { readScoreSource } from './import.js';

const shapes = lessons.filter(lesson => lesson.chord);
export const chartChords = shapes.map(lesson => lesson.chord);
const maxBars = 256;

export function chartProblem(bars) {
  if (!bars.length) return 'Enter at least one chord.';
  if (bars.length > maxBars) return `Choose a shorter section of up to ${maxBars} bars.`;
  const index = bars.findIndex(symbol => !chartChords.includes(symbol));
  if (index < 0) return '';
  const label = bars[index];
  return label === '?' ? `Bar ${index + 1} needs a chord. Replace each ? with a shape you know.`
    : `Bar ${index + 1} uses “${label.slice(0, 25)}”. Choose a supported shape to replace it.`;
}

/** @param {string} text */
export function chartSymbols(text) {
  return text.split(/[|,\s]+/).filter(Boolean);
}

// A partial match can still be useful. Keep the longest consecutive
// section intact, never joining chords across an unknown measure.
export function playableSection(bars) {
  let start = 0, length = 0, count = 0;
  bars.forEach((chord, index) => {
    count = chartChords.includes(chord) ? count + 1 : 0;
    if (count > length && count <= maxBars) {
      length = count;
      start = index + 1 - count;
    }
  });
  return { start, length };
}

/** In ChordPro only the symbols in brackets are relevant, never the lyrics.
 * @param {string} text @param {string} filename */
export function chartFromText(text, filename) {
  const title = /^\s*\{(?:title|t):\s*([^}\r\n]+)\}/im.exec(text)?.[1]?.trim() || filename;
  const source = text.replace(/^\s*#.*$/gm, '').replace(/\{[^{}]*\}/g, '');
  if (!/[\[\]]/.test(source)) {
    return { title, bars: chartSymbols(source), note: 'Check the chord order before you play.' };
  }
  const bars = [];
  for (const line of source.split(/\r?\n/)) {
    if (/[\[\]]/.test(line.replace(/\[[^\[\]]*\]/g, ''))) throw new Error('Check the brackets around each chord.');
    for (const match of line.matchAll(/\[([^\]]*)\]/g)) {
      const token = match[1].trim();
      bars.push(/^[^|,\s]+$/.test(token) ? token : '?');
    }
  }
  return { title, bars, note: 'Each bracket gets one bar. Lyrics, capo and repeat instructions are skipped.' };
}

function signature(pitches) {
  return [...new Set(pitches.map(n => n % 12))].sort((a, b) => a - b).join(',');
}
const triads = new Map(shapes.map(({ steps, chord }) => [
  signature(steps.map(({ string, fret }) => guitarPitch(string, fret))), chord,
]));

/** Only a complete triad with no foreign tones can name a shape. A single
 * melody note, rests or ambiguous material leave a gap for the player.
 * @param {import('./song.js').Song} song */
export function chartFromNotes(song) {
  const bars = song.measures.map(measure => {
    const pitches = measure.voices.flatMap(v => v.events.flatMap(e =>
      (e.notes ?? []).map(note => midiOf(parsePitch(note.pitch)))));
    return triads.get(signature(pitches)) ?? '?';
  });
  return { title: song.title, bars, note: 'Check the triads found in each measure. A ? means no single supported triad matched.' };
}

const field = (parent, tag) => parent.getElementsByTagName(tag)[0]?.textContent?.trim();

function symbol(harmony) {
  const root = field(harmony, 'root-step');
  const kind = field(harmony, 'kind');
  if (!/^[A-G]$/.test(root) || !['major', 'minor'].includes(kind)
    || Number(field(harmony, 'root-alter') || 0) !== 0
    || ['bass', 'degree', 'inversion'].some(tag => harmony.getElementsByTagName(tag).length)) return '?';
  return root + (kind === 'minor' ? 'm' : '');
}

/** @param {string} xml @param {string} name
 * @param {{parseFromString(text: string, type: any): any}} parser */
export function chartFromXml(xml, name, parser) {
  const root = musicXmlRoot(xml, parser);
  const part = [...root.getElementsByTagName('part')].find(p => p.getElementsByTagName('harmony').length);
  if (!part) return chartFromNotes(songFromPartwise(root, name).song);
  const title = field(root, 'work-title') || field(root, 'movement-title') || name;
  const bars = [];
  for (const measure of part.getElementsByTagName('measure')) {
    const labels = [...measure.getElementsByTagName('harmony')].map(symbol);
    if (!labels.length) bars.push(bars.at(-1) ?? '?');
    else bars.push(...labels);
  }
  return {
    title, bars,
    note: 'One bar per written chord. Unmarked measures hold the last chord. A ? needs your review.',
  };
}

/** @param {File} file @param {{parseFromString(text: string, type: any): any}} parser */
export async function readChart(file, parser) {
  if (/\.(cho|chopro|chordpro|crd|pro|txt)$/i.test(file.name)) {
    if (file.size > 256 * 1024) throw new Error('Use a chart under 256 KB or paste just the chords.');
    return chartFromText(await file.text(), file.name.replace(/\.[^.]+$/, ''));
  }
  const { name, midi, xml } = await readScoreSource(file);
  return midi ? chartFromNotes(songFromMidi(midi, name).song) : chartFromXml(xml, name, parser);
}
