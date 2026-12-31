import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { readStudioBackup } from '../app/js/backup-import.js';
import starters from '../scripts/starter-pieces.json' with { type: 'json' };

const header = { format: 'music-practice-studio', version: 1, created: '2026-11-01T09:00:00.000Z' };
const id = 'local:1-2-3-4';
const entry = { id, title: 'Étude 🎹', filename: 'Étude.pdf', sheet: 'pdf', playable: true, rotation: 1, scanPage: 2 };
const music = {
  song: {
    format: 'piano-practice/song', version: 1, id, title: entry.title, tempo: { bpm: 60 },
    measures: [{ number: '1', voices: [{ staff: 'upper', events: [{ type: 'whole', notes: [{ pitch: 'E4', finger: 3 }] }] }] }],
  },
  warnings: ['Review this measure'],
  check: { bars: [{ method: 'image', fixes: ['Corrected'], flags: [], original: { number: '1' } }] },
};
// Extend past a base64 chunk boundary and include non-text bytes.
const bytes = Buffer.alloc(24577, 0xfe);
const source = { name: entry.filename, type: 'application/pdf', lastModified: 1720000000000, base64: bytes.toString('base64') };
const piece = { name: '1-2-3-4.piece', data: { entry, file: source, music } };
const attempt = {
  id: 'local:8-8-8-8', at: 1700000000000, from: 1, to: 1, hand: 'both', mode: 'learn',
  bpm: 60, hints: true, total: 2, correct: 2, hardest: 1, seconds: 10,
  bars: [{ measure: 1, total: 2, correct: 2, wrong: 0 }],
};
const fingers = { 'right/0/0/64': 3 };
const meta = (kind, pieceId, data) => ({ name: kind + '-' + Buffer.from(pieceId).toString('hex') + '.json', data });
const file = text => new File([text], 'Studio.mpsbackup');
function archive(records, first = header) {
  const body = [first, ...records].map(value => JSON.stringify(value) + '\n').join('');
  return body + JSON.stringify({ sha256: createHash('sha256').update(body).digest('hex') }) + '\n';
}

test('a local backup yields original bytes, reviewed notes and eligible history in the guest import format', async () => {
  const removed = 'local:4-3-2-1', folders = [{ id: 'one', name: 'Lessons', pieces: [id, 'first-steps', 'private', removed] }];
  const course = { lesson: 'first-fret', at: 0, best: {}, strummed: [] };
  const contents = await readStudioBackup(file(archive([
    meta('history', id, [{ ...attempt, extra: 42 }]),
    meta('fingering', id, fingers),
    { name: 'folders.json', data: folders },
    meta('history', 'first-steps', [attempt]),
    meta('history', 'private', [attempt]),
    meta('history', removed, [attempt]),
    meta('fingering', 'private', fingers),
    { name: '4-3-2-1.piece', data: { removed } },
    { name: 'calibration.json', data: { revision: 1 } },
    { name: 'guitar.json', data: { course, calibration: { at: 5, value: null }, corrections: { at: 6, value: [] } } },
    { name: 'fifths.json', data: { completed: [3], played: [0], best: [2] } },
    { name: 'unrelated.json', data: { notes: 'ignore' } },
    { ...piece, data: { ...piece.data, entry: { ...entry, extra: 1 }, music: { ...music, extra: 2 } } },
  ])));
  assert.deepEqual(contents.entries, [entry]);
  assert.equal(contents.rounds, 2);
  assert.deepEqual(contents.metadata, [
    ['folders', [{ ...folders[0], pieces: [id, 'first-steps'] }]],
    [['history', 'first-steps'], [attempt]],
    [['history', id], [attempt]],
    [['fingering', id], fingers],
  ]);
  assert.deepEqual(contents.guitar, { course });
  assert.deepEqual(contents.fifths.completed, [3]);
  assert.deepEqual(contents.fifths.played, [0]);
  assert.equal(contents.fifths.best[0], 2);
  const saved = await contents.read(id);
  assert.deepEqual(saved.music, music);
  assert.equal(saved.file.name, entry.filename);
  assert.equal(saved.file.lastModified, source.lastModified);
  assert.equal(saved.file.type, source.type);
  assert.deepEqual(Buffer.from(await saved.file.arrayBuffer()), bytes);
  await assert.rejects(contents.read(removed));
});

test('backup import keeps folders, practice and fingering for every public edition separately', async () => {
  const ids = [...starters, 'unknown-edition'];
  const folder = { id: 'scores', name: 'Scores', pieces: ids };
  const records = ids.flatMap((key, i) => [
    meta('history', key, [{ ...attempt, bpm: 60 + i }]),
    meta('fingering', key, { 'right/0/0/64': i % 5 + 1 }),
  ]);
  const contents = await readStudioBackup(file(archive([{ name: 'folders.json', data: [folder] }, ...records])));
  assert.deepEqual(contents.entries, []);
  assert.equal(contents.rounds, starters.length);
  assert.deepEqual(contents.metadata, [
    ['folders', [{ ...folder, pieces: starters }]],
    ...starters.flatMap((key, i) => [
      [['history', key], [{ ...attempt, bpm: 60 + i }]],
      [['fingering', key], { 'right/0/0/64': i % 5 + 1 }],
    ]),
  ]);
});

test('a calibration-only backup offers no uploads or account progress', async () => {
  const contents = await readStudioBackup(file(archive([
    { name: 'guitar.json', data: { corrections: { at: 1, value: [] } } },
    { name: 'calibration.json', data: { revision: 1, calibration: null } },
  ])));
  assert.deepEqual(contents.entries, []);
  assert.deepEqual(contents.metadata, []);
  assert.equal(contents.rounds, 0);
  assert.equal(contents.guitar, undefined);
});

test('verify the checksum, record identities and size before offering to import', async () => {
  const intact = archive([piece]);
  for (const damaged of [
    intact.replace('Étude', 'Edited'), intact.slice(0, -1), intact + '{}\n', archive([]),
    archive([piece], { ...header, version: 2 }), archive([piece, piece]),
    archive([{ ...piece, name: '5-6-7-8.piece' }]),
    archive([{ ...piece, data: { entry, file: source } }]),
    archive([{ ...piece, data: { ...piece.data, file: { ...source, base64: 'YWJj===' } } }]),
    archive([meta('fingering', 'first-steps', { 'left/2/3/5': 8 })]),
  ]) await assert.rejects(readStudioBackup(file(damaged)), Error);
  const tooLarge = file('');
  Object.defineProperty(tooLarge, 'size', { value: 64 * 1024 * 1024 + 1 });
  tooLarge.arrayBuffer = () => assert.fail('Oversized backup was opened');
  await assert.rejects(readStudioBackup(tooLarge), /64 MB/);
});
