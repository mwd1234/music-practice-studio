// Opens a music file from the reader's device. Nothing is sent anywhere.

import { songFromMusicXml } from './import-musicxml.js';
import { songFromMidi } from './import-midi.js';

/** @typedef {{song: import('./song.js').Song, warnings: string[], check?: import('./check-print.js').PrintCheck}} Imported */

const LARGEST = 20 * 1024 * 1024;
const LARGEST_UNPACKED = LARGEST * 5;

/** @param {File} file @returns {Promise<Imported>} */
export async function importFile(file) {
  const { name, midi, xml } = await readScoreSource(file);
  return midi ? songFromMidi(midi, name) : songFromMusicXml(xml, name, new DOMParser());
}

/** Retain MusicXML chord labels for the guitar reader before reducing it to piano notes.
 * @param {File} file */
export async function readScoreSource(file) {
  if (file.size > LARGEST) throw new Error('That file is over 20 MB, which is too large for sheet music.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const name = file.name.replace(/\.[^.]+$/, '');
  const starts = text => [...text].every((c, i) => bytes[i] === c.charCodeAt(0));
  if (starts('MThd')) return { midi: bytes, name };
  const text = starts('PK') ? await scoreInsideZip(bytes) : decodeText(bytes);
  if (!text.includes('<score-')) throw new Error('This is not a MusicXML or MIDI file.');
  return { xml: text, name };
}

/** MusicXML may be UTF-16. @param {Uint8Array} bytes */
function decodeText(bytes) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding).decode(bytes);
}

/** Read the score out of a compressed .mxl file. @param {Uint8Array} bytes */
export async function scoreInsideZip(bytes) {
  let entries;
  try { entries = zipEntries(bytes); } catch { throw new Error(DAMAGED); }
  const container = entries.get('META-INF/container.xml');
  const named = container && /full-path="([^"]+)"/.exec(decodeText(await inflate(container)))?.[1];
  const path = named && entries.has(named) ? named : [...entries.keys()].find(n => /\.(musicxml|xml)$/i.test(n) && !n.startsWith('META-INF'));
  if (!path) throw new Error('There is no score inside this file.');
  return decodeText(await inflate(entries.get(path)));
}

const DAMAGED = 'This compressed file is damaged.';

/** @param {Uint8Array} bytes @returns {Map<string, {method: number, data: Uint8Array, size: number}>} */
function zipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error(DAMAGED);
  const entries = new Map();
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error(DAMAGED);
    const nameLength = view.getUint16(at + 28, true);
    const name = decodeText(bytes.subarray(at + 46, at + 46 + nameLength));
    const header = view.getUint32(at + 42, true);
    const start = header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true);
    entries.set(name, { method: view.getUint16(at + 10, true), size: view.getUint32(at + 24, true), data: bytes.subarray(start, start + view.getUint32(at + 20, true)) });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

/** @param {{method: number, data: Uint8Array, size: number}} entry */
async function inflate({ method, data, size }) {
  // A tiny file can unpack to gigabytes, whatever size it claims. Count while unpacking too.
  const tooLarge = 'This file is too large once unpacked.';
  if (size > LARGEST_UNPACKED) throw new Error(tooLarge);
  if (method === 0) return data;
  if (method !== 8) throw new Error('This file is compressed in a way that is not supported.');
  const stream = new Blob([/** @type {BlobPart} */ (data)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader(), parts = [];
  for (let total = 0; ;) {
    const { done, value } = await reader.read().catch(() => { throw new Error(DAMAGED); });
    if (done) break;
    total += value.length;
    if (total > LARGEST_UNPACKED) { reader.cancel().catch(() => {}); throw new Error(tooLarge); }
    parts.push(value);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}
