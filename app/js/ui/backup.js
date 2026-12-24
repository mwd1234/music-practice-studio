import { macBeta } from '../studio-mode.js';
import { $, html, svg } from './dom.js';

const endpoint = '/api/library/backup';
const button = (id, text) => html('button', { id, type: 'button' }, text);

async function request(headers, body = undefined) {
  let response;
  try {
    response = await fetch(endpoint, {
      method: body ? 'POST' : 'GET', body, mode: 'same-origin', redirect: 'error', cache: 'no-store',
      headers: { 'X-Piano-Library': '1', ...headers },
    });
  } catch { throw new Error('Couldn’t reach the local library. Check that Studio is running.'); }
  if (!response.ok) {
    const message = await response.json().catch(() => null);
    throw new Error(message?.error || (macBeta ? 'Couldn’t access this library. Reopen Studio and try again.' : 'Couldn’t access the library. Open Studio with the local launcher.'));
  }
  return response;
}

async function download(previous) {
  const response = await request(previous ? { 'X-Studio-Backup': 'previous' } : {});
  const filename = response.headers.get('Content-Disposition')?.match(/filename="([^"]+\.mpsbackup)"/)?.[1];
  if (!filename) throw new Error(macBeta ? 'Couldn’t prepare your backup. Reopen Studio and try again.' : 'Open Studio with the local launcher to download a backup.');
  const href = URL.createObjectURL(await response.blob());
  const link = html('a', { href, download: filename });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60000);
}

async function readBackup(file, token = 'preview') {
  const response = await request({ 'Content-Type': 'application/octet-stream', 'X-Studio-Restore': token }, file);
  return response.json();
}

function comparison({ current, incoming }) {
  const body = html('tbody');
  function row(label, field) {
    const format = value => typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value.toLocaleString();
    body.append(html('tr', {}, html('th', { scope: 'row' }, label),
      html('td', {}, format(current[field])), html('td', {}, format(incoming[field]))));
  }
  row('Saved pieces', 'pieces');
  row('Folders', 'folders');
  row('Piano rounds', 'rounds');
  row('Finger choices', 'fingerings');
  row('Piano calibration', 'calibration');
  row('Guitar data', 'guitar');
  row('Theory progress', 'fifths');
  return html('table', {},
    html('caption', {}, 'Backup from ' + new Date(incoming.created).toLocaleString()),
    html('thead', {}, html('tr', {}, ...['Library', 'Now', 'Backup'].map(text => html('th', { scope: 'col' }, text)))),
    body);
}

export function createBackup() {
  const trigger = $('studioBackup');
  const local = !!document.querySelector('meta[name="piano-library"][content="local"]');
  const close = button('backupClose', '');
  close.setAttribute('aria-label', 'Close');
  close.append(svg('svg', { viewBox: '0 0 20 20', width: 20, height: 20, 'aria-hidden': 'true' },
    svg('path', { d: 'M5 5l10 10M15 5L5 15', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round' })));
  const heading = html('h2', { id: 'backupTitle' }, 'Backup & restore');
  const content = html('div');
  const status = html('p', { id: 'backupStatus', role: 'status' });
  const dialog = html('dialog', { id: 'backupDialog' }, html('div', { className: 'backupHead' }, heading, close), content, status);
  dialog.setAttribute('aria-labelledby', heading.id);
  document.body.append(dialog);

  const save = button('backupDownload', 'Download backup');
  const choose = button('backupChoose', 'Choose a backup');
  const previous = button('backupPrevious', 'Download last recovery copy');
  const file = html('input', { type: 'file', id: 'backupFile', hidden: true });
  const cancel = button('backupCancel', 'Cancel');
  const replace = button('backupReplace', 'Replace library');
  const actions = (...buttons) => html('div', { className: 'backupActions' }, ...buttons);
  const controls = [close, save, choose, previous, cancel, replace];
  previous.hidden = true;

  function home() {
    heading.textContent = 'Backup & restore';
    content.classList.remove('backupReview');
    replace.onclick = null;
    status.textContent = '';
    content.replaceChildren(
      html('p', {}, 'Take your saved pieces, folders, finger choices, practice history and calibration to another Mac or PC. Guitar and theory progress travel with you.'),
      actions(save, choose), file,
      html('p', { className: 'backupNote' }, 'Keep your .mpsbackup file private. It includes original uploads and is unencrypted. ' +
        (macBeta ? 'Display and sound preferences stay in this app.' : 'Browser-only settings stay here.')),
      previous);
  }

  async function run(message, action) {
    status.textContent = message;
    status.classList.remove('backupError');
    for (const control of controls) control.disabled = true;
    try { await action(); }
    catch (error) {
      home();
      status.classList.add('backupError');
      status.textContent = error instanceof Error ? error.message : 'Couldn’t complete the request. Try again.';
    } finally { for (const control of controls) control.disabled = false; }
  }

  function review(selected, preview) {
    heading.textContent = 'Review backup';
    content.classList.add('backupReview');
    status.textContent = '';
    content.replaceChildren(comparison(preview),
      html('p', {}, macBeta
        ? 'Restoring replaces the Mac beta library. Studio saves a local recovery copy before replacing any data.'
        : 'Close other Studio tabs first. Restoring replaces this computer’s shared library. Studio saves a local recovery copy before replacing any data.'),
      actions(cancel, replace));
    replace.onclick = () => run('Restoring your library…', async () => {
      const result = await readBackup(selected, preview.token);
      home();
      if (result.recovery) previous.hidden = false;
      status.textContent = (macBeta ? 'Mac beta library restored.' : 'Library restored. Reopen your practice tabs to see the changes.') +
        (result.recovery ? ' Your previous library is saved in the Studio data folder.' : '');
    });
    dialog.scrollTop = 0;
  }

  trigger.onclick = () => {
    if (local) {
      home();
      request({ 'X-Studio-Backup': 'status' }).then(response => response.json()).then(data => {
        if (data.recovery) previous.hidden = false;
      }).catch(() => {});
    } else {
      content.replaceChildren(html('p', {}, macBeta ? 'Reopen Studio to try connecting to the Mac beta library.' : 'This page saves practice in this browser only. Open Music Practice Studio with the local launcher to back up or restore its shared library.'));
    }
    dialog.showModal();
  };
  close.onclick = () => dialog.close();
  dialog.oncancel = event => { if (close.disabled) event.preventDefault(); };
  dialog.onclose = () => { replace.onclick = null; };
  cancel.onclick = () => { home(); choose.focus(); };
  choose.onclick = () => file.click();
  file.onchange = async () => {
    const selected = file.files[0];
    file.value = '';
    if (!selected) return;
    await run('Checking the backup…', async () => review(selected, await readBackup(selected)));
    if (cancel.isConnected) cancel.focus({ preventScroll: true });
  };
  for (const control of [save, previous]) {
    control.onclick = () => run('Preparing your download…', async () => {
      await download(control === previous);
      status.textContent = 'Download started. Keep the file somewhere safe.';
    });
  }
}
