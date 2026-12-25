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
  const table = () => client.from('studio_records');
  const owned = (query, kind) => query.eq('owner_id', owner).eq('kind', kind);

  async function get(kind, id) {
    const result = await owned(table().select('data,revision'), kind).eq('record_id', id).maybeSingle();
    if (result.error) throw new Error(retry);
    return result.data;
  }

  // Only retry known conflicts. For network errors the outcome may be
  // unknown, so a replacement must never discard a possibly committed file.
  async function write(kind, id, previous, data) {
    const result = await (previous
      ? owned(table().update({ data, revision: previous.revision + 1 }), kind)
        .eq('record_id', id).eq('revision', previous.revision)
      : table().insert({ owner_id: owner, kind, record_id: id, data }))
      .select('revision').maybeSingle();
    if (result.error?.code === '23505') return false;
    if (result.error) throw new Error(retry);
    return !!result.data;
  }

  async function edit(kind, id, transform) {
    for (let i = 0; i < 6; i++) {
      const row = await get(kind, id);
      const data = transform(row?.data);
      if (row && JSON.stringify(row.data) === JSON.stringify(data)) return data;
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
          if (row.data.pending) await finishRemoval(row.record_id, row.data.pending);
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
    const previous = update ? await requirePiece(id) : null;
    if (previous && seen.get(id) !== previous.data.path) throw new Error(changed);
    const path = owner + '/' + crypto.randomUUID();
    const result = await bucket.upload(path, scoreBlob(file, music), {
      contentType: 'application/octet-stream', cacheControl: '0', upsert: false,
    });
    if (result.error) throw new Error('Your account couldn’t save this file. Check your connection and available space.');
    const next = { entry, path, retired: previous ? [...(previous.data.retired ?? []), previous.data.path] : [] };
    if (!await write('piece', id, previous, next)) {
      await bucket.remove([path]);
      throw new Error(changed);
    }
    seen.set(id, path);
    if (previous) await removeRetired(id, next).catch(() => {}); // retried by list
    return entry;
  }

  async function remove(id) {
    const row = await get('piece', id);
    if (!row) throw new Error(missing);
    const paths = row.data.deleted ? row.data.pending : [...(row.data.retired ?? []), row.data.path];
    if (!row.data.deleted && (seen.get(id) !== row.data.path ||
      !await write('piece', id, row, { deleted: true, pending: paths }))) throw new Error(changed);
    if (paths) await finishRemoval(id, paths);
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
  const clearHistory = async id => { await edit('history', id, () => ({ rounds: [], clearedAt: Date.now() })); };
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
    let count = 0;
    for (const entry of guest.entries) {
      if (known.has(entry.id) || removed.includes(entry.id)) continue;
      const { file, music } = await guest.read(entry.id);
      await store(entry, file, music);
      known.add(entry.id);
      count++;
    }
    for (const [key, value] of guest.metadata) {
      if (key === 'folders') await edit('folders', 'all', old => mergeFolders(old, value, eligible));
      if (!Array.isArray(key) || !eligible(key[1])) continue;
      const [kind, id] = key;
      if (kind === 'history') {
        const attempts = readHistory(value);
        await edit(kind, id, data => {
          const rounds = data?.rounds ?? [];
          const fresh = attempts.filter(attempt => !data?.clearedAt || attempt.at > data.clearedAt);
          return { ...data, rounds: rounds.length
            ? fresh.reverse().reduce(withAttempt, readHistory(rounds)) : fresh };
        });
      }
      if (kind === 'fingering') await edit(kind, id, data => readChoices({ ...readChoices(value), ...data }));
    }
    if (guest.fifths) await fifths(guest.fifths);
    if (guest.guitar) await guitar(guest.guitar);
    return count;
  }

  return { list, read, store, remove, folders, fingering, history, addAttempt, clearHistory, fifths, guitar, importGuest };
}
