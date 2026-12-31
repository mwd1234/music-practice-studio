import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudLibrary } from '../app/js/cloud-library.js';
import { HISTORY_LIMIT, withAttempt } from '../app/js/history.js';
import { fakeAccount } from './fake-account.mjs';

const owner = '2b0d7b3d-45d2-4f4a-9a9e-6a5f0c1d2e3f';
const piece = (n, title = 'Piece ' + n) => ({ id: 'local:1-2-3-' + n, title, filename: 'piece.pdf' });
const file = (text = 'notes') => new File([text], 'piece.pdf', { lastModified: 1 });
/** @returns {import('../app/js/history.js').Attempt} */
const round = (n, at = 1) => ({ id: 'local:7-7-7-' + n, at, from: 0, to: 0, hand: 'right', mode: 'learn', bpm: 60, hints: false,
  seconds: 30, total: 4, correct: 4, hardest: null, bars: [{ measure: 0, total: 4, correct: 4, wrong: 0 }] });
const ids = rounds => rounds.map(r => r.id);

test('a save that reached the account twice keeps the new file, and a deletion still finishes', async () => {
  const account = fakeAccount(), library = cloudLibrary(account.client, owner);
  account.faults.twice = () => true;
  await library.store(piece(1), file('first'));
  await library.store(piece(1, 'Renamed'), file('second'), undefined, true);
  assert.equal(account.files.size, 1);
  const saved = await library.read(piece(1).id);
  assert.equal(saved.entry.title, 'Renamed');
  assert.equal(await saved.file.text(), 'second');
  await library.addAttempt(piece(1).id, round(1, 1000));
  assert.deepEqual(ids(await library.history(piece(1).id)), [round(1).id]);
  await library.remove(piece(1).id);
  assert.equal(account.files.size, 0);
  assert.deepEqual(await library.list(), { entries: [], removed: [piece(1).id] });
});

test('a save still loses to a change from another device, without leaving its file behind', async () => {
  const account = fakeAccount(), one = cloudLibrary(account.client, owner), two = cloudLibrary(account.client, owner);
  await one.store(piece(1), file('first'));
  await two.read(piece(1).id);
  await one.store(piece(1), file('second'), undefined, true);
  await assert.rejects(two.store(piece(1), file('late'), undefined, true), /changed on another device/);
  await assert.rejects(two.remove(piece(1).id), /changed on another device/);
  await assert.rejects(one.store(piece(1), file('again')), /changed on another device/);
  assert.equal(account.files.size, 1);
  assert.equal(await (await two.read(piece(1).id)).file.text(), 'second');
});

test('after a lost reply, this device can save again, with or without more edits, and delete', async () => {
  const account = fakeAccount(), library = cloudLibrary(account.client, owner);
  const lose = async action => {
    account.faults.lost = kind => kind === 'piece';
    await assert.rejects(action, /connection|account/i);
    account.faults.lost = undefined;
  };
  await lose(library.store(piece(1), file('first')));
  await library.store(piece(1), file('first, edited'));
  await lose(library.store(piece(1), file('second'), undefined, true));
  await library.store(piece(1), file('second, edited'), undefined, true);
  assert.equal(await (await library.read(piece(1).id)).file.text(), 'second, edited');
  assert.equal(account.files.size, 1, 'no copies are left behind');
  await lose(library.store(piece(1), file('third'), undefined, true));
  await library.remove(piece(1).id);
  assert.equal(account.files.size, 0);
  // Another device's change still wins over this one's.
  const other = cloudLibrary(account.client, owner);
  await library.store(piece(2), file('first'));
  await lose(library.store(piece(2), file('second'), undefined, true));
  await other.read(piece(2).id);
  await other.store(piece(2), file('theirs'), undefined, true);
  await assert.rejects(library.store(piece(2), file('mine'), undefined, true), /changed on another device/);
});

test('an unfinished deletion does not hide the other pieces', async () => {
  const account = fakeAccount(), library = cloudLibrary(account.client, owner);
  await library.store(piece(1), file());
  await library.store(piece(2), file());
  account.faults.refuse = action => action === 'remove';
  await assert.rejects(library.remove(piece(1).id), /finish deleting/);
  const other = cloudLibrary(account.client, owner);
  assert.deepEqual((await other.list()).entries.map(e => e.id), [piece(2).id]);
  account.faults.refuse = undefined;
  await other.list();
  assert.equal(account.files.size, 1);
});

test('clearing history on a device with a fast clock does not discard later practice', async t => {
  const account = fakeAccount(), library = cloudLibrary(account.client, owner);
  await library.addAttempt('first-steps', round(1, 1000));
  await library.addAttempt('first-steps', round(2, 2000));
  t.mock.timers.enable({ apis: ['Date'], now: 9_000_000 });
  await library.clearHistory('first-steps');
  await library.addAttempt('first-steps', round(1, 1000));
  assert.deepEqual(await library.history('first-steps'), []);
  await library.addAttempt('first-steps', round(3, 3000));
  assert.deepEqual(ids(await library.history('first-steps')), [round(3).id]);
  await library.clearHistory('first-steps');
  await library.clearHistory('first-steps');
  await library.addAttempt('first-steps', round(3, 3000));
  assert.deepEqual(await library.history('first-steps'), []);
});

test('one guest piece that cannot be copied does not hold back the rest', async () => {
  const account = fakeAccount(), library = cloudLibrary(account.client, owner);
  const entries = [1, 2, 3].map(n => piece(n));
  const guest = { entries, metadata: [[['history', piece(3).id], [round(1, 1000)]], [['history', piece(1).id], [round(2, 1000)]]],
    fifths: { completed: [1], best: [] },
    async read(id) {
      if (id === piece(1).id) throw new Error('This piece is damaged.');
      return { file: file(id) };
    } };
  await assert.rejects(library.importGuest(guest), /^Error: Couldn’t copy “Piece 1”\. This piece is damaged\. Everything else was copied\.$/);
  assert.deepEqual((await library.list()).entries.map(e => e.id), [piece(2).id, piece(3).id]);
  assert.equal((await library.history(piece(3).id)).length, 1);
  assert.equal((await library.history(piece(1).id)).length, 0);
  assert.deepEqual((await library.fifths()).completed, [1]);
  assert.equal(await library.importGuest({ ...guest, read: async id => ({ file: file(id) }) }), 1);
  assert.equal((await library.history(piece(1).id)).length, 1);
});

test('a guest copy stops trying after three connection failures in a row', async () => {
  const account = fakeAccount(), library = cloudLibrary(account.client, owner);
  let uploads = 0;
  account.faults.refuse = action => action === 'upload' && ++uploads > 0;
  const guest = { entries: Array.from({ length: 9 }, (_, i) => piece(i + 1)), metadata: [], read: async id => ({ file: file(id) }) };
  await assert.rejects(library.importGuest(guest), /“Piece 1”, “Piece 2”, “Piece 3” and 6 more\. Your account/);
  assert.equal(uploads, 3);
});

test('a guest copy keeps the summary of older practice, unless that would drop rounds the account has', async () => {
  // A round a day, with enough for the oldest to be summarized instead of listed.
  const day = 86_400_000;
  let log = [];
  for (let i = 0; i < HISTORY_LIMIT + 50; i++) log = withAttempt(log, round(i + 1, (i + 100) * day));
  const summary = log.at(-1).checkpoint;
  const mastered = summary.clocks[0].slice(0, 6);
  const guest = { entries: [], metadata: [[['history', 'first-steps'], log]] };
  const later = cloudLibrary(fakeAccount().client, owner);
  await later.addAttempt('first-steps', round(900, 9000 * day));
  await later.importGuest(guest);
  const merged = await later.history('first-steps');
  assert.equal(merged[0].id, round(900).id);
  assert.equal(merged.length, HISTORY_LIMIT);
  assert.deepEqual(merged.at(-1).checkpoint.clocks[0].slice(0, 6), mastered);
  await later.importGuest(guest); // a retry changes nothing
  assert.deepEqual(await later.history('first-steps'), merged);

  const earlier = cloudLibrary(fakeAccount().client, owner);
  await earlier.addAttempt('first-steps', round(901, 5));
  await earlier.importGuest({ ...guest, metadata: [[['history', 'first-steps'], log.slice(-20)]] });
  assert.equal((await earlier.history('first-steps')).at(-1).id, round(901).id);
});
