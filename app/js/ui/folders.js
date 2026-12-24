// The sidebar and the naming/move dialog share one selected folder. Virtual
// views never become destinations. Membership belongs to the piece ID only.
import { $, html, svg } from './dom.js';
import { folders, newId } from '../library.js';
import { starterFolders } from '../folders.js';

/** @typedef {{id: string, title: string}} Piece
 *  @typedef {import('../folders.js').Change} Change */

const icon = name => svg('svg', { class: 'icon', 'aria-hidden': 'true' }, svg('use', { href: '#i-' + name }));

/** @param {() => void} redraw */
export function createFolders(redraw) {
  const dialog = $('folderDialog'), input = $('folderName'), destination = $('folderDestination');
  let selected = 'all', list = starterFolders(), version = 0;
  const member = new Map();
  const current = () => list.find(f => f.id === selected);

  async function refresh() {
    const at = ++version;
    const latest = await folders();
    if (at === version) list = latest;
  }

  /** @param {Change} change */
  async function apply(change) {
    const latest = await folders(change);
    version++;
    list = latest;
  }

  function notice(message = '') {
    $('folderNotice').textContent = message;
    $('folderNotice').hidden = !message;
  }
  $('libraryDialog').addEventListener('close', () => notice());

  function focusSelection() {
    const active = $('folders').querySelector('[aria-pressed=true]');
    active?.focus({ preventScroll: true });
    active?.scrollIntoView({ block: 'nearest' });
  }

  function choose(id) {
    selected = id;
    notice();
    redraw();
    $('libraryDialog').scrollTop = 0;
    focusSelection();
  }

  /** @param {Change['type']} type @param {Piece} [piece] */
  function edit(type, piece) {
    const active = current(), moving = type === 'move', removing = type === 'delete';
    const naming = type === 'create' || type === 'rename';
    const { heading, submit } = {
      create: { heading: 'New folder', submit: 'Create folder' },
      rename: { heading: 'Rename folder', submit: 'Rename' },
      delete: { heading: 'Delete folder?', submit: 'Delete folder' },
      move: { heading: 'Move piece', submit: 'Move' },
    }[type];
    $('folderHeading').textContent = heading;
    $('folderSubmit').textContent = submit;
    $('folderSubmit').classList.toggle('danger', removing);
    $('folderError').hidden = true;
    $('folderDetails').hidden = naming;
    $('folderDetails').textContent = removing
      ? 'Delete “' + active.name + '”? Its pieces will stay in the library under Unfiled.'
      : piece?.title ?? '';
    $('nameField').hidden = !naming;
    $('moveField').hidden = !moving;
    input.value = type === 'rename' ? active.name : '';
    if (moving) {
      destination.replaceChildren(html('option', { value: '' }, 'Unfiled'),
        ...list.map(f => html('option', { value: f.id }, f.name)));
      destination.value = member.get(piece.id)?.id ?? '';
    }
    const folder = type === 'create' ? newId().slice('local:'.length) : active?.id;
    $('folderForm').onsubmit = async event => {
      event.preventDefault();
      if ($('folderSubmit').disabled) return;
      $('folderSubmit').disabled = true;
      const target = moving ? destination.value : folder;
      try {
        await apply({ type, folder: target, name: naming ? input.value : undefined, piece: piece?.id });
        dialog.close();
        if (moving) {
          redraw();
          notice('Moved “' + piece.title + '” to ' + (list.find(f => f.id === target)?.name ?? 'Unfiled') + '.');
          focusSelection();
        } else choose(removing ? 'unfiled' : target);
      } catch (error) {
        $('folderError').textContent = error instanceof Error ? error.message : 'Could not save this folder.';
        $('folderError').hidden = false;
        if (naming) input.focus();
      } finally { $('folderSubmit').disabled = false; }
    };
    dialog.showModal();
    if (naming) { input.focus(); input.select(); }
    else if (moving) destination.focus();
    else dialog.querySelector('.secondary').focus();
  }

  $('newFolder').onclick = () => edit('create');
  $('renameFolder').onclick = () => edit('rename');
  $('deleteFolder').onclick = () => edit('delete');
  dialog.oncancel = event => { if ($('folderSubmit').disabled) event.preventDefault(); };
  dialog.addEventListener('click', event => {
    if ($('folderSubmit').disabled) { event.preventDefault(); event.stopPropagation(); }
  }, true);

  /** @template {Piece} T @param {T[]} entries @returns {T[]} */
  function filter(entries) {
    if (selected !== 'unfiled' && !current()) selected = 'all';
    const ids = new Set(entries.map(piece => piece.id));
    member.clear();
    for (const f of list) for (const id of f.pieces) if (ids.has(id)) member.set(id, f);
    const link = (id, name, count, glyph) => {
      const button = html('button', { onclick: () => choose(id), title: name }, icon(glyph),
        html('span', {}, name), html('small', {}, String(count)));
      button.setAttribute('aria-pressed', String(selected === id));
      button.setAttribute('aria-label', name);
      return button;
    };
    const focused = $('folders').contains(document.activeElement);
    $('folders').replaceChildren(
      link('all', 'All pieces', entries.length, 'library'),
      link('unfiled', 'Unfiled', entries.length - member.size, 'unfiled'),
      ...list.map(f => link(f.id, f.name, f.pieces.filter(id => ids.has(id)).length, 'folder')),
    );
    if (focused) focusSelection();
    const visible = entries.filter(piece => selected === 'all' || (member.get(piece.id)?.id ?? 'unfiled') === selected);
    $('folderTitle').textContent = current()?.name ?? (selected === 'unfiled' ? 'Unfiled' : 'All pieces');
    $('renameFolder').hidden = $('deleteFolder').hidden = !current();
    $('folderEmpty').hidden = visible.length > 0;
    $('folderEmpty').textContent = selected === 'unfiled' ? 'All your pieces are filed.'
      : 'Add sheet music here, or choose Move beside a piece in All pieces.';
    return visible;
  }

  /** @param {Piece} piece */
  function moveButton(piece) {
    const move = html('button', { className: 'moveSong', title: 'Move to folder', onclick: () => edit('move', piece) },
      icon('move'), html('span', {}, 'Move'));
    move.setAttribute('aria-label', 'Move ' + piece.title + ' to folder');
    move.setAttribute('aria-haspopup', 'dialog');
    return move;
  }

  /** Files must already be saved. A folder disappearing in another browser
   * should never make an otherwise successful save look like a failure.
   * @param {string} id */
  async function fileNew(id) {
    if (!current()) return;
    notice();
    try { await apply({ type: 'move', piece: id, folder: selected }); }
    catch {
      selected = 'all';
      return 'Saved under Unfiled. Reopen Pieces to try moving it again.';
    }
  }

  return { filter, refresh, fileNew, moveButton, name: id => selected === 'all' ? member.get(id)?.name : undefined };
}
