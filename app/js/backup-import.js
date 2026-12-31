// Read a portable Studio export locally. Only the selected records enter
// the account import. Neither the archive nor device profiles are uploaded.
import { readChoices } from './engine/fingering.js';
import { readFifths } from './fifths-progress.js';
import { readFolders } from './folders.js';
import { readGuitar } from './guitar-progress.js';
import { readHistory } from './history.js';
import starters from '../songs/index.json' with { type: 'json' };

const MB = 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true });
const encoder = new TextEncoder();
const byteLength = text => encoder.encode(text).length;
const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
const pieceName = /^(\d{1,10}(?:-\d{1,10}){3})\.piece$/;

function check(condition) {
  if (!condition) throw new Error('This backup is incomplete or damaged. Export a fresh copy from Studio.');
}

function parse(bytes) {
  try { return JSON.parse(decoder.decode(bytes)); }
  catch { check(false); }
}

// The portable exporter hashes the exact UTF-8 bytes through the last
// record's newline. Avoid reserializing JSON or normalizing Unicode.
async function verifiedBody(file) {
  if (!file?.name?.toLowerCase().endsWith('.mpsbackup')) throw new Error('Choose a Music Practice Studio backup (.mpsbackup).');
  // Web Crypto needs the complete input for a digest, unlike the streaming
  // desktop restore. Refuse oversized files before allocating the buffer.
  if (file.size > 64 * MB) throw new Error('Online import supports backups up to 64 MB. Open a larger backup in the downloaded Studio.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const start = bytes.lastIndexOf(10, bytes.length - 2) + 1;
  check(start && bytes.at(-1) === 10 && bytes.length - start < 1024);
  const trailer = parse(bytes.subarray(start));
  check(typeof trailer?.sha256 === 'string' && Object.keys(trailer).length === 1);
  const body = bytes.subarray(0, start);
  const digest = await crypto.subtle.digest('SHA-256', body);
  check(hex(new Uint8Array(digest)) === trailer.sha256);
  return body;
}

// Decode in complete base64 groups. Re-encoding detects missing padding,
// noncanonical trailing bits and whitespace that atob would otherwise skip.
function original({ name, type, lastModified, base64 }) {
  check(typeof type === 'string' && type.length <= 255 && Number.isSafeInteger(lastModified));
  check(typeof base64 === 'string' && base64.length && base64.length <= 4 * Math.ceil(20 * MB / 3));
  const parts = [], chunk = 4 * 8192;
  for (let i = 0; i < base64.length; i += chunk) {
    const part = base64.slice(i, i + chunk);
    let text;
    try { text = atob(part); } catch { check(false); }
    check(btoa(text) === part && (i + chunk >= base64.length || !part.endsWith('=')));
    const bytes = new Uint8Array(text.length);
    for (let n = 0; n < text.length; n++) bytes[n] = text.charCodeAt(n);
    parts.push(bytes);
  }
  const file = new File(parts, name, { type, lastModified });
  check(file.size <= 20 * MB);
  return file;
}

// Preserve reviewed notes, print comparisons and reversible corrections.
// Strip everything outside the portable song and scan report formats.
const musicFields = [
  'song', 'warnings', 'check', 'format', 'version', 'id', 'title', 'subtitle', 'composer', 'about',
  'tempo', 'bpm', 'sections', 'name', 'from', 'to', 'measures', 'number', 'time', 'key', 'clefs',
  'upper', 'lower', 'pickup', 'directions', 'kind', 'at', 'value', 'voices', 'staff', 'hand',
  'events', 'type', 'dots', 'tuplet', 'notes', 'hidden', 'pitch', 'tie', 'finger',
  'bars', 'rotation', 'page', 'box', 'left', 'top', 'right', 'bottom', 'method', 'fixes', 'flags', 'original',
];

function piece(id, data) {
  check(data.entry?.id === id);
  const { title, filename, composer, sheet, playable, rotation, scanPage } = data.entry;
  check(typeof title === 'string' && title.trim() && typeof filename === 'string' && filename && data.file?.name === filename);
  check(composer === undefined || typeof composer === 'string');
  check(sheet === undefined || sheet === 'pdf' || sheet === 'image');
  check(playable === undefined || typeof playable === 'boolean');
  check(rotation === undefined || [0, 1, 2, 3].includes(rotation));
  check(scanPage === undefined || (Number.isSafeInteger(scanPage) && scanPage > 0));
  const entry = JSON.stringify({ id, title, filename, composer, sheet, playable, rotation, scanPage });
  check(byteLength(entry) <= 16 * 1024);
  if (sheet) check(!!playable === !!data.music);
  let music;
  if (data.music) {
    const { song, warnings, check: report } = data.music;
    check(Array.isArray(song?.measures) && song.measures.length && Array.isArray(warnings) && warnings.every(w => typeof w === 'string'));
    const score = JSON.stringify({ song, warnings, check: report }, musicFields);
    check(byteLength(score) <= 8 * MB);
    music = JSON.parse(score);
  }
  return { entry: JSON.parse(entry), source: { file: original(data.file), music } };
}

/** @param {File} file */
export async function readStudioBackup(file) {
  const bytes = await verifiedBody(file);
  const first = bytes.indexOf(10);
  check(first > 0 && first < 1024);
  const header = parse(bytes.subarray(0, first));
  if (header?.format !== 'music-practice-studio' || header.version !== 1) {
    throw new Error('Choose a supported Music Practice Studio backup (.mpsbackup).');
  }
  check(typeof header.created === 'string' && Number.isFinite(Date.parse(header.created)));
  const names = new Set(), sources = new Map(), records = new Map(), entries = [];
  for (let start = first + 1; start < bytes.length;) {
    const end = bytes.indexOf(10, start);
    check(end > start && end - start < 36 * MB && names.size < 20000);
    const record = parse(bytes.subarray(start, end));
    const name = record?.name;
    check(typeof name === 'string' && name && !names.has(name) && record.data != null && !('sha256' in record));
    names.add(name);
    const match = pieceName.exec(name);
    if (match) {
      const id = 'local:' + match[1];
      if (record.data.removed !== id) {
        const { entry, source } = piece(id, record.data);
        entries.push(entry);
        sources.set(id, source);
      }
    } else if (['folders.json', 'guitar.json', 'fifths.json'].includes(name) ||
               /^(history|fingering)-[a-f0-9]{2,220}\.json$/.test(name)) {
      const limit = name === 'fifths.json' ? 1024 : name === 'guitar.json' ? MB / 2 : name.startsWith('history-') ? 4 * MB : MB;
      check(end - start <= limit + 512);
      records.set(name, record.data);
    }
    start = end + 1;
  }
  check(names.size);

  // Another installation can have extra built-in pieces. Keep progress only
  // for this app's catalogue and files present in the selected snapshot.
  const ids = new Set([...starters.map(piece => piece.id), ...sources.keys()]);
  const metadata = [];
  let rounds = 0;
  if (records.has('folders.json')) {
    const folders = readFolders(records.get('folders.json'));
    metadata.push(['folders', folders.map(f => ({ ...f, pieces: f.pieces.filter(id => ids.has(id)) }))]);
  }
  for (const id of ids) {
    const suffix = '-' + hex(encoder.encode(id)) + '.json';
    if (records.has('history' + suffix)) {
      const history = readHistory(records.get('history' + suffix));
      rounds += history.length;
      if (history.length) metadata.push([['history', id], history]);
    }
    if (records.has('fingering' + suffix)) {
      const fingers = readChoices(records.get('fingering' + suffix));
      if (Object.keys(fingers).length) metadata.push([['fingering', id], fingers]);
    }
  }
  const result = {
    entries, metadata, rounds,
    async read(id) {
      if (!sources.has(id)) throw new Error('This piece isn’t included in this backup.');
      return sources.get(id);
    },
  };
  if (records.has('fifths.json')) result.fifths = readFifths(records.get('fifths.json'));
  if (records.has('guitar.json')) {
    const guitar = records.get('guitar.json');
    check(typeof guitar === 'object' && !Array.isArray(guitar));
    const study = {};
    for (const key of ['history', 'course', 'scores']) if (Object.hasOwn(guitar, key)) study[key] = guitar[key];
    if (Object.keys(study).length) result.guitar = readGuitar(study);
  }
  return result;
}
