import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { createApp } from '../scripts/serve.mjs';
import { HISTORY_LIMIT, withAttempt, readHistory } from '../app/js/history.js';
import { calibrationKeys } from '../app/js/input/profile.js';

const api = '/api/library', id = 'local:23-1-2-3', url = api + '/' + encodeURIComponent(id);
const host = 'localhost:8000', origin = 'http://' + host;
const file = { name: 'Été.pdf', type: 'application/pdf', lastModified: 123, base64: Buffer.from([0, 1, 2, 200, 255]).toString('base64') };
const entry = { id, title: 'Été', filename: file.name, sheet: 'pdf', playable: false, rotation: 0 };
const music = { song: { title: entry.title, id, measures: [{ number: '1' }] }, warnings: ['Check bar 1'] };

async function fixture(t) {
  let root, identity;
  t.after(async () => {
    if (!identity) return;
    const current = await lstat(root);
    assert.ok(current.isDirectory() && current.dev === identity.dev && current.ino === identity.ino && await realpath(root) === root);
    await rm(root, { recursive: true, maxRetries: 3 });
  });
  root = await mkdtemp(join(await realpath(tmpdir()), 'piano-library-test-'));
  t.diagnostic('Temporary library: ' + root);
  identity = await lstat(root);
  const libraryDir = join(root, 'private');
  return { libraryDir, root, server: createApp({ libraryDir }) };
}

// File symlinks can require Developer Mode on Windows. If unavailable, use
// a directory junction to exercise linked records without elevated privileges.
async function linkOutside(root, path, text) {
  const outside = join(root, 'outside');
  await mkdir(outside);
  const target = join(outside, 'external.txt');
  await writeFile(target, text);
  try { await symlink(target, path, 'file'); }
  catch (error) {
    if (process.platform !== 'win32' || !(error instanceof Error) || !('code' in error) || error.code !== 'EPERM') throw error;
    await symlink(outside, path, 'junction');
  }
  return target;
}

// Exercise the server's request listener without opening a port or touching
// the user's shared library. Each response resolves only after its write ends.
async function call(server, method = 'GET', path = api, data = null, overrides = {}) {
  const headers = { host, ...(method !== 'GET' && { origin }), 'x-piano-library': '1', 'content-type': 'application/json', ...overrides };
  const body = data === null ? [] : [Buffer.from(JSON.stringify(data))];
  const req = Object.assign(Readable.from(body), { method, url: path, headers, socket: { localPort: 8000 }, complete: true });
  /** @type {Promise<{status: number, data: any, headers: Record<string, string>}>} */
  const result = new Promise(resolve => {
    server.emit('request', req, {
      writeHead(status, headers) {
        return { end(bytes) {
          const data = headers['content-type'].startsWith('application/json') ? JSON.parse(bytes) : String(bytes);
          resolve({ status, data, headers });
        } };
      },
    });
  });
  return result;
}

test('only servers with an explicit private directory advertise or serve a shared library', async t => {
  const { server } = await fixture(t);
  const plain = createApp();
  assert.equal((await call(plain)).status, 404);
  assert.doesNotMatch((await call(plain, 'GET', '/')).data, /name="piano-library"/);
  for (const page of ['/', '/index.html']) {
    const { data, headers } = await call(server, 'GET', page);
    assert.match(data, /<meta name="piano-library" content="local">/);
    assert.equal(headers['x-frame-options'], 'DENY'); // No website may show Studio inside its own page.
    assert.equal(headers['x-content-type-options'], 'nosniff');
  }
  assert.throws(() => createApp({ libraryDir: 'app/private' }), /outside the web root/);
});

test('PDF, corrected notes, byte metadata and removal survive restarts without serving original bytes in the list', async t => {
  const { libraryDir, server } = await fixture(t);
  assert.deepEqual((await call(server)).data, { entries: [], removed: [] });
  assert.equal((await call(server, 'GET', url)).status, 404);
  const { revision } = (await call(server, 'POST', url, { entry, file })).data;
  assert.match(revision, /^[a-f\d]{64}$/);
  assert.deepEqual((await call(server, 'GET', url)).data, { entry, file, revision });
  const reviewed = { ...entry, playable: true, rotation: 2, scanPage: 3, composer: 'Student' };
  const record = { entry: reviewed, file, music };
  const updated = await call(server, 'POST', url, { ...record, update: true });
  assert.equal(updated.status, 200);
  const latest = { ...record, revision: updated.data.revision };
  assert.notEqual(latest.revision, revision);
  const again = createApp({ libraryDir });
  assert.deepEqual((await call(again, 'GET', url)).data, latest);
  const list = await call(again);
  assert.deepEqual(list.data, { entries: [reviewed], removed: [] });
  assert.equal(list.headers['cache-control'], 'no-store');
  assert.equal(list.headers['access-control-allow-origin'], undefined);
  assert.equal((await call(again, 'POST', url, { entry, file })).status, 409);
  assert.deepEqual((await call(server, 'GET', url)).data, latest);
  assert.equal((await call(server, 'DELETE', url)).status, 200);
  const final = createApp({ libraryDir });
  assert.deepEqual((await call(final)).data, { entries: [], removed: [id] });
  assert.equal((await call(final, 'GET', url)).status, 410);
  assert.equal((await call(final, 'DELETE', url)).status, 200);
  for (const update of [true, false]) assert.equal((await call(final, 'POST', url, { entry, file, update })).status, 410);
  const files = await readdir(libraryDir);
  assert.equal(files.length, 1);
  assert.equal((await readFile(join(libraryDir, files[0]), 'utf8')).trim(), JSON.stringify({ removed: id }));
});

test('two migrations cannot both create the same ID and stale updates cannot undo deletion', async t => {
  const { server, libraryDir } = await fixture(t);
  const other = createApp({ libraryDir });
  const record = { entry: { id, title: 'Practice', filename: 'notes.mid' }, file: { ...file, name: 'notes.mid', type: '' } };
  const post = (app, update = false) => call(app, 'POST', url, { ...record, update });
  const attempts = await Promise.all([post(server), post(other)]);
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
  const { revision, ...saved } = (await call(other, 'GET', url)).data;
  assert.deepEqual(saved, record);
  await Promise.all([post(server, true), call(other, 'DELETE', url)]);
  assert.equal((await post(server, true)).status, 410);
  assert.deepEqual((await call(other)).data.removed, [id]);
});

test('an older window cannot replace notes that were corrected after it opened the score', async t => {
  const { server } = await fixture(t);
  const save = (title, revision) => call(server, 'POST', url, { entry: { ...entry, title }, file, update: true, revision });
  const { revision } = (await call(server, 'POST', url, { entry, file })).data;
  const corrected = await save('Corrected', revision);
  assert.equal(corrected.status, 200);
  const stale = await save('Stale', revision);
  assert.equal(stale.status, 409);
  assert.match(stale.data.error, /changed in another window/);
  assert.equal((await call(server, 'GET', url)).data.entry.title, 'Corrected');
  // The window that made the correction can keep going, and so can one that opens it again.
  assert.equal((await save('Again', corrected.data.revision)).status, 200);
  assert.equal((await save('Reopened', (await call(server, 'GET', url)).data.revision)).status, 200);
  assert.equal((await save('Bad', 'abc')).status, 400);
});

test('saving again after a lost reply is accepted, because the first try had arrived', async t => {
  const { server } = await fixture(t);
  const save = (title, revision) => call(server, 'POST', url, { entry: { ...entry, title }, file, update: true, revision });
  const { revision } = (await call(server, 'POST', url, { entry, file })).data;
  const first = await save('Corrected', revision), again = await save('Corrected', revision);
  assert.equal(again.status, 200, JSON.stringify(again.data));
  assert.equal(again.data.revision, first.data.revision);
  assert.equal((await save('Different', revision)).status, 409);
});

test('an open copy of Studio undoes a restore that another copy left unfinished before it saves', async t => {
  const { server, libraryDir } = await fixture(t);
  const path = api + '/history/first-steps';
  const round = n => ({ id: 'local:9-9-9-' + n, at: 1000 + n, from: 0, to: 0, hand: 'both', mode: 'manual', bpm: 75, hints: false,
    seconds: 30, total: 1, correct: 1, hardest: null, bars: [], rating: 'clean' });
  await call(server, 'POST', url, { entry, file });
  await call(server, 'POST', path, round(1));
  const before = (await readdir(libraryDir)).sort(), stage = join(libraryDir, '.studio-Ab12Cd');
  assert.equal(before.length, 2);
  async function cutOff() {
    await mkdir(join(stage, 'prior'), { recursive: true });
    await writeFile(join(stage, 'plan.json'), JSON.stringify({ before, incoming: ['folders.json'] }));
    await writeFile(join(stage, 'folders.json'), '[]');
    for (const name of before) await rename(join(libraryDir, name), join(stage, 'prior', name));
  }
  await cutOff();
  assert.equal((await call(server, 'POST', path, round(2))).status, 200);
  assert.deepEqual((await call(server, 'GET', path)).data.history.map(r => r.id).sort(), [round(1).id, round(2).id]);
  await cutOff();
  assert.deepEqual((await call(server)).data.entries, [entry]);
  assert.deepEqual((await readdir(libraryDir)).sort(), before);
});

test('one damaged file is reported without hiding the other pieces', async t => {
  const { server, libraryDir } = await fixture(t);
  await call(server, 'POST', url, { entry, file });
  await writeFile(join(libraryDir, '5-5-5-5.piece'), '{"id":"local:5-5');
  assert.deepEqual((await call(server)).data, { entries: [entry], removed: [], damaged: ['5-5-5-5.piece'] });
  assert.equal(await readFile(join(libraryDir, '5-5-5-5.piece'), 'utf8'), '{"id":"local:5-5');
});

test('two copies of Studio open on one library save every round', async t => {
  const { libraryDir } = await fixture(t);
  const script = `import { createApp } from './scripts/serve.mjs';
    const server = createApp({ libraryDir: process.argv[1] });
    server.listen(0, '127.0.0.1', () => console.log(server.address().port));`;
  const ports = await Promise.all([1, 2].map(async () => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, libraryDir], {
      cwd: new URL('../', import.meta.url), stdio: ['ignore', 'pipe', 'inherit'], timeout: 40_000 });
    t.after(async () => { if (child.exitCode === null) { child.kill(); await once(child, 'exit'); } });
    return Number(String((await once(child.stdout, 'data'))[0]));
  }));
  // A crash can also leave its lock behind.
  await mkdir(libraryDir, { recursive: true });
  const { pid } = spawnSync(process.execPath, ['-e', '']);
  await writeFile(join(libraryDir, '.studio-lock'), pid + ' crashed');
  const path = api + '/history/first-steps';
  const statuses = await Promise.all(Array.from({ length: 40 }, async (_, i) => {
    const base = 'http://127.0.0.1:' + ports[i % 2];
    const round = { id: 'local:9-9-9-' + i, at: 1000 + i, from: 0, to: 0, hand: 'both', mode: 'manual', bpm: 75, hints: false,
      seconds: 30, total: 1, correct: 1, hardest: null, bars: [], rating: 'clean' };
    const response = await fetch(base + path, { method: 'POST', body: JSON.stringify(round),
      headers: { origin: base, 'x-piano-library': '1', 'content-type': 'application/json' } });
    return response.status;
  }));
  assert.deepEqual([...new Set(statuses)], [200]);
  const { history } = (await call(createApp({ libraryDir }), 'GET', path)).data;
  assert.equal(history.length, 40);
  assert.deepEqual((await readdir(libraryDir)).filter(name => name.startsWith('.')), []);
});

test('library access requires a local host, an app header and matching origin for writes', async t => {
  const { server } = await fixture(t);
  for (const method of ['GET', 'POST', 'DELETE']) {
    for (const headers of [{ 'x-piano-library': undefined }, { origin: 'null' }, { origin: 'http://localhost:8001' },
      { host: 'example.com:8000', origin: 'http://example.com:8000' }, { host: 'localhost:9999', origin: 'http://localhost:9999' }]) {
      assert.equal((await call(server, method, url, null, headers)).status, 403);
    }
  }
  for (const method of ['POST', 'DELETE']) assert.equal((await call(server, method, url, null, { origin: undefined })).status, 403);
  assert.equal((await call(server, 'GET', api, null, { host: '127.0.0.1:8000' })).status, 200);
});

test('bad paths, damaged records, oversized uploads and symlinks cannot replace or expose data', async t => {
  const { server, libraryDir, root } = await fixture(t);
  for (const path of ['..%2Ftest', '%', 'local%3A23-1-2-3%2Fother', 'local:23-1-2-3.piece', 'file:score']) {
    assert.equal((await call(server, 'GET', api + '/' + path)).status, 400);
  }
  assert.equal((await call(server, 'POST', url, { entry, file }, { 'content-length': '50000000' })).status, 413);
  assert.equal((await call(server, 'POST', url, { entry, file }, { 'content-type': 'text/plain' })).status, 415);
  for (const bad of [{ entry: { ...entry, id: 'local:1-2-3-4' }, file }, { entry, file: { ...file, base64: 'not base64!' } },
    { entry, file, update: 'yes' }, { entry: { ...entry, playable: true }, file }]) {
    assert.equal((await call(server, 'POST', url, bad)).status, 400);
  }
  assert.deepEqual(await readdir(libraryDir), []);
  const target = await linkOutside(root, join(libraryDir, '23-1-2-3.piece'), 'unrelated document');
  const result = await call(server, 'GET', url);
  assert.notEqual(result.status, 200);
  assert.ok(!JSON.stringify(result.data).includes('unrelated document'));
  assert.deepEqual((await call(server)).data, { entries: [], removed: [] });
  assert.equal(await readFile(target, 'utf8'), 'unrelated document');
});

test('folders are shared separately from private scores and deleting a folder never deletes its music', async t => {
  const { server, libraryDir } = await fixture(t);
  const path = api + '/folders';
  const edit = change => call(server, 'POST', path, change);
  const list = async () => (await call(createApp({ libraryDir }), 'GET', path)).data.folders;
  assert.deepEqual((await list()).map(f => f.name), ['Hymns', 'Disney']);
  assert.deepEqual(await readdir(libraryDir), [], 'reading a library never creates metadata');
  await call(server, 'POST', url, { entry, file });
  const bytes = await readFile(join(libraryDir, '23-1-2-3.piece'));
  const results = await Promise.all([
    edit({ type: 'create', folder: 'a', name: '  Morning    pieces  ' }),
    edit({ type: 'create', folder: 'b', name: 'Duets' }),
  ]);
  assert.ok(results.every(r => r.status === 200));
  // Both writes must survive, whichever request arrived at the server first.
  assert.deepEqual((await list()).map(f => [f.id, f.name]).sort(), [
    ['a', 'Morning pieces'], ['b', 'Duets'], ['disney', 'Disney'], ['hymns', 'Hymns'],
  ]);
  assert.equal((await edit({ type: 'move', folder: 'a', piece: id })).status, 200);
  assert.equal((await edit({ type: 'move', folder: 'b', piece: id })).status, 200);
  await edit({ type: 'rename', folder: 'b', name: 'Favorites' });
  const folders = await list();
  assert.deepEqual(folders.filter(f => f.pieces.includes(id)), [{ id: 'b', name: 'Favorites', pieces: [id] }]);
  await edit({ type: 'delete', folder: 'b' });
  assert.ok(!(await list()).some(f => f.pieces.includes(id)));
  assert.deepEqual(await readFile(join(libraryDir, '23-1-2-3.piece')), bytes);
  await edit({ type: 'move', folder: 'hymns', piece: id });
  await call(server, 'DELETE', url);
  assert.ok(!(await list()).some(f => f.pieces.includes(id)));
  assert.equal((await edit({ type: 'move', folder: 'hymns', piece: id })).status, 404);
});

test('folder changes require same-origin access and valid names, pieces and destination IDs', async t => {
  const { server, root, libraryDir } = await fixture(t);
  const path = api + '/folders';
  const change = { type: 'create', folder: 'valid', name: 'Favorites' };
  assert.equal((await call(server, 'POST', path, change, { origin: 'null' })).status, 403);
  assert.equal((await call(server, 'GET', path, null, { 'x-piano-library': undefined })).status, 403);
  for (const invalid of [
    { ...change, name: '  ' }, { ...change, name: 'HYMNS' }, { ...change, name: 'Unfiled' },
    { ...change, name: 'x'.repeat(61) }, { ...change, folder: '../outside' }, { ...change, folder: 'hymns' },
    { type: 'delete', folder: 'all' }, { type: 'move', folder: 'hymns', piece: 'session:not-saved' },
    { type: 'move', folder: 'deleted', piece: 'practice' }, { type: 'rename', folder: 'disney', name: 'hymns' },
  ]) assert.equal((await call(server, 'POST', path, invalid)).status, 400);
  assert.deepEqual(await readdir(libraryDir), []);
  const target = await linkOutside(root, join(libraryDir, 'folders.json'), 'plain text outside library');
  assert.notEqual((await call(server, 'POST', path, change)).status, 200);
  assert.equal(await readFile(target, 'utf8'), 'plain text outside library');
});

test('circle progress merges across profiles and only saves lesson indices and quiz highs', async t => {
  const { libraryDir, server } = await fixture(t);
  const path = api + '/fifths';
  const load = async () => (await call(createApp({ libraryDir }), 'GET', path)).data.progress;
  const save = change => call(server, 'POST', path, change);
  assert.deepEqual(await load(), { completed: [], best: Array(5).fill(null) });
  assert.deepEqual(await readdir(libraryDir), []);
  const attempts = await Promise.all([
    save({ completed: [12, 0], best: [0, null, 5] }),
    save({ completed: [0, 3], best: [null, 3, 1, null, 4] }),
  ]);
  assert.ok(attempts.every(r => r.status === 200));
  const expected = { completed: [0, 3, 12], best: [0, 3, 5, null, 4] };
  assert.deepEqual((await save({ completed: [0], best: [null, 1] })).data, { ok: true, progress: expected });
  assert.deepEqual(await load(), expected);
  assert.equal((await call(server, 'DELETE', path)).status, 405);
  assert.equal((await call(server, 'POST', path, expected, { origin: 'null' })).status, 403);
  assert.equal((await save({ ...expected, text: 'x'.repeat(1024) })).status, 413);
  for (const patch of [
    { completed: [-1] }, { completed: [13] }, { completed: [1, 1] }, { completed: ['1'] },
    { best: [null, -1] }, { best: [3.5] }, { best: [6] }, { best: Array(6).fill(0) },
    { answers: ['G'] }, { best: { 0: 3 } }, { completed: null },
  ]) assert.equal((await save({ ...expected, ...patch })).status, 400);
  assert.deepEqual(await readdir(libraryDir), ['fifths.json']);
  assert.deepEqual(JSON.parse(await readFile(join(libraryDir, 'fifths.json'), 'utf8')), expected);
});

test('circle chord checks merge independently of quiz scores without retaining mic data', async t => {
  const { libraryDir, server } = await fixture(t);
  const path = api + '/fifths';
  const save = change => call(server, 'POST', path, change);
  const legacy = { completed: [3], best: [null, 2, null, null, null] };
  assert.deepEqual((await save(legacy)).data.progress, legacy);
  assert.deepEqual((await save({ ...legacy, played: [] })).data.progress, legacy);

  // Two offline profiles practiced overlapping sets, before doing the quiz.
  const attempts = await Promise.all([
    save({ completed: [], best: [], played: [12, 0] }),
    save({ completed: [], best: [], played: [4, 0] }),
  ]);
  assert.ok(attempts.every(r => r.status === 200));
  const expected = { ...legacy, played: [0, 4, 12] };
  assert.deepEqual((await call(createApp({ libraryDir }), 'GET', path)).data.progress, expected);
  for (const update of [legacy, { ...legacy, played: [] }, { ...legacy, played: [4] }]) {
    assert.deepEqual((await save(update)).data.progress, expected);
  }
  for (const played of [null, {}, 1, [13], [-1], [1.5], ['1'], [1, 1], [{ lesson: 0, notes: [] }]]) {
    assert.equal((await save({ ...legacy, played })).status, 400);
  }
  assert.equal((await save({ ...expected, events: [] })).status, 400);
  assert.deepEqual(await readdir(libraryDir), ['fifths.json']);
  assert.deepEqual(JSON.parse(await readFile(join(libraryDir, 'fifths.json'), 'utf8')), expected);
});

const calibrationUrl = api + '/calibration';
const profile = {
  cents: -8, noise: 0.001,
  keys: calibrationKeys.map(midi => [midi, 1000, 410, 230, 90, 50, 20, 10, 0, 0, 0]),
};
const calibration = { version: 1, enabled: true, profile };

test('one shared piano calibration survives restarts and stale migrations cannot undo forgetting', async t => {
  const { libraryDir, server } = await fixture(t);
  const other = createApp({ libraryDir });
  const load = async () => (await call(createApp({ libraryDir }), 'GET', calibrationUrl)).data;
  const save = (app, revision, calibration) => call(app, 'POST', calibrationUrl, { revision, calibration });
  assert.deepEqual(await load(), { revision: 0, calibration: null });
  assert.deepEqual(await readdir(libraryDir), []);
  const writes = await Promise.all([save(server, 0, calibration), save(other, 0, calibration)]);
  assert.deepEqual(writes.map(r => r.status).sort(), [200, 409]);
  assert.deepEqual(writes.find(r => r.status === 200).data, { ok: true, revision: 1, calibration });
  assert.deepEqual(await load(), { revision: 1, calibration });
  const paused = { ...calibration, enabled: false };
  assert.equal((await save(other, 1, paused)).status, 200);
  assert.equal((await save(server, 1, null)).status, 409);
  assert.deepEqual(await load(), { revision: 2, calibration: paused });
  assert.equal((await save(server, 2, null)).status, 200);
  assert.equal((await save(other, 0, calibration)).status, 409);
  assert.equal((await save(other, 2, calibration)).status, 409);
  assert.deepEqual(await load(), { revision: 3, calibration: null });
  assert.deepEqual(await readdir(libraryDir), ['calibration.json']);
  assert.deepEqual(JSON.parse(await readFile(join(libraryDir, 'calibration.json'), 'utf8')), await load());
  assert.deepEqual((await save(other, 3, null)).data, { ok: true, revision: 4, calibration: null });
  assert.equal((await save(server, 4, calibration)).status, 200);
  assert.deepEqual((await call(server)).data, { entries: [], removed: [] });
});

test('calibration accepts only a complete set of bounded measurements and a valid revision', async t => {
  const { libraryDir, server } = await fixture(t);
  const initial = { revision: 0, calibration };
  const save = (value, headers = {}) => call(server, 'POST', calibrationUrl, value, headers);
  assert.equal((await call(createApp(), 'GET', calibrationUrl)).status, 404);
  assert.equal((await call(server, 'DELETE', calibrationUrl)).status, 405);
  assert.equal((await call(server, 'GET', calibrationUrl, null, { 'x-piano-library': undefined })).status, 403);
  assert.equal((await save(initial, { origin: 'null' })).status, 403);
  assert.equal((await save({ ...initial, padding: 'x'.repeat(4096) })).status, 413);
  for (const value of [
    { calibration }, { revision: 0 }, { ...initial, revision: -1 }, { ...initial, revision: '0' },
    { ...initial, audio: 'extra' }, { revision: 0, calibration: { ...calibration, device: 'extra' } },
    { revision: 0, calibration: { ...calibration, enabled: 1 } },
    { revision: 0, calibration: { ...calibration, profile: { ...profile, audio: [] } } },
    { revision: 0, calibration: { ...calibration, profile: { ...profile, keys: [] } } },
  ]) assert.equal((await save(value)).status, 400);
  assert.deepEqual(await readdir(libraryDir), []);
  const path = join(libraryDir, 'calibration.json');
  const broken = JSON.stringify({ revision: 1, calibration: { ...calibration, version: 2 } });
  await writeFile(path, broken);
  assert.notEqual((await call(server, 'GET', calibrationUrl)).status, 200);
  assert.notEqual((await save(initial)).status, 200);
  assert.equal(await readFile(path, 'utf8'), broken);
});

const historyUrl = api + '/history/' + encodeURIComponent(id);
const includedUrl = api + '/history/first-steps';
/** @type {import('../app/js/history.js').Attempt} */
const round = {
  id: 'local:0-1-2-3', at: 1_700_000_000_000, from: 1, to: 2, hand: 'right', mode: 'learn',
  bpm: 60, hints: true, total: 5, correct: 4, hardest: 2, seconds: 10,
  bars: [{ measure: 1, total: 2, correct: 2, wrong: 0 }, { measure: 2, total: 3, correct: 2, wrong: 2 }],
  plan: { from: 0, to: 3, focus: 2, hand: 'right', startHand: 'both', stage: 0, streak: 0, bpm: 55, mode: 'learn' },
};

test('practice history merges concurrent rounds, ignores retries and never rewrites the sheet', async t => {
  const { server, libraryDir } = await fixture(t);
  const other = createApp({ libraryDir });
  const list = async (path = historyUrl) => (await call(createApp({ libraryDir }), 'GET', path)).data.history;
  assert.deepEqual(await list(includedUrl), []);
  assert.deepEqual(await readdir(libraryDir), []);
  await call(server, 'POST', url, { entry: { ...entry, playable: true }, file, music });
  const sheet = join(libraryDir, '23-1-2-3.piece');
  const bytes = await readFile(sheet);
  const rhythm = { ...round, id: 'local:1-1-2-3', at: round.at + 1, mode: 'rhythm', hints: false, assistance: 3 };
  const manual = { ...round, id: 'local:2-1-2-3', at: round.at + 2, mode: 'manual',
    total: 1, correct: 1, rating: 'clean', hardest: null, bars: [], seconds: 0 };
  const saved = await Promise.all([
    call(other, 'POST', historyUrl, rhythm), call(server, 'POST', historyUrl, round),
    call(server, 'POST', includedUrl, manual),
  ]);
  assert.deepEqual(saved.map(r => r.status), [200, 200, 200]);
  await call(other, 'POST', historyUrl, { ...round, bpm: 120 });
  assert.deepEqual(await list(), [rhythm, round]);
  assert.deepEqual(await list(includedUrl), [manual]);
  assert.deepEqual(await readFile(sheet), bytes);
  assert.deepEqual((await call(server, 'DELETE', historyUrl)).data, { ok: true });
  assert.deepEqual(await list(), []);
  assert.deepEqual(await readFile(sheet), bytes);
  assert.deepEqual(await list(includedUrl), [manual]);
  await call(server, 'DELETE', includedUrl);
  await call(server, 'POST', historyUrl, round);
  assert.equal((await call(other, 'DELETE', url)).status, 200);
  assert.equal((await call(server, 'POST', historyUrl, round)).status, 410);
  assert.deepEqual(await readdir(libraryDir), ['23-1-2-3.piece']);
});

test('invalid, oversized or cross-origin practice records do not affect the library', async t => {
  const { server, libraryDir, root } = await fixture(t);
  const save = (data, headers = {}) => call(server, 'POST', includedUrl, data, headers);
  assert.equal((await call(server, 'GET', includedUrl, null, { 'x-piano-library': undefined })).status, 403);
  assert.equal((await save(round, { origin: 'null' })).status, 403);
  assert.equal((await save(round, { 'content-length': '900000' })).status, 413);
  assert.equal((await call(server, 'POST', historyUrl, round)).status, 404);
  for (const piece of ['..%2Fx', 'session%3Abcd', 'local:bad', '']) {
    assert.equal((await call(server, 'POST', api + '/history/' + piece, round)).status, 400);
  }
  for (const bad of [
    { id: 'name' }, { seconds: -1 }, { to: 0 }, { from: 0.5 }, { correct: 6 }, { at: 'yesterday' },
    { mode: 'listen' }, { mode: 'manual', rating: 'clean' }, { hardest: 5 }, { bars: [] },
    { mode: 'rhythm', assistance: 4 }, { mode: 'rhythm', assistance: 3, hints: true },
    { bars: [round.bars[0], { ...round.bars[1], measure: 1 }] },
    { plan: { ...round.plan, stage: 4 } }, { plan: { ...round.plan, focus: 4 } },
  ]) assert.equal((await save({ ...round, ...bad })).status, 400);
  assert.deepEqual(await readdir(libraryDir), []);
  assert.equal((await save({ ...round, recording: 'ignored' })).status, 200);
  assert.deepEqual((await call(server, 'GET', includedUrl)).data.history, [round]);
  const [name] = await readdir(libraryDir);
  await call(server, 'DELETE', includedUrl);
  const target = await linkOutside(root, join(libraryDir, name), 'external file');
  assert.notEqual((await save(round)).status, 200);
  assert.equal(await readFile(target, 'utf8'), 'external file');
});

test('finger choices merge across browsers, survive clearing history and leave the saved score intact', async t => {
  const { libraryDir, server } = await fixture(t);
  const other = createApp({ libraryDir });
  const path = api + '/fingering/' + encodeURIComponent(id);
  const first = { key: 'left/0/0/48', finger: 3 }, second = { key: 'right/0/0/72', finger: 2 };
  assert.equal((await call(server, 'POST', path, first)).status, 404);
  await call(server, 'POST', url, { entry: { ...entry, playable: true }, file, music });
  const sheet = join(libraryDir, '23-1-2-3.piece');
  const bytes = await readFile(sheet);
  assert.deepEqual((await call(server, 'GET', path)).data.choices, {});
  const writes = await Promise.all([call(server, 'POST', path, first), call(other, 'POST', path, second)]);
  assert.deepEqual(writes.map(write => write.status), [200, 200]);
  assert.equal((await call(server, 'POST', path, { ...second, finger: 6 })).status, 400);
  assert.equal((await call(server, 'POST', path, first, { origin: 'null' })).status, 403);
  await call(server, 'DELETE', historyUrl);
  assert.deepEqual((await call(other, 'GET', path)).data.choices, { [first.key]: 3, [second.key]: 2 });
  await call(server, 'POST', path, { ...first, finger: null });
  assert.deepEqual((await call(createApp({ libraryDir }), 'GET', path)).data.choices, { [second.key]: 2 });
  assert.deepEqual(await readFile(sheet), bytes);
  await call(server, 'DELETE', url);
  assert.equal((await call(other, 'POST', path, first)).status, 410);
  assert.deepEqual(await readdir(libraryDir), ['23-1-2-3.piece']);
});

test('practice retention keeps the newest complete rounds within both limits', () => {
  let history = [];
  for (let n = 0; n < HISTORY_LIMIT + 3; n++) {
    history = withAttempt(history, { ...round, at: round.at + n, id: 'local:1-2-3-' + n });
  }
  assert.equal(history.length, HISTORY_LIMIT);
  assert.equal(history.at(-1).at, round.at + 3);
  assert.deepEqual(readHistory(history), history);
  const bars = Array.from({ length: 4096 }, (_, measure) => ({ measure, total: 1, correct: 1, wrong: 0 }));
  for (let n = 0; n < 10; n++) {
    history = withAttempt(history, { ...round, id: 'local:9-2-3-' + n, at: round.at + 1_000 + n,
      from: 0, to: 4095, bars, hardest: null, total: bars.length, correct: bars.length });
  }
  assert.equal(history.length, 8);
  assert.ok(history.every(r => r.bars.length === 4096));
});
