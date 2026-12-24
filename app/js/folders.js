// Folder names are display text. Membership uses stable piece IDs and never
// changes the file, its reviewed notes or a player's practice history.
/** @typedef {{id: string, name: string, pieces: string[]}} Folder
 * @typedef {{type: 'create'|'rename'|'delete'|'move', folder: string, name?: string, piece?: string}} Change
 */

/** @returns {Folder[]} */
export function starterFolders() {
  return [{ id: 'hymns', name: 'Hymns', pieces: [] }, { id: 'disney', name: 'Disney', pieces: [] }];
}

export class FolderError extends Error {}

const clean = name => typeof name === 'string' ? name.normalize().trim().replace(/\s+/g, ' ') : '';
const unique = name => name.toLowerCase();
const validFolder = id => typeof id === 'string' && /^[\w-]{1,64}$/.test(id) && !['all', 'unfiled'].includes(id);
const validPiece = id => typeof id === 'string' && /^(?:local:\d{1,10}(?:-\d{1,10}){3}|[\w.-]{1,160})$/.test(id);

/** @param {unknown} data @returns {Folder[]} */
export function readFolders(data) {
  const ids = new Set(), names = new Set(['all pieces', 'unfiled']), members = new Set();
  if (!Array.isArray(data)) throw new FolderError('The folder list could not be read.');
  return data.map(item => {
    const { id, name, pieces } = item ?? {};
    if (!validFolder(id) || ids.has(id) || !name || clean(name) !== name || name.length > 60 ||
        names.has(unique(name)) || !Array.isArray(pieces)) throw new FolderError('The folder list is damaged.');
    ids.add(id);
    names.add(unique(name));
    for (const piece of pieces) {
      if (!validPiece(piece) || members.has(piece)) throw new FolderError('A folder contains an invalid piece.');
      members.add(piece);
    }
    return { id, name, pieces };
  });
}

// Apply one intent to the latest data, so two browser windows creating or
// changing different folders never overwrite each other's catalogue.
/** @param {Folder[]} folders @param {Change} change @returns {Folder[]} */
export function changeFolders(folders, change) {
  const { type, folder, piece } = change ?? {};
  const found = folders.find(f => f.id === folder);
  if (type === 'move' && (folder === '' || found)) {
    if (!validPiece(piece)) throw new FolderError('Only saved or included pieces can be moved.');
    return folders.map(f => {
      const pieces = f.pieces.filter(id => id !== piece);
      if (f === found) pieces.push(piece);
      return { ...f, pieces };
    });
  }
  if (!validFolder(folder)) throw new FolderError('Choose a folder.');
  if (type !== 'create' && !found) throw new FolderError('That folder no longer exists. Reopen Pieces and try again.');
  if (type === 'delete') return folders.filter(f => f !== found);
  if (type !== 'create' && type !== 'rename') throw new FolderError('Unknown folder action.');
  const name = clean(change.name);
  if (!name || name.length > 60 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new FolderError('Choose a folder name between 1 and 60 characters.');
  }
  if (['all pieces', 'unfiled'].includes(unique(name)) || folders.some(
    f => f !== found && unique(f.name) === unique(name))) throw new FolderError('That folder name is already in use.');
  if (type === 'rename') return folders.map(f => f === found ? { ...f, name } : f);
  if (found) throw new FolderError('That folder already exists.');
  return [...folders, { id: folder, name, pieces: [] }];
}
