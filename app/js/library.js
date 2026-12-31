// The local server can share saved pieces between browsers on this computer.
// Static copies keep using IndexedDB. Temporary pieces never enter either library.
import { macBeta, online, paired } from './studio-mode.js';
import { changeFolders, readFolders, starterFolders } from './folders.js';
import { readAttempt, readHistory, withAttempt } from './history.js';
import { changeFinger, readChoices } from './engine/fingering.js';
import { readFifths } from './fifths-progress.js';
import { accountClient, accountId } from './account.js';
import { cloudLibrary } from './cloud-library.js';
import { guestProgress } from './guest-progress.js';
import { pendingRounds } from './pending-rounds.js';

const cloud = accountClient ? cloudLibrary(accountClient, accountId) : null;
export const synced = !!cloud;
const outbox = pendingRounds(accountId);
export const stageRound = (id, attempt) => outbox.stage(id, attempt);
export const pending = id => outbox.list(id);

async function flush(id = undefined) {
  if (!cloud) return;
  for (const { piece, attempt } of outbox.list(id)) {
    await cloud.addAttempt(piece, attempt);
    outbox.drop(attempt.id);
  }
}
if (cloud) {
  const retry = () => { flush().catch(() => {}); };
  window.addEventListener('online', retry);
  retry();
}

/** @typedef {{id: string, title: string, composer?: string, filename: string, sheet?: "pdf"|"image", playable?: boolean, rotation?: number, scanPage?: number}} LibraryEntry */
/** @typedef {import('./music/import.js').Imported} Music */
/** @typedef {import('./history.js').Attempt} Attempt */

// Two different files can share a name. Give each import its own saved settings.
export const newId = () => `local:${crypto.getRandomValues(new Uint32Array(4)).join('-')}`;

// The version of each score this window last opened or saved. Another window may
// have corrected its notes since, and an older copy must not replace them. Browser
// copies saved before versions existed count as version ''.
/** @type {Map<string, string>} */
const revisions = new Map();

/** @returns {Promise<IDBDatabase>} */
function openLibrary() {
  return new Promise((resolve, reject) => {
    const unavailable = new Error(macBeta ? 'Studio can’t open saved pieces. Reopen the app and try again.' : 'This browser can’t open your saved pieces. Check that site storage is allowed.');
    let request;
    try { request = indexedDB.open('piano-practice-library', 2); }
    catch { reject(unavailable); return; }
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error(macBeta ? 'Reopen Studio and try again.' : 'Close other Piano Practice tabs and try again.'));
    };
    request.onerror = () => reject(unavailable);
    request.onupgradeneeded = event => {
      if (blocked) { request.transaction.abort(); return; }
      if (event.oldVersion < 1) {
        request.result.createObjectStore('pieces', { keyPath: 'id' });
        request.result.createObjectStore('files');
      }
      request.result.createObjectStore('organization');
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) { db.close(); return; }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

/**
 * Wait for the whole transaction to commit. A successful request can still roll
 * back, for example when the browser runs out of storage.
 * @template T
 * @param {string[]} stores
 * @param {IDBTransactionMode} mode
 * @param {(tx: IDBTransaction) => IDBRequest<T>} action
 * @returns {Promise<T>}
 */
async function run(stores, mode, action) {
  const db = await openLibrary();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      tx.onerror = event => reject(/** @type {IDBRequest} */ (event.target).error ?? new Error(macBeta ? 'Studio could not save this piece.' : 'This browser could not store the piece.'));
      tx.onabort = () => reject(tx.error ?? new Error(macBeta ? 'Studio could not finish the operation. Try again.' : 'The browser stopped the library operation. Try again.'));
      try {
        const request = action(tx);
        tx.oncomplete = () => resolve(request.result);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'QuotaExceededError') throw new Error(macBeta ? 'There isn’t enough storage for this piece.' : 'There isn’t enough browser storage to save this piece.');
    throw error;
  } finally {
    db.close();
  }
}

/** @returns {Promise<LibraryEntry[]>} */
const browserList = () => run(['pieces'], 'readonly', tx => tx.objectStore('pieces').getAll());

export const guestCount = async () => (await browserList()).length;

export async function copyBackup(backup) {
  if (!cloud) throw new Error('Sign in first.');
  return cloud.importGuest(backup);
}

// This path is entered only after a separate, explicit confirmation in
// Studio. Originals are left untouched and the imported IDs are stable.
export async function copyGuestLibrary() {
  if (!cloud) throw new Error('Sign in first.');
  const entries = await browserList();
  const metadata = [];
  await run(['organization'], 'readonly', tx => {
    const cursor = tx.objectStore('organization').openCursor();
    cursor.onsuccess = () => {
      if (!cursor.result) return;
      metadata.push([cursor.result.key, cursor.result.value]);
      cursor.result.continue();
    };
    return cursor;
  });
  return cloud.importGuest({ entries, metadata, read: browserRead, ...guestProgress() });
}

/** @param {string} id @returns {Promise<{file: File, music?: Music}>} */
async function browserRead(id) {
  const stored = await run(['files'], 'readonly', tx => tx.objectStore('files').get(id));
  if (!stored) throw new Error('This piece is no longer saved here. Open the original file again.');
  revisions.set(id, stored.revision ?? '');
  if (stored instanceof File) return { file: stored };
  const { bytes, name, type, lastModified, music } = stored;
  return { file: new File([bytes], name, { type, lastModified }), music };
}

// Resolve from the actual origin, ignore document base URLs and refuse redirects.
const local = !online && ['localhost', '127.0.0.1'].includes(globalThis.location?.hostname)
  && globalThis.document?.querySelector('meta[name="piano-library"][content="local"]');
const endpoint = paired || local ? new URL('/api/library', location.origin).href : null;
const laptopUnavailable = 'Couldn’t reach your laptop’s library. Keep Studio open on your laptop and reconnect this device.';
let browserOnly = !endpoint;
let connected = false;
/** @type {Error|null} */
let migrationWarning = null;
/** @type {Promise<LibraryEntry[]>|null} */
let listing = null;

export const shared = () => synced || connected;
export const warning = () => migrationWarning;

class LibraryError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** @param {'GET'|'POST'|'DELETE'} method @param {string|{history:string}|{fingering:string}} [id] @param {object} [body] */
async function request(method, id, body) {
  const path = id === undefined ? '' : typeof id === 'string' ? '/' + encodeURIComponent(id)
    : 'fingering' in id ? '/fingering/' + encodeURIComponent(id.fingering)
    : '/history/' + encodeURIComponent(id.history);
  const payload = body && JSON.stringify(body);
  const setting = id === 'calibration' || id === 'fifths' || id === 'guitar';
  const options = {
    method,
    headers: { 'X-Piano-Library': '1', ...(body && { 'Content-Type': 'application/json' }) },
    body: payload,
    // Allow small practice and settings writes to finish across a
    // quick refresh without applying keepalive to file uploads.
    keepalive: (typeof id === 'object' || setting) && method === 'POST' && payload.length < 48 * 1024,
    // Allow file transfers more time than the catalogue on a wireless connection.
    signal: setting ? AbortSignal.timeout(6000) : paired ? AbortSignal.timeout(id === undefined ? 15000 : 120000) : undefined,
  };
  let response;
  try {
    response = await fetch(endpoint + path, { ...options, mode: 'same-origin', redirect: 'error', cache: 'no-store' });
  } catch {
    if (paired) throw new Error(laptopUnavailable);
    throw new Error(macBeta ? 'Could not reach the Mac beta library. Reopen Studio and try again.' : 'Could not reach the shared music library. Check that the local server is running and try again.');
  }
  const data = await response.json().catch(() => null);
  if (paired && (!data || response.status === 401 || response.status === 403)) {
    throw new LibraryError(laptopUnavailable, response.status);
  }
  if (!response.ok) {
    throw new LibraryError(data?.error || 'Could not access the shared music library. Try again.', response.status);
  }
  if (!data || (method !== 'GET' && data.ok !== true)) throw new Error('The shared music library did not confirm the request. Try again.');
  return data;
}

// Read independently of the piece catalogue so an older browser can bring
// over its settings without opening Pieces or requesting a microphone.
export const sharedCalibration = endpoint
  ? (change = undefined) => request(change ? 'POST' : 'GET', 'calibration', change)
  : null;

/** @type {((change?:import('./fifths-progress.js').FifthsProgress) => Promise<import('./fifths-progress.js').FifthsProgress>)|null} */
export const sharedFifths = cloud ? cloud.fifths : endpoint
  ? async change => readFifths((await request(change ? 'POST' : 'GET', 'fifths', change)).progress)
  : null;

export const sharedGuitar = cloud ? cloud.guitar : endpoint
  ? async change => (await request(change ? 'POST' : 'GET', 'guitar', change)).progress
  : null;

/** Encode whole groups of three bytes so only the last chunk needs padding.
 * @param {File} file */
async function encode(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunk = 3 * 8192;
  let base64 = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    base64 += btoa(String.fromCharCode(...bytes.subarray(i, i + chunk)));
  }
  return { name: file.name, type: file.type, lastModified: file.lastModified, base64 };
}

/** @param {LibraryEntry} entry @param {File} file @param {Music} [music] @param {boolean} [update] */
async function send(entry, file, music, update = false) {
  if (!entry.id.startsWith('local:')) throw new Error('Only saved pieces can be shared.');
  const revision = update && revisions.get(entry.id) || undefined;
  const saved = await request('POST', entry.id, { entry, file: await encode(file), ...(music && { music }), update, revision });
  if (typeof saved.revision === 'string') revisions.set(entry.id, saved.revision);
}

/** Saves whose reply never came. The library may or may not have them.
 * @type {Map<string, {entry: LibraryEntry, file: File, music?: Music, update: boolean}>} */
const unanswered = new Map();

/** @param {LibraryEntry} entry @param {File} file @param {Music} [music] @param {boolean} [update] */
async function save(entry, file, music, update = false) {
  const attempt = async change => {
    try { await send(change.entry, change.file, change.music, change.update); }
    catch (error) {
      if (error instanceof LibraryError && error.status >= 400 && error.status < 500) unanswered.delete(entry.id);
      else unanswered.set(entry.id, change);
      throw error;
    }
    unanswered.delete(entry.id);
  };
  const change = { ...structuredClone({ entry, music }), file, update };
  const earlier = unanswered.get(entry.id);
  if (earlier?.update) {
    // Offer the earlier change again. It is accepted whether or not it arrived the first
    // time, unless another window has saved since, and this one can then build on it.
    await attempt(earlier);
    if (earlier.file === file && JSON.stringify([earlier.entry, earlier.music]) === JSON.stringify([entry, music])) return;
  }
  // Only this window knows the ID of a new piece, so trying again can replace the first try.
  await attempt(earlier && !earlier.update ? { ...change, update: true } : change);
}

/** @returns {Promise<{entries: LibraryEntry[], removed: string[], damaged?: string[]}>} */
async function catalogue() {
  const data = await request('GET');
  if (!Array.isArray(data.entries) || !Array.isArray(data.removed)) {
    if (paired) throw new Error(laptopUnavailable);
    throw new Error(macBeta ? 'Could not read the Mac beta library. Reopen Studio and try again.' : 'The shared music library could not be read. Check the local server and try again.');
  }
  return data;
}

async function listEntries() {
  migrationWarning = null;
  if (cloud) return (await cloud.list()).entries;
  if (browserOnly) return browserList();
  let server;
  try { server = await catalogue(); }
  catch (error) {
    // A static server may lack this route. Once connected, fail explicitly
    // rather than accidentally splitting subsequent saves across libraries.
    if (!paired && !connected && error instanceof LibraryError && error.status === 404) {
      browserOnly = true;
      return browserList();
    }
    throw error;
  }
  connected = true;
  const { damaged = [] } = server;
  if (damaged.length) {
    migrationWarning = new Error((damaged.length === 1 ? 'One saved piece can’t be read and isn’t listed. Its file is still in the library: '
      : damaged.length + ' saved pieces can’t be read and aren’t listed. Their files are still in the library: ') + damaged.join(', '));
  }
  // A paired device may have been connected to a different laptop in the past.
  // Never import, display or modify browser copies during this session.
  if (paired) return server.entries;

  // Never overwrite another browser's edits or revive a deleted piece. An
  // interrupted migration is safe to retry, using the original IDs and files.
  let previous;
  try { previous = await browserList(); }
  catch {
    migrationWarning = new Error(macBeta ? 'Studio could not check for older copies of your pieces.' : 'Shared pieces are available, but this browser could not check its older saved pieces.');
    return server.entries;
  }
  const known = new Set([...server.entries.map(e => e.id), ...server.removed, ...damaged.map(name => 'local:' + name.slice(0, -'.piece'.length))]);
  let refresh = false;
  for (const entry of previous) {
    if (!entry.id.startsWith('local:') || known.has(entry.id)) continue;
    try {
      const { file, music } = await browserRead(entry.id);
      await send(entry, file, music);
      refresh = true;
    } catch (error) {
      if (error instanceof LibraryError && [409, 410].includes(error.status)) {
        // Another browser saved or removed it after the listing was read.
        refresh = true;
        continue;
      }
      const reason = error instanceof Error ? error.message : 'Try again later.';
      migrationWarning ??= new Error(macBeta ? `Could not import “${entry.title}”. The original is unchanged. ${reason}` : `Could not share “${entry.title}”. Its browser copy was left in place. ${reason}`);
    }
  }
  return refresh ? (await catalogue()).entries : server.entries;
}

/** @returns {Promise<LibraryEntry[]>} */
export async function list() {
  listing ??= listEntries().finally(() => { listing = null; });
  const entries = await listing;
  return entries.sort((a, b) => a.title.localeCompare(b.title) || a.filename.localeCompare(b.filename));
}

async function useServer() {
  if (!connected && !browserOnly) await list();
  return connected;
}

/** Keep folder changes in a single read/write transaction across tabs.
 * @param {import('./folders.js').Change} [change]
 * @returns {Promise<import('./folders.js').Folder[]>} */
export async function folders(change) {
  if (cloud) return cloud.folders(change);
  if (await useServer()) {
    const data = await request(change ? 'POST' : 'GET', 'folders', change);
    return readFolders(data.folders);
  }
  let updated, error;
  await run(['organization'], change ? 'readwrite' : 'readonly', tx => {
    const store = tx.objectStore('organization');
    const get = store.get('folders');
    get.onsuccess = () => {
      try {
        const current = get.result === undefined ? starterFolders() : readFolders(get.result);
        updated = change ? changeFolders(current, change) : current;
        if (change) store.put(updated, 'folders');
      } catch (e) { error = e; }
    };
    return get;
  });
  if (error) throw error;
  return updated;
}

// Reuse the existing IndexedDB metadata store. A history change touches just
// one piece, independent of its original file, folder and other browsers.
const historyKey = id => ['history', id];

/** Read or adjust one finger. Updating a choice never rewrites a piece or a
 * practice round, even when another tab is open.
 * @param {string} id @param {import('./engine/fingering.js').Edit} [edit]
 * @returns {Promise<import('./engine/fingering.js').Choices>}
 */
export async function fingering(id, edit) {
  if (id.startsWith('session:')) throw new Error('Save the piece before saving finger choices.');
  if (cloud) return cloud.fingering(id, edit);
  if (await useServer()) {
    const data = await request(edit ? 'POST' : 'GET', { fingering: id }, edit);
    return readChoices(data.choices);
  }
  const key = ['fingering', id];
  let updated, error;
  await run(['pieces', 'organization'], edit ? 'readwrite' : 'readonly', tx => {
    const exists = id.startsWith('local:') && tx.objectStore('pieces').getKey(id);
    const store = tx.objectStore('organization');
    const get = store.get(key);
    get.onsuccess = () => {
      try {
        if (exists && !exists.result) throw new Error('This piece is no longer saved here.');
        const saved = readChoices(get.result ?? {});
        updated = edit ? changeFinger(saved, edit) : saved;
        if (edit) store.put(updated, key);
      } catch (e) { error = e; }
    };
    return get;
  });
  if (error) throw error;
  return updated;
}

/** @param {string} id @returns {Promise<Attempt[]>} */
export async function listHistory(id) {
  if (cloud) {
    await flush(id);
    return cloud.history(id);
  }
  if (await useServer()) return readHistory((await request('GET', { history: id })).history);
  const rounds = await run(['organization'], 'readonly', tx => tx.objectStore('organization').get(historyKey(id)));
  return readHistory(rounds ?? []);
}

/** @param {string} id @param {Attempt} attempt @returns {Promise<void>} */
export async function addAttempt(id, attempt) {
  const entry = readAttempt(attempt);
  if (id.startsWith('session:')) throw new Error('Save the piece before saving practice history.');
  if (cloud) {
    await cloud.addAttempt(id, entry);
    outbox.drop(entry.id);
    return;
  }
  if (await useServer()) {
    await request('POST', { history: id }, entry);
    return;
  }
  // One transaction prevents two tabs from dropping a round or bringing back
  // history for a removed score. Bundled pieces have no IndexedDB file.
  let error;
  await run(['pieces', 'organization'], 'readwrite', tx => {
    const exists = id.startsWith('local:') && tx.objectStore('pieces').getKey(id);
    const store = tx.objectStore('organization');
    const get = store.get(historyKey(id));
    get.onsuccess = () => {
      try {
        if (exists && !exists.result) throw new Error('This piece is no longer saved here.');
        const rounds = readHistory(get.result ?? []);
        store.put(withAttempt(rounds, entry), historyKey(id));
      } catch (e) { error = e; }
    };
    return get;
  });
  if (error) throw error;
}

/** @param {string} id @returns {Promise<void>} */
export async function clearHistory(id) {
  if (cloud) {
    await cloud.clearHistory(id);
    outbox.clear(id);
    return;
  }
  if (await useServer()) await request('DELETE', { history: id });
  else await run(['organization'], 'readwrite', tx => tx.objectStore('organization').delete(historyKey(id)));
}

/** @param {Pick<LibraryEntry, 'id'|'title'|'composer'>} song @param {File} file @returns {Promise<LibraryEntry>} */
export async function add({ id, title, composer }, file) {
  const entry = { id, title, composer, filename: file.name };
  return store(entry, file);
}

/** Store the original and its optional reviewed notes together. A re-scan
 * replaces only this entry and keeps its ID and original file.
 * @param {LibraryEntry} entry @param {File} file
 * @param {import('./music/import.js').Imported} [music] @param {boolean} [update] */
export async function store(entry, file, music, update = false) {
  if (cloud) return cloud.store(entry, file, music, update);
  if (await useServer()) {
    await save(entry, file, music, update);
    return entry;
  }
  // WebKit can reject a File in a private window even when IndexedDB opens.
  // Read it before starting the transaction, keeping both writes synchronous.
  const original = { bytes: await file.arrayBuffer(), name: file.name, type: file.type, lastModified: file.lastModified, music, revision: newId() };
  const opened = revisions.get(entry.id);
  let stale = false;
  await run(['pieces', 'files'], 'readwrite', tx => {
    const files = tx.objectStore('files');
    const get = files.get(entry.id);
    get.onsuccess = () => {
      stale = update && opened !== undefined && !!get.result && (get.result.revision ?? '') !== opened;
      if (stale) return;
      const write = update ? 'put' : 'add';
      tx.objectStore('pieces')[write](entry);
      files[write](original, entry.id);
    };
    return get;
  });
  if (stale) throw new Error('This score changed in another window. Reopen it before saving.');
  revisions.set(entry.id, original.revision);
  return entry;
}

/** @param {string} id @returns {Promise<{file: File, music?: import('./music/import.js').Imported, entry?:LibraryEntry}>} */
export async function read(id) {
  if (cloud) return cloud.read(id);
  if (!await useServer()) return browserRead(id);
  return readFromServer(id);
}

// The guitar chart picker reads without triggering the piano migration or
// changing an imported score. Respect server deletions in older browsers.
export async function songEntries() {
  if (cloud) return (await list()).map(entry => ({ ...entry, open: () => cloud.read(entry.id) }));
  const server = endpoint ? await catalogue() : { entries: [], removed: [] };
  const known = new Set([...server.entries.map(e => e.id), ...server.removed]);
  const entries = server.entries.map(e => ({ ...e, open: () => readFromServer(e.id) }));
  const browser = paired ? [] : await browserList().catch(error => { if (!endpoint) throw error; return []; });
  for (const entry of browser) {
    if (!known.has(entry.id)) entries.push({ ...entry, open: () => browserRead(entry.id) });
  }
  return entries.sort((a, b) => a.title.localeCompare(b.title));
}

async function readFromServer(id) {
  const { entry, file, music, revision } = await request('GET', id);
  if (entry?.id !== id || typeof file?.base64 !== 'string' || file.name !== entry.filename) {
    throw new Error('The shared copy of this piece could not be read.');
  }
  if (typeof revision === 'string') revisions.set(id, revision);
  unanswered.delete(id);
  const { name, type, lastModified } = file;
  const raw = atob(file.base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return { file: new File([bytes], name, { type, lastModified }), music };
}

/** @param {string} id */
export async function getFile(id) { return (await read(id)).file; }

/** @param {string} id */
export async function remove(id) {
  if (cloud) {
    await cloud.remove(id);
    outbox.clear(id);
    return;
  }
  const remote = await useServer();
  if (remote) await request('DELETE', id);
  if (paired) return;
  const removal = run(['pieces', 'files', 'organization'], 'readwrite', tx => {
    const index = tx.objectStore('organization');
    index.delete(historyKey(id));
    index.delete(['fingering', id]);
    const get = index.get('folders');
    get.onsuccess = () => {
      if (get.result) index.put(changeFolders(get.result, { type: 'move', folder: '', piece: id }), 'folders');
    };
    tx.objectStore('pieces').delete(id);
    return tx.objectStore('files').delete(id);
  });
  if (!remote) return removal;
  // A tombstone on the server protects other browsers' old backups, even
  // when this browser blocks access to IndexedDB during an explicit removal.
  await removal.catch(() => {
    migrationWarning = new Error(macBeta ? 'Removed from the Mac beta library. An older copy could not be cleared.' : 'The shared piece was removed. This browser could not clear an older local copy.');
  });
}
