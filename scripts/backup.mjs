// One UTF-8 JSON record per line, then a checksum of everything before the
// trailer. Even a large library only needs one score in memory at a time.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { readChoices } from '../app/js/engine/fingering.js';
import { readFifths } from '../app/js/fifths-progress.js';
import { readFolders } from '../app/js/folders.js';
import { readGuitar } from '../app/js/guitar-progress.js';
import { readHistory } from '../app/js/history.js';
import { LockError } from './library-lock.mjs';

const FORMAT = 'music-practice-studio';
const PLAN = 'plan.json';
const MB = 1024 * 1024, MAX_LINE = 36 * MB, MAX_BYTES = 2 * 1024 * MB, MAX_RECORDS = 20000;
const RECOVERY = /^before-restore-\d{13}-[a-f\d-]{36}\.mpsbackup$/;
const sha = () => createHash('sha256');

class BackupError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function invalid() {
  throw new BackupError(400, 'This file is incomplete or damaged. Choose an original .mpsbackup file.');
}
function checkSize(size, count = 0) {
  if (size > MAX_BYTES || count > MAX_RECORDS) {
    throw new BackupError(413, 'Backups can hold up to 2 GB and 20,000 records.');
  }
}

// Only the library's own data files are portable. Exclude built-ins, personal
// backups, temporary files and unrelated files, including other JSON.
function schema(name) {
  if (typeof name !== 'string') return;
  if (name === 'folders.json') return { limit: MB, kind: 'folders' };
  if (name === 'calibration.json') return { limit: 4096, kind: 'calibration' };
  if (name === 'guitar.json') return { limit: MB / 2, kind: 'guitar' };
  if (name === 'fifths.json') return { limit: 1024, kind: 'fifths' };
  const piece = /^(\d{1,10}(?:-\d{1,10}){3})\.piece$/.exec(name);
  if (piece) return { limit: MAX_LINE, kind: 'piece', id: 'local:' + piece[1] };
  const practice = /^(history|fingering)-([a-f0-9]{2,220})\.json$/.exec(name);
  if (!practice) return;
  // An older installation can have history for an included piece that's
  // unavailable here. Preserve it without needing the score or catalogue.
  const id = Buffer.from(practice[2], 'hex').toString();
  if (Buffer.from(id).toString('hex') !== practice[2] ||
    !/^(?:local:\d{1,10}(?:-\d{1,10}){3}|[\w-][\w.-]{0,109})$/.test(id)) return;
  return { limit: practice[1] === 'history' ? 4 * MB : MB, kind: practice[1] };
}

function summary(created) {
  return { created, pieces: 0, rounds: 0, folders: 0, fingerings: 0, guitar: false, fifths: false, calibration: false };
}

// Apply exactly the validators used by ordinary edits in both directions.
// Serialize fresh records rather than extracting arbitrary files from an archive.
function validate(spec, data, totals, helpers) {
  switch (spec.kind) {
    case 'piece': {
      if (data?.removed === spec.id) return { removed: spec.id };
      const { entry, payload } = helpers.pieceRecord(spec.id, data);
      totals.pieces++;
      return { entry, ...payload };
    }
    case 'folders': {
      const folders = readFolders(data);
      totals.folders = folders.length;
      return folders;
    }
    case 'history': {
      const rounds = readHistory(data);
      totals.rounds += rounds.length;
      return rounds;
    }
    case 'fingering': {
      const choices = readChoices(data);
      totals.fingerings += Object.keys(choices).length;
      return choices;
    }
    case 'calibration': {
      const record = helpers.calibrationRecord(data);
      if (!record.revision) invalid();
      totals.calibration = !!record.calibration;
      return record;
    }
    case 'guitar':
      totals.guitar = true;
      return readGuitar(data);
    case 'fifths':
      totals.fifths = true;
      return readFifths(data);
    default: invalid();
  }
}

function toDisk(spec, data) {
  if (spec.kind !== 'piece') return JSON.stringify(data);
  if (data.removed) return JSON.stringify(data) + '\n';
  const { entry, file, music } = data;
  return JSON.stringify(entry) + '\n' + JSON.stringify({ file, music });
}

function fromDisk(spec, text) {
  if (spec.kind !== 'piece') return JSON.parse(text);
  const end = text.indexOf('\n');
  if (end < 0) invalid();
  const entry = JSON.parse(text.slice(0, end));
  if (entry.removed === spec.id && end === text.length - 1) return entry;
  const { file, music } = JSON.parse(text.slice(end + 1));
  return { entry, file, music };
}

async function readable(path, limit) {
  const item = await lstat(path);
  const unsafe = () => new BackupError(409, `“${basename(path)}” is a link or can’t be read. Move it out of ${dirname(path)}, then try again.`);
  if (!item.isFile() || item.nlink !== 1 || item.size > limit) throw unsafe();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (info.dev !== item.dev || info.ino !== item.ino || info.size !== item.size || info.nlink !== 1) throw unsafe();
    return file;
  } catch (error) { await file.close(); throw error; }
}

async function writeNew(path, write) {
  const file = await open(path, 'wx', 0o600);
  try {
    await write(file);
    await file.sync();
  } finally { await file.close(); }
}

// Fingerprint the content separately from the date to detect edits made while
// the player reads the preview. No temporary copy is needed for preview.
async function snapshot(dir, helpers, output = undefined) {
  const totals = summary(new Date().toISOString());
  const names = (await readdir(dir)).filter(schema).sort();
  const fingerprint = sha(), checksum = sha();
  let size = 0, revision = 0;
  async function append(value) {
    const line = JSON.stringify(value) + '\n';
    size += Buffer.byteLength(line);
    checkSize(size, names.length);
    await output?.writeFile(line);
    return line;
  }
  checksum.update(await append({ format: FORMAT, version: 1, created: totals.created }));
  for (const name of names) {
    const spec = schema(name);
    const file = await readable(join(dir, name), spec.limit);
    let data;
    try {
      const contents = await file.readFile('utf8');
      data = validate(spec, fromDisk(spec, contents), totals, helpers);
      if (spec.kind === 'calibration') revision = data.revision;
      if (Buffer.byteLength(toDisk(spec, data)) > spec.limit) invalid();
    } catch {
      throw new BackupError(409, `“${name}” is damaged. Move it out of ${dir}, then try again.`);
    } finally { await file.close(); }
    const line = await append({ name, data });
    checksum.update(line);
    fingerprint.update(line);
  }
  await append({ sha256: checksum.digest('hex') });
  return { totals, names, hash: fingerprint.digest('hex'), revision };
}

// Reject overlong and unterminated lines before parsing. Keep request sockets
// usable for a helpful error response even if the first chunk is invalid.
async function* lines(input) {
  let size = 0, length = 0, chunks = [];
  for await (const chunk of input.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    checkSize(size);
    let start = 0;
    while (start < chunk.length) {
      const lf = chunk.indexOf(10, start);
      const end = lf === -1 ? chunk.length : lf + 1;
      length += end - start;
      if (length > MAX_LINE) invalid();
      chunks.push(chunk.subarray(start, end));
      if (lf !== -1) {
        yield Buffer.concat(chunks, length);
        chunks = [];
        length = 0;
      }
      start = end;
    }
  }
  if (length || input.complete === false) invalid();
}

async function unpack(input, helpers, stage = undefined) {
  const checksum = sha(), names = new Set();
  let totals, hash, calibration;
  for await (const line of lines(input)) {
    if (hash) invalid();
    let value;
    try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line)); }
    catch { invalid(); }
    if (!totals) {
      if (value?.format !== FORMAT || value.version !== 1) {
        throw new BackupError(400, 'Choose a supported Music Practice Studio backup (.mpsbackup).');
      }
      if (typeof value.created !== 'string' || !Number.isFinite(Date.parse(value.created))) invalid();
      totals = summary(value.created);
    } else if (value?.sha256) {
      hash = checksum.digest('hex');
      if (value.sha256 !== hash || Object.keys(value).length !== 1) invalid();
      continue;
    } else {
      const name = value?.name, spec = schema(name);
      if (!spec || names.has(name) || value.data == null) invalid();
      names.add(name);
      checkSize(0, names.size);
      let text;
      try {
        const data = validate(spec, value.data, totals, helpers);
        if (spec.kind === 'calibration') calibration = data;
        text = toDisk(spec, data);
        if (Buffer.byteLength(text) > spec.limit) invalid();
      } catch { invalid(); }
      if (stage && spec.kind !== 'calibration') await writeNew(join(stage, name), file => file.writeFile(text));
    }
    checksum.update(line);
  }
  if (!hash || !names.size) invalid();
  return { totals, names, hash, calibration };
}

// Older browsers can still have pre-migration copies. Preserve the library's
// ordinary deletion and revision semantics instead of bringing a removed
// piece or a forgotten calibration back on the next visit.
async function preventReimport(stage, current, incoming) {
  for (const name of current.names) {
    const spec = schema(name);
    if (spec.kind !== 'piece' || incoming.names.has(name)) continue;
    const marker = toDisk(spec, { removed: spec.id });
    await writeNew(join(stage, name), file => file.writeFile(marker));
    incoming.names.add(name);
  }
  if (current.revision || incoming.calibration) {
    const revision = Math.max(current.revision + 1, incoming.calibration?.revision ?? 0);
    if (!Number.isSafeInteger(revision)) invalid();
    const record = { revision, calibration: incoming.calibration?.calibration ?? null };
    await writeNew(join(stage, 'calibration.json'), file => file.writeFile(JSON.stringify(record)));
    incoming.names.add('calibration.json');
  }
  checkSize(0, incoming.names.size);
}

async function temporary(dir, work) {
  const path = await mkdtemp(join(dir, '.studio-'));
  const owner = await lstat(path);
  try { return await work(path); }
  finally {
    const current = await lstat(path);
    // A plan is only still here if files could not be put back. They are inside, so keep them.
    if (current.isDirectory() && current.ino === owner.ino && current.dev === owner.dev && await realpath(path) === path
      && !await exists(join(path, PLAN))) {
      await rm(path, { recursive: true });
    }
  }
}

// Move only recognized records, retaining everything else in place. A durable
// recovery archive is already in the library before the first rename.
async function replace(dir, stage, before, incoming) {
  const prior = join(stage, 'prior');
  await mkdir(prior, { mode: 0o700 });
  // Closing Studio partway through leaves enough to undo it. See undoRestore.
  await writeNew(join(stage, PLAN), file => file.writeFile(JSON.stringify({ before, incoming: [...incoming] })));
  const moved = [], installed = [];
  try {
    for (const name of before) {
      await rename(join(dir, name), join(prior, name));
      moved.push(name);
    }
    for (const name of incoming) {
      const path = join(dir, name);
      // Avoid clobbering an unrelated case variant on macOS or Windows.
      try { await lstat(path); throw new BackupError(409, 'A local file conflicts with the backup.'); }
      catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
      await rename(join(stage, name), path);
      installed.push(name);
    }
  } catch (error) {
    for (const name of installed) await rename(join(dir, name), join(stage, name));
    for (const name of moved) await rename(join(prior, name), join(dir, name));
    await rm(join(stage, PLAN)).catch(() => {}); // Otherwise the next change finds nothing to undo.
    throw error;
  }
  await rm(join(stage, PLAN)).catch(() => {});
}

const exists = path => lstat(path).then(() => true, error => {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
  throw error;
});

/** Restores that were cut off, for example by a power cut. @param {string} dir */
export async function unfinishedRestores(dir) {
  const found = [];
  for (const name of await readdir(dir)) {
    if (/^\.studio-[A-Za-z0-9]{6}$/.test(name) && await exists(join(dir, name, PLAN))) found.push(join(dir, name));
  }
  return found;
}

/** Put the library back as it was before such a restore. Only call this with the library
 * locked, and before any other change, so that nothing newer can be in the way.
 * @param {string} dir */
export async function undoRestore(dir) {
  for (const stage of await unfinishedRestores(dir)) {
    const plan = join(stage, PLAN);
    let names;
    try { names = JSON.parse(await readFile(plan, 'utf8')); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      await rm(plan); // Files only move once the plan is complete.
      continue;
    }
    const { before, incoming } = names;
    if (![before, incoming].every(list => Array.isArray(list) && list.every(schema))) continue;
    const waiting = new Set(), saved = new Set();
    for (const name of incoming) if (await exists(join(stage, name))) waiting.add(name);
    for (const name of before) if (await exists(join(stage, 'prior', name))) saved.add(name);
    // With every new file in place, all that was left was tidying up.
    if (waiting.size) {
      for (const name of incoming) {
        const original = before.includes(name) && !saved.has(name);
        if (!waiting.has(name) && !original && await exists(join(dir, name))) await rename(join(dir, name), join(stage, name));
      }
      for (const name of saved) await rename(join(stage, 'prior', name), join(dir, name));
    }
    // Without the plan, a half-deleted folder can't be mistaken for a half-finished restore.
    await rm(plan);
    await rm(stage, { recursive: true });
  }
}

const token = (incoming, current) => sha().update(incoming.hash + current.hash).digest('hex');
const previous = async dir => (await readdir(dir)).filter(name => RECOVERY.test(name)).sort().at(-1);

async function restore(request, dir, helpers, confirmation) {
  checkSize(Number(request.headers['content-length']));
  if (confirmation === 'preview') {
    const incoming = await unpack(request, helpers);
    const current = await helpers.serialize(() => snapshot(dir, helpers));
    return { incoming: incoming.totals, current: current.totals, token: token(incoming, current) };
  }
  if (typeof confirmation !== 'string' || !/^[a-f0-9]{64}$/.test(confirmation)) {
    throw new BackupError(400, 'Review the backup before replacing the library.');
  }
  return temporary(dir, async stage => {
    const incoming = await unpack(request, helpers, stage);
    return helpers.change(async () => {
      const archive = join(stage, 'current');
      let current;
      await writeNew(archive, async file => { current = await snapshot(dir, helpers, file); });
      if (confirmation !== token(incoming, current)) {
        throw new BackupError(409, 'The library or backup changed. Choose the file again to review it.');
      }
      await preventReimport(stage, current, incoming);
      let recovery;
      if (current.names.length) {
        recovery = 'before-restore-' + Date.now() + '-' + randomUUID() + '.mpsbackup';
        await rename(archive, join(dir, recovery));
      }
      await replace(dir, stage, current.names, incoming.names);
      return { ok: true, recovery };
    });
  });
}

async function download(response, path, name, helpers, verify = false) {
  const file = await readable(path, MAX_BYTES);
  const stream = () => file.createReadStream({ autoClose: false, start: 0 });
  try {
    if (verify) await unpack(stream(), helpers);
    response.writeHead(200, {
      'content-type': 'application/octet-stream', 'content-length': (await file.stat()).size,
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      'content-disposition': 'attachment; filename="' + name + '"',
    });
    await pipeline(stream(), response);
  } finally { await file.close(); }
}

/** Called only after createLibrary's host, origin, app header and directory checks.
 * @param {import('node:http').IncomingMessage} request @param {import('node:http').ServerResponse} response */
export async function handleBackup(request, response, dir, helpers) {
  const json = (status, data) => {
    if (response.destroyed || response.headersSent) return;
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff' }).end(JSON.stringify(data));
  };
  try {
    if (request.method === 'POST') {
      if (request.headers['content-type'] !== 'application/octet-stream') return json(415, { error: 'Send a backup file.' });
      return json(200, await restore(request, dir, helpers, request.headers['x-studio-restore']));
    }
    if (request.method !== 'GET') return json(405, { error: 'Unsupported backup operation.' });
    const action = request.headers['x-studio-backup'];
    if (action === 'status') return json(200, { recovery: !!await previous(dir) });
    if (action === 'previous') {
      const name = await previous(dir);
      if (!name) return json(404, { error: 'No recovery copy has been saved yet.' });
      return await download(response, join(dir, name), name, helpers, true);
    }
    await temporary(dir, async stage => {
      const path = join(stage, 'export');
      await helpers.change(() => writeNew(path, async file => {
        const current = await snapshot(dir, helpers, file);
        if (!current.names.length) throw new BackupError(409, 'Save a piece or some practice first. The library is empty.');
      }));
      await download(response, path, 'Music-Practice-Studio-' + new Date().toISOString().slice(0, 10) + '.mpsbackup', helpers);
    });
  } catch (error) {
    request.resume(); // Let the browser finish sending, so it can show this answer.
    if (error instanceof BackupError || error instanceof LockError) return json(error.status, { error: error.message });
    json(500, { error: 'Could not complete the backup operation. Check disk space and folder permissions.' });
  }
}
