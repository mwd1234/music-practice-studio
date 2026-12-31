import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { createApp } from '../scripts/serve.mjs';
import { calibrationKeys } from '../app/js/input/profile.js';

const host = 'localhost:8000', endpoint = '/api/library/backup';
const headers = { host, origin: 'http://' + host, 'x-piano-library': '1', 'content-type': 'application/octet-stream' };
const header = { format: 'music-practice-studio', version: 1, created: '2026-01-15T12:00:00Z' };
const fifths = { name: 'fifths.json', data: { completed: [3], best: [null, 4], played: [2] } };
const record = {
  name: '91-2-3-4.piece',
  data: {
    entry: { id: 'local:91-2-3-4', title: 'Été', filename: 'Étude.pdf', sheet: 'pdf', playable: true, rotation: 1 },
    file: { name: 'Étude.pdf', type: 'application/pdf', base64: 'YWJj', lastModified: 1 },
    music: { song: { measures: [{ number: '1' }] }, warnings: ['Review 1'] },
  },
};
const history = {
  id: 'local:0-1-2-3', at: 1700000000000, from: 1, to: 1, hand: 'right', mode: 'learn',
  bpm: 60, hints: true, total: 2, correct: 2, hardest: 1, seconds: 10,
  bars: [{ measure: 1, total: 2, correct: 2, wrong: 0 }],
};
const calibration = { revision: 2, calibration: { version: 1, enabled: true, profile: {
  cents: -8, noise: .001, keys: calibrationKeys.map(midi => [midi, 1000, 410, 230, 90, 50, 20, 10, 0, 0, 0]),
} } };
const guitar = { calibration: { at: 123, value: null } };
const folders = [{ id: 'practice', name: 'Études', pieces: ['local:91-2-3-4'] }];
const fingeringName = 'fingering-' + Buffer.from('local:91-2-3-4').toString('hex') + '.json';
const historyName = 'history-' + Buffer.from('older-catalogue-id').toString('hex') + '.json';

function archive(...records) {
  const body = [header, ...records].map(value => JSON.stringify(value) + '\n').join('');
  return body + JSON.stringify({ sha256: createHash('sha256').update(body).digest('hex') }) + '\n';
}

// In-process HTTP with a writable streaming response. Split uploads even in
// the middle of UTF-8 characters, as a browser or slow connection might.
function call(server, { bytes = null, token = 'preview', extra = {} } = {}) {
  const chunks = [];
  if (bytes !== null) {
    const buffer = Buffer.from(bytes);
    for (let i = 0; i < buffer.length; i += 17) chunks.push(buffer.subarray(i, i + 17));
  }
  const request = Object.assign(Readable.from(chunks), {
    method: bytes === null ? 'GET' : 'POST', url: endpoint, headers: { ...headers, 'x-studio-restore': token, ...extra },
    socket: { localPort: 8000 }, complete: true,
  });
  /** @type {Promise<{status: number, data: any, headers: Record<string, string>}>} */
  return new Promise((resolve, reject) => {
    const output = [];
    let status, responseHeaders;
    const response = Object.assign(new Writable({
      write(chunk, _, done) { output.push(chunk); done(); },
    }), {
      writeHead(code, head) { status = code; responseHeaders = head; return response; },
    });
    response.on('error', reject);
    response.on('finish', () => {
      const body = Buffer.concat(output).toString();
      const data = responseHeaders['content-type'] === 'application/json' ? JSON.parse(body) : body;
      resolve({ status, headers: responseHeaders, data });
    });
    server.emit('request', request, response);
  });
}

async function fixture(t) {
  let root, owner;
  t.after(async () => {
    if (!owner) return;
    const current = await lstat(root);
    assert.ok(current.isDirectory() && current.ino === owner.ino && current.dev === owner.dev);
    assert.equal(await realpath(root), root);
    await rm(root, { recursive: true });
  });
  root = await mkdtemp(join(await realpath(tmpdir()), 'studio-backup-'));
  t.diagnostic('Temporary library parent: ' + root);
  owner = await lstat(root);
  const dir = join(root, 'data');
  await mkdir(dir);
  const server = createApp({ libraryDir: dir });
  return { root, dir, server };
}

test('one portable download restores personal music, corrections, progress and calibration, with a local recovery copy', async t => {
  const { server, dir, root } = await fixture(t);
  const bytes = archive(record, fifths, { name: 'folders.json', data: folders }, { name: historyName, data: [history] },
    { name: 'calibration.json', data: calibration }, { name: fingeringName, data: { 'left/0/3/60': 1 } },
    { name: 'guitar.json', data: guitar }, { name: '8-1-3-3.piece', data: { removed: 'local:8-1-3-3' } });
  const preview = await call(server, { bytes });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  assert.deepEqual(preview.data.incoming, { created: header.created, pieces: 1, rounds: 1, folders: 1, fingerings: 1,
    calibration: true, guitar: true, fifths: true });
  assert.deepEqual(await readdir(dir), [], 'review never writes');
  const restored = await call(server, { bytes, token: preview.data.token });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.recovery, undefined);
  assert.deepEqual((await readFile(join(dir, record.name), 'utf8')).split('\n').map(line => JSON.parse(line)),
    [record.data.entry, { file: record.data.file, music: record.data.music }]);
  assert.equal(await readFile(join(dir, '8-1-3-3.piece'), 'utf8'), '{"removed":"local:8-1-3-3"}\n');

  await writeFile(join(dir, 'unrelated.json'), '{"secret":"private"}');
  await writeFile(join(dir, 'unrelated.piece'), 'unrelated content');
  await writeFile(join(dir, 'history-2f.json'), 'bad history name');
  const download = await call(server);
  assert.equal(download.status, 200, String(download.data));
  assert.match(download.headers['content-disposition'], /\.mpsbackup/);
  assert.equal(download.headers['cache-control'], 'no-store');
  assert.doesNotMatch(download.data, /unrelated|secret|private|bad history name/);

  const otherDir = join(root, 'other');
  await mkdir(otherDir);
  const other = createApp({ libraryDir: otherDir });
  const prior = [{ name: 'Current', id: 'old', pieces: [] }];
  await writeFile(join(otherDir, 'folders.json'), JSON.stringify(prior));
  await writeFile(join(otherDir, 'notes.json'), 'private memo');
  const transfer = await call(other, { bytes: download.data });
  assert.equal(transfer.data.current.folders, 1);
  const change = await call(other, { bytes: download.data, token: transfer.data.token });
  assert.equal(change.status, 200);
  assert.match(change.data.recovery, /before-restore-.*\.mpsbackup$/);
  for (const name of [record.name, '8-1-3-3.piece', 'folders.json', 'fifths.json', 'guitar.json',
    historyName, fingeringName, 'calibration.json']) {
    assert.deepEqual(await readFile(join(otherDir, name)), await readFile(join(dir, name)), name);
  }
  const restarted = createApp({ libraryDir: otherDir });
  const previous = await call(restarted, { extra: { 'x-studio-backup': 'previous' } });
  assert.equal(previous.status, 200);
  assert.match(previous.data, /Current/);
  assert.doesNotMatch(previous.data, /private memo/);
  const undo = await call(restarted, { bytes: previous.data });
  assert.equal(undo.data.incoming.pieces, 0);
  assert.equal((await call(restarted, { bytes: previous.data, token: undo.data.token })).status, 200);
  assert.deepEqual(JSON.parse(await readFile(join(otherDir, 'folders.json'), 'utf8')), prior);
  assert.equal(await readFile(join(otherDir, 'notes.json'), 'utf8'), 'private memo');
  assert.deepEqual((await readdir(otherDir)).filter(name => !name.endsWith('.mpsbackup')).sort(),
    ['8-1-3-3.piece', record.name, 'calibration.json', 'folders.json', 'notes.json']);
  assert.deepEqual(JSON.parse(await readFile(join(otherDir, record.name), 'utf8')), { removed: record.data.entry.id });
  assert.deepEqual(JSON.parse(await readFile(join(otherDir, 'calibration.json'), 'utf8')), { revision: 3, calibration: null });
});

test('missing confirmation, stale changes and invalid archives leave the shared library untouched', async t => {
  const { server, dir } = await fixture(t);
  const bytes = archive(record);
  assert.equal((await call(server)).status, 409);
  assert.equal((await call(server, { extra: { 'x-piano-library': undefined } })).status, 403);
  assert.equal((await call(server, { bytes, extra: { origin: 'null' } })).status, 403);
  assert.equal((await call(server, { bytes, extra: { 'content-type': 'application/json' } })).status, 415);
  assert.equal((await call(server, { bytes, extra: { 'content-length': String(3 * 1024 ** 3) } })).status, 413);
  assert.equal((await call(server, { bytes, token: '' })).status, 400);
  const { token } = (await call(server, { bytes })).data;
  assert.equal((await call(server, { bytes: archive(fifths), token })).status, 409);
  await writeFile(join(dir, 'folders.json'), JSON.stringify(folders));
  assert.equal((await call(server, { bytes, token })).status, 409);
  for (const bad of [bytes.slice(0, -1), bytes.replace('Été', 'Edited'), bytes + 'extra\n', archive(), 'hello\n',
    archive(record, record), archive({ ...record, name: '../outside.json' }), archive({ ...record, name: '01-9-9-9.piece' }),
    archive({ ...record, name: 'folders.json' }), archive({ name: 'history-2f.json', data: [] }),
    archive({ name: 'calibration.json', data: { revision: 2, calibration: null, audio: 'unexpected' } }),
    archive({ name: 'guitar.json', data: { unknown: 4 } }), archive({ name: 'fifths.json', data: { best: [] } }),
    archive({ name: 'user.json', data: {} })]) {
    assert.equal((await call(server, { bytes: bad })).status, 400, bad);
    assert.equal((await call(server, { bytes: bad, token })).status, 400, bad);
  }
  assert.deepEqual(await readdir(dir), ['folders.json']);
  assert.equal(await readFile(join(dir, 'folders.json'), 'utf8'), JSON.stringify(folders));
});

test('linked records, unreadable local data and fake recovery files are never exported or overwritten', async t => {
  const { server, dir, root } = await fixture(t);
  const target = join(root, 'outside.json');
  await writeFile(target, JSON.stringify(folders));
  await link(target, join(dir, 'folders.json'));
  if (process.platform !== 'win32') await symlink(target, join(dir, 'guitar.json'));
  const fake = 'before-restore-1700000000000-00000000-0000-0000-0000-000000000000.mpsbackup';
  await writeFile(join(dir, fake), 'private notes');
  for (const config of [{}, { bytes: archive(record) }, { extra: { 'x-studio-backup': 'previous' } }]) {
    const result = await call(server, config);
    assert.ok(result.status >= 400);
    assert.doesNotMatch(JSON.stringify(result.data), /private notes|Études/);
  }
  assert.equal(await readFile(target, 'utf8'), JSON.stringify(folders));
});

test('a restore cut off partway is undone the next time Studio opens the library', async t => {
  const { dir } = await fixture(t);
  const stage = join(dir, '.studio-Ab12Cd');
  await mkdir(join(stage, 'prior'), { recursive: true });
  // It had moved both old files away and put one of two new ones in place.
  const before = ['fifths.json', 'folders.json'], incoming = ['guitar.json', 'folders.json'];
  await writeFile(join(stage, 'prior', 'fifths.json'), JSON.stringify(fifths.data));
  await writeFile(join(stage, 'prior', 'folders.json'), JSON.stringify(folders));
  await writeFile(join(stage, 'folders.json'), '[]');
  await writeFile(join(dir, 'guitar.json'), JSON.stringify(guitar));
  await writeFile(join(stage, 'plan.json'), JSON.stringify({ before, incoming }));
  // One had already finished, and another had never started moving files.
  const done = join(dir, '.studio-Ef34Gh');
  await mkdir(join(done, 'prior'), { recursive: true });
  await writeFile(join(done, 'prior', 'folders.json'), '[]');
  await writeFile(join(done, 'plan.json'), JSON.stringify({ before: ['folders.json'], incoming: ['fifths.json'] }));
  await mkdir(join(dir, '.studio-Ij56Kl'));
  const result = await call(createApp({ libraryDir: dir }), { extra: { 'x-studio-backup': 'status' } });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.deepEqual((await readdir(dir)).sort(), ['.studio-Ij56Kl', 'fifths.json', 'folders.json']);
  assert.equal(await readFile(join(dir, 'folders.json'), 'utf8'), JSON.stringify(folders));
  assert.equal(await readFile(join(dir, 'fifths.json'), 'utf8'), JSON.stringify(fifths.data));
});

test('files put back after a failed restore survive a crash while tidying up', async t => {
  const { dir } = await fixture(t);
  const stage = join(dir, '.studio-Ab12Cd');
  await mkdir(join(stage, 'prior'), { recursive: true });
  // Both originals are back in place, and one of the two staged files has been deleted.
  await writeFile(join(dir, 'folders.json'), JSON.stringify(folders));
  await writeFile(join(dir, 'fifths.json'), JSON.stringify(fifths.data));
  await writeFile(join(stage, 'fifths.json'), '{}');
  const names = ['fifths.json', 'folders.json'];
  await writeFile(join(stage, 'plan.json'), JSON.stringify({ before: names, incoming: names }));
  assert.equal((await call(createApp({ libraryDir: dir }), { extra: { 'x-studio-backup': 'status' } })).status, 200);
  assert.deepEqual((await readdir(dir)).sort(), names);
  assert.equal(await readFile(join(dir, 'folders.json'), 'utf8'), JSON.stringify(folders));
  assert.equal(await readFile(join(dir, 'fifths.json'), 'utf8'), JSON.stringify(fifths.data));
});

test('a damaged saved file is named, and choosing the wrong large file gets an answer', async t => {
  const { server, dir } = await fixture(t);
  await writeFile(join(dir, 'guitar.json'), '{');
  const refused = await call(server);
  assert.equal(refused.status, 409);
  assert.ok(refused.data.error.startsWith('“guitar.json” is damaged. Move it out of ' + dir));
  server.listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  const response = await fetch(base + endpoint, { method: 'POST', body: Buffer.alloc(12 * 1024 * 1024, 65), signal: AbortSignal.timeout(4000),
    headers: { origin: base, 'x-piano-library': '1', 'content-type': 'application/octet-stream', 'x-studio-restore': 'preview' } });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /incomplete or damaged|supported Music Practice Studio backup/);
});
