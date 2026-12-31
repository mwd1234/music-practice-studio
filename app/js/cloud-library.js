// Signed-in storage. One row per piece or progress document. Every edit
// compares revisions, then retries the user's intent against the latest row.
// Original files and reviewed scores share one immutable, private object.
import { changeFolders, readFolders, starterFolders } from './folders.js';
import { changeFinger, readChoices } from './engine/fingering.js';
import { readHistory, withAttempt } from './history.js';
import { mergeFifths, readFifths } from './fifths-progress.js';
import { mergeGuitar, readGuitar } from './guitar-progress.js';

const missing = 'That piece was removed. Reopen Pieces to refresh your library.';
const changed = 'This piece changed on another device. Reopen it before editing.';
const retry = 'Couldn’t sync your account. Check your connection and try again.';
const limit = 32 * 1024 * 1024;

// The account couldn't be reached or refused a write. Anything else is about one piece.
class SyncError extends Error {}

// The database returns a document's keys in its own order.
const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
const same = (a, b) => JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));

export function mergeFolders(current, incoming, eligible) {
  const folders = readFolders(current ?? incoming ?? starterFolders()).map(f => ({ ...f, pieces: [...f.pieces] }));
  if (!current || !incoming) {
    return folders.map(f => ({ ...f, pieces: f.pieces.filter(eligible) }));
  }
  const assigned = new Set(folders.flatMap(f => f.pieces));
  for (const folder of readFolders(incoming)) {
    let match = folders.find(f => f.id === folder.id) ??
      folders.find(f => f.name.toLowerCase() === folder.name.toLowerCase());
    if (!match) { match = { ...folder, pieces: [] }; folders.push(match); }
    for (const id of folder.pieces) {
      if (!assigned.has(id) && eligible(id)) {
        match.pieces.push(id);
        assigned.add(id);
      }
    }
  }
  return readFolders(folders);
}

export function scoreBlob(file, music) {
  const header = new TextEncoder().encode(JSON.stringify({
    type: file.type, lastModified: file.lastModified, music,
  }));
  if (header.length + file.size + 4 > limit) throw new Error('Choose a score smaller than 32 MB for your account.');
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, header.length);
  return new Blob([size, header, file], { type: 'application/octet-stream' });
}

export async function unpackScore(blob, name) {
  const length = new DataView(await blob.slice(0, 4).arrayBuffer()).getUint32(0);
  if (!length || length + 4 > blob.size || blob.size > limit) throw new Error('Could not read the saved score.');
  const { type, lastModified, music } = JSON.parse(await blob.slice(4, length + 4).text());
  const file = new File([blob.slice(length + 4)], name, { type, lastModified });
  return { file, music };
}

export function cloudLibrary(client, owner) {
  const bucket = client.storage.from('studio-scores');
  const seen = new Map();
  // Files sent by saves whose reply never came. If the account points at one of these,
  // the save did arrive, and it was this device's.
  /** @type {Map<string, Set<string>>} */
  const unanswered = new Map();
  const ours = (id, path) => seen.get(id) === path || !!unanswered.get(id)?.has(path);
  const table = () => client.from('studio_records');
  const owned = (query, kind) => query.eq('owner_id', owner).eq('kind', kind);

  async function get(kind, id) {
    const result = await owned(table().select('data,revision'), kind).eq('record_id', id).maybeSingle();
    if (result.error) throw new SyncError(retry);
    return result.data;
  }

  // Only retry known conflicts. For network errors the outcome may be
  // unknown, so a replacement must never discard a possibly committed file.
  // A browser can also send one write twice when a connection drops before the
  // reply. The second copy then conflicts with the first, so check before
  // treating `false` as somebody else's change.
  async function write(kind, id, previous, data) {
    const result = await (previous
      ? owned(table().update({ data, revision: previous.revision + 1 }), kind)
        .eq('record_id', id).eq('revision', previous.revision)
      : table().insert({ owner_id: owner, kind, record_id: id, data }))
      .select('revision').maybeSingle();
    if (result.error?.code === '23505') return false;
    if (result.error) throw new SyncError(retry);
    return !!result.data;
  }

  async function edit(kind, id, transform) {
    let sent;
    for (let i = 0; i < 6; i++) {
      const row = await get(kind, id);
      if (row && sent && same(row.data, sent)) return sent;
      const data = sent = transform(row?.data);
      if (row && same(row.data, data)) return data;
      if (await write(kind, id, row, data)) return data;
    }
    throw new Error('Another device is updating your library. Please retry.');
  }

  async function list() {
    const entries = [], removed = [];
    for (let start = 0; ; start += 250) {
      const { data, error } = await owned(table().select('record_id,data,revision'), 'piece')
        .order('record_id').range(start, start + 249);
      if (error) throw new Error(retry);
      for (const row of data) {
        if (row.data.deleted) {
          removed.push(row.record_id);
          // The marker stays until this succeeds. Other pieces can still be listed.
          if (row.data.pending) await finishRemoval(row.record_id, row.data.pending).catch(() => {});
        }
        else {
          const entry = row.data.entry;
          if (entry?.id !== row.record_id || typeof entry.title !== 'string' || typeof entry.filename !== 'string') {
            throw new Error('One of your saved pieces couldn’t be read.');
          }
          entries.push(entry);
          if (row.data.retired?.length) await removeRetired(row.record_id, row.data);
          if (!seen.has(entry.id)) seen.set(entry.id, row.data.path);
        }
      }
      if (data.length < 250) return { entries, removed };
    }
  }

  const validPath = path => typeof path === 'string' && path.startsWith(owner + '/') &&
    /^[0-9a-f-]{36}$/.test(path.slice(owner.length + 1));

  // A tab can close between replacing the database pointer and disposing
  // of the old file. Keep old paths until Storage acknowledges removal.
  async function removeRetired(id, data) {
    const paths = data.retired.filter(path => validPath(path) && path !== data.path);
    if (!paths.length) return;
    const { error } = await bucket.remove(paths);
    if (error) return;
    await edit('piece', id, current => {
      if (!current?.retired) return current;
      return { ...current, retired: current.retired.filter(path => !paths.includes(path)) };
    });
  }

  async function requirePiece(id) {
    if (!id.startsWith('local:')) return;
    const row = await get('piece', id);
    if (!row || row.data.deleted || !validPath(row.data.path)) throw new Error(missing);
    return row;
  }

  async function read(id) {
    const row = await requirePiece(id);
    const { data, error } = await bucket.download(row.data.path);
    if (error) throw new Error(retry);
    const content = await unpackScore(data, row.data.entry.filename);
    seen.set(id, row.data.path);
    return { ...content, entry: row.data.entry };
  }

  async function store(entry, file, music, update = false) {
    const id = entry.id;
    if (!/^local:\d{1,10}(?:-\d{1,10}){3}$/.test(id)) throw new Error('Save this piece before syncing.');
    const sent = unanswered.get(id) ?? new Set();
    const previous = update ? await requirePiece(id) : sent.size ? await get('piece', id) : null;
    if (previous && !ours(id, previous.data.path)) throw new Error(changed);
    const path = owner + '/' + crypto.randomUUID();
    const result = await bucket.upload(path, scoreBlob(file, music), {
      contentType: 'application/octet-stream', cacheControl: '0', upsert: false,
    });
    if (result.error) throw new SyncError('Your account couldn’t save this file. Check your connection and available space.');
    const next = { entry, path, retired: [...new Set([...(previous?.data.retired ?? []), ...(previous ? [previous.data.path] : []), ...sent])] };
    unanswered.set(id, new Set([...sent, path]));
    if (!await write('piece', id, previous, next) && (await get('piece', id))?.data.path !== path) {
      unanswered.set(id, sent);
      await bucket.remove([path]);
      throw new Error(changed);
    }
    unanswered.delete(id);
    seen.set(id, path);
    if (next.retired.length) await removeRetired(id, next).catch(() => {}); // retried by list
    return entry;
  }

  async function remove(id) {
    const row = await get('piece', id);
    if (!row) throw new Error(missing);
    let data = row.data;
    if (!data.deleted) {
      if (!ours(id, data.path)) throw new Error(changed);
      const removal = { deleted: true, pending: [...new Set([...(data.retired ?? []), data.path, ...(unanswered.get(id) ?? [])])] };
      data = await write('piece', id, row, removal) ? removal : (await get('piece', id))?.data;
      if (!data?.deleted) throw new Error(changed);
    }
    if (data.pending) await finishRemoval(id, data.pending);
  }

  async function finishRemoval(id, paths) {
    await Promise.all([
      clearHistory(id), edit('fingering', id, () => ({})),
      edit('folders', 'all', data => changeFolders(readFolders(data ?? starterFolders()), { type: 'move', folder: '', piece: id })),
    ]);
    if (paths.every(validPath)) {
      const { error } = await bucket.remove(paths);
      if (error) throw new Error('Piece removed from your list. Reconnect and retry to finish deleting its file.');
      await edit('piece', id, () => ({ deleted: true }));
    }
    seen.delete(id);
    unanswered.delete(id);
  }

  const folders = async change => change
    ? edit('folders', 'all', data => changeFolders(readFolders(data ?? starterFolders()), change))
    : readFolders((await get('folders', 'all'))?.data ?? starterFolders());
  async function fingering(id, change) {
    if (!change) return readChoices((await get('fingering', id))?.data ?? {});
    await requirePiece(id);
    return edit('fingering', id, data => changeFinger(readChoices(data ?? {}), change));
  }
  const history = async id => readHistory((await get('history', id))?.data?.rounds ?? []);
  async function addAttempt(id, attempt) {
    if (id.startsWith('local:')) {
      const piece = await get('piece', id);
      if (piece?.data?.deleted) return;
      if (!piece) throw new Error(missing);
    }
    await edit('history', id, data => {
      if (data?.clearedAt && attempt.at <= data.clearedAt) return data;
      return { ...data, rounds: withAttempt(readHistory(data?.rounds ?? []), attempt) };
    });
  }
  // Everything up to the newest round cleared stays cleared, even if another device sends it
  // again. Never use this device's clock: if it runs fast, later practice would be discarded.
  const clearHistory = async id => {
    await edit('history', id, data => ({ rounds: [], clearedAt: Math.max(data?.clearedAt ?? 0, ...(data?.rounds ?? []).map(r => r.at)) }));
  };
  const empty = { completed: [], best: [] };
  const fifths = async change => change
    ? edit('fifths', 'all', data => mergeFifths(readFifths(data ?? empty), readFifths(change)))
    : readFifths((await get('fifths', 'all'))?.data ?? empty);
  const guitar = async change => {
    if (!change) return readGuitar((await get('guitar', 'all'))?.data ?? {});
    const { calibration, corrections, ...lessons } = change;
    return edit('guitar', 'all', data => mergeGuitar(readGuitar(data ?? {}), lessons));
  };

  async function importGuest(guest) {
    const { entries, removed } = await list();
    const known = new Set(entries.map(e => e.id));
    const eligible = id => !removed.includes(id) && (!id.startsWith('local:') || known.has(id));
    let count = 0, inARow = 0, reason = '';
    const failed = [];
    for (const entry of guest.entries) {
      if (known.has(entry.id) || removed.includes(entry.id)) continue;
      // One piece that can't be copied must not hold back the others. Three connection
      // failures in a row mean the rest would only time out too.
      if (inARow === 3) { failed.push(entry.title); continue; }
      try {
        const { file, music } = await guest.read(entry.id);
        await store(entry, file, music);
        known.add(entry.id);
        count++;
        inARow = 0;
      } catch (error) {
        failed.push(entry.title);
        reason = error instanceof Error ? error.message : retry;
        if (error instanceof SyncError) inARow++;
      }
    }
    for (const [key, value] of guest.metadata) {
      if (key === 'folders') await edit('folders', 'all', old => mergeFolders(old, value, eligible));
      if (!Array.isArray(key) || !eligible(key[1])) continue;
      const [kind, id] = key;
      if (kind === 'history') {
        const attempts = readHistory(value);
        await edit(kind, id, data => {
          const saved = readHistory(data?.rounds ?? []);
          const fresh = attempts.filter(attempt => !data?.clearedAt || attempt.at > data.clearedAt);
          // A long log keeps a summary of the rounds it no longer lists. It can't be replayed
          // into another log, so add the account's rounds to it instead. Rounds from before
          // the summary can't be added, so never do this if the account would lose any.
          const summary = fresh.at(-1)?.checkpoint;
          const start = !saved.length || (summary && !saved.at(-1).checkpoint && saved.at(-1).at >= summary.through);
          const [base, added] = start ? [fresh, saved] : [saved, fresh];
          return { ...data, rounds: [...added].reverse().reduce(withAttempt, base) };
        });
      }
      if (kind === 'fingering') await edit(kind, id, data => readChoices({ ...readChoices(value), ...data }));
    }
    if (guest.fifths) await fifths(guest.fifths);
    if (guest.guitar) await guitar(guest.guitar);
    if (failed.length) {
      const named = failed.slice(0, 3).map(title => `“${title}”`).join(', ') + (failed.length > 3 ? ` and ${failed.length - 3} more` : '');
      throw new Error(`Couldn’t copy ${named}. ${reason} Everything else was copied.`);
    }
    return count;
  }

  return { list, read, store, remove, folders, fingering, history, addAttempt, clearHistory, fifths, guitar, importGuest };
}
