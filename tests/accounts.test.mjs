import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeFolders, scoreBlob, unpackScore } from '../app/js/cloud-library.js';
import { pendingRounds } from '../app/js/pending-rounds.js';

test('a reviewed score and its exact binary original travel together under one private object name', async () => {
  const original = new File([Uint8Array.from([0, 48, 255, 13, 60])], 'Pianó ♭.pdf', { lastModified: 450, type: 'application/pdf' });
  const music = { title: 'Practise ♭', warnings: ['Check accidentals'] };
  const blob = scoreBlob(original, music);
  assert.equal(blob.type, 'application/octet-stream');
  const result = await unpackScore(blob, original.name);
  assert.deepEqual(result.music, music);
  assert.equal(result.file.name, original.name);
  assert.equal(result.file.type, original.type);
  assert.equal(result.file.lastModified, 450);
  assert.deepEqual(await result.file.arrayBuffer(), await original.arrayBuffer());
  await assert.rejects(unpackScore(blob.slice(0, 6), 'broken.pdf'));
  assert.throws(() => scoreBlob({ size: 32 * 1024 * 1024 }, undefined), /32 MB/);
});

test('imported folders preserve existing assignments and omit unavailable guest pieces', () => {
  const old = [{ id: 'a', name: 'Solos', pieces: ['first-steps'] }];
  const incoming = [
    { id: 'b', name: 'Exercises', pieces: ['first-steps', 'local:1-2-3-4'] },
    { id: 'c', name: 'solos', pieces: ['local:1-2-3-5'] },
  ];
  const eligible = id => id !== 'local:1-2-3-4';
  const merged = mergeFolders(old, incoming, eligible);
  assert.deepEqual(merged, [
    { id: 'a', name: 'Solos', pieces: ['first-steps', 'local:1-2-3-5'] },
    { id: 'b', name: 'Exercises', pieces: [] },
  ]);
  assert.deepEqual(mergeFolders(merged, incoming, eligible), merged);
  assert.equal(old[0].pieces.length, 1);
});

test('pending practice persists by user and attempt without crossing guest, account or temporary piece boundaries', () => {
  const db = new Map();
  const storage = () => ({
    get length() { return db.size; },
    getItem: name => db.get(name), setItem: (key, data) => db.set(key, data),
    removeItem: key => db.delete(key), key: i => [...db.keys()][i],
  });
  const log = owner => pendingRounds(owner, storage);
  const attempt = { id: 'local:1-2-3-4', at: 250, from: 0, to: 0, hand: 'both', mode: 'manual',
    bpm: 75, hints: false, seconds: 30, total: 1, correct: 1, hardest: null, bars: [], rating: 'clean' };
  assert.equal(log('one').stage('first-steps', attempt), true);
  assert.equal(log(null).stage('first-steps', attempt), false);
  assert.equal(log('one').stage('session:10', attempt), false);
  assert.deepEqual(log('two').list(), []);
  assert.deepEqual(log(null).list(), []);
  assert.deepEqual(log('one').list(), [{ piece: 'first-steps', attempt }]);
  log('two').stage('first-steps', attempt);
  log('one').clear('first-steps');
  assert.equal(db.size, 1);
  log('two').drop(attempt.id);
  assert.equal(db.size, 0);
});
