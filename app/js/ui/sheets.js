// One library entry holds the original page(s) and, once approved, a playable
// draft. Merely opening a page never submits it for recognition or saves it.
import { attachOnly, macBeta, online, paired } from '../studio-mode.js';
import { $ } from './dom.js';
import { createSheetView, identifySheet } from './sheet-view.js';
import { createScoreReview } from './score-review.js';
import { createScanReport } from './scan-report.js';
import * as library from '../library.js';

/** @typedef {import('../library.js').LibraryEntry} Entry */
/** @typedef {import('../music/import.js').Imported} Music */

const laptopScanner = 'Couldn’t reach the scanner on your laptop. Keep Studio open there and reconnect this device.';

/** @param {Blob} file @param {string} type @param {AbortSignal} signal */
async function recognize(file, type, signal) {
  const offline = paired ? laptopScanner : 'Start the updated local server with npm start to scan. You can still save the original or attach notes.';
  if (!paired && !['localhost', '127.0.0.1'].includes(location.hostname)) throw new Error(offline);
  const endpoint = new URL('/api/scan', location.origin);
  const status = await fetch(endpoint, { signal, mode: 'same-origin', redirect: 'error', cache: 'no-store' });
  if (!status.ok || !status.headers.get('content-type')?.includes('json')) throw new Error(offline);
  if (!(await status.json()).available) {
    if (paired) throw new Error('Set up the scanner on your laptop first, then try again. You can also save the original or attach notes.');
    throw new Error('Choose Set up scanner in the Studio window and retry. For the ZIP download, open Set Up Scanner in the extracted folder. From source, run npm run setup:scanner.');
  }
  const result = await fetch(endpoint, { method: 'POST', signal, mode: 'same-origin', redirect: 'error',
    headers: { 'Content-Type': type }, body: file });
  if (paired && (result.status === 401 || result.status === 403)) throw new Error(laptopScanner);
  if (!result.ok) throw new Error((await result.json()).error || 'The scan could not be completed.');
  return new File([await result.blob()], 'Scan.musicxml');
}

/**
 * @param {Parameters<typeof createScoreReview>[0] & {
 *  unmute: () => void,
 *  saved: (entry: Entry, music?: Music, editedBar?: number) => Promise<void>,
 *  practice: (item: Entry, music: Music, bar: number) => Promise<void>
 * }} controls
 */
export function createSheets({ audio, prepare, muted, unmute, saved, practice }) {
  const dialog = $('sheetDialog');
  $('onlineScanner').hidden = !online;
  const view = createSheetView(error, i => {
    if (!pending && !saving) review.show(i);
  });
  const report = createScanReport({
    jump: i => review.show(i),
    revert: i => review.restore(i, source.check?.bars[i]?.original),
  });
  const review = createScoreReview({ audio, muted, prepare: enableSound, onBar(i, measure) {
    report.show(i, measure);
    view.highlight(i);
    showActions();
  } });
  /** @type {{file: File, type: string, pages: number, scanPage?: number, entry?: Entry, id?: string, replaced?: boolean, warnings: string[], check?: Music['check']}} */
  let source;
  /** @type {AbortController|null} */
  let pending = null;
  /** @type {AbortController|null} */
  let locating = null;
  let saving = false;
  let listenAfterScan = false;

  async function linkMeasures() {
    locating?.abort();
    const labels = review.song.measures.map((m, i) => m.number ?? String(i + 1));
    view.link(source.check?.bars ?? [], labels, source.check?.rotation);
    if (source.check || !labels.length) return;
    const controller = locating = new AbortController();
    $('sheetBarHint').textContent = 'Finding bars…';
    try {
      const map = await view.locate(labels.length, source.scanPage, controller.signal);
      if (!controller.signal.aborted) view.link(map.bars, labels, map.rotation);
    } catch {
      // Original viewing and the bar picker stay available without a map.
      if (!controller.signal.aborted) view.link([], labels);
    } finally { if (locating === controller) locating = null; }
  }

  function needsSave() {
    return !source.entry?.playable || source.replaced || review.editedBar != null ||
      $('sheetName').value.trim() !== source.entry.title || view.rotation !== (source.entry.rotation ?? 0);
  }

  function showActions() {
    $('sheetBarTools').hidden = !review.song || !!pending;
    if (!review.song) return;
    const number = review.song.measures[review.index].number ?? String(review.index + 1);
    $('sheetBar').textContent = 'Bar ' + number;
    $('sheetPractice').disabled = saving || !review.canPractice;
    $('sheetPractice').querySelector('span').textContent = needsSave() ? 'Save & practice' : 'Practice';
    $('sheetPractice').title = review.canPractice ? 'Practice measure ' + number : 'Choose a bar with a new note.';
  }

  $('sheetName').oninput = showActions;
  $('rotateSheet').addEventListener('click', showActions);
  $('reviewListen').addEventListener('click', () => {
    if (muted()) { unmute(); options(); }
  }, true);
  $('sheetFix').onclick = () => {
    stop();
    read(false);
    const edit = $('reviewNote').disabled ? $('addNote') : $('reviewNote');
    edit.focus({ preventScroll: true });
    $('reviewStaff').scrollIntoView({ block: 'start' });
  };

  function enableSound() {
    $('sheetSoundError').hidden = true;
    return !muted() && prepare();
  }

  function blocked() {
    review.stop();
    read(false);
    $('sheetSoundError').textContent = macBeta ? 'Tap Play piece to restart sound.' : 'Sound is paused by your browser. Tap Play piece to try again.';
    $('sheetSoundError').hidden = false;
  }

  $('sheetUnmute').onclick = () => {
    unmute();
    options();
    if (review.song && !pending) review.play();
    else enableSound();
  };

  function error(message = '') {
    $('sheetError').textContent = message;
    $('sheetError').hidden = !message;
    if (message) requestAnimationFrame(() => $('sheetError').scrollIntoView({ block: 'center' }));
  }

  function options() {
    const playable = !!review.song;
    showActions();
    view.busy(!!pending || saving);
    $('sheetReview').hidden = !playable || !!pending;
    $('scanOptions').hidden = attachOnly || playable || !!pending;
    $('attachOptions').hidden = !attachOnly || playable || !!pending;
    $('scanProgress').hidden = !pending;
    $('pairScore').hidden = !!pending;
    $('rescan').hidden = attachOnly || !playable || !!pending;
    if (attachOnly) $('pairScore').className = playable ? 'textButton' : 'primary';
    // Keep the page choice beside the action it affects.
    if (playable) $('sheetReview').after($('singlePage'));
    else $('scanOptions').before($('singlePage'));
    $('singlePage').hidden = attachOnly || !source || source.pages <= 1 || !!pending;
    $('rotateSheet').disabled = !!pending;
    $('sheetDetails').parentElement.classList.toggle('reviewing', playable && !pending);
    $('reviewPlay').hidden = !playable || !!pending;
    $('reviewPlay').disabled = muted() || saving;
    $('sheetUnmute').hidden = !muted();
    $('sheetUnmute').lastChild.textContent = playable && !pending ? 'Unmute & listen' : 'Unmute piano';
    $('saveSheet').disabled = !!pending || saving;
    $('saveSheet').className = playable ? 'primary' : 'secondary';
    $('saveSheet').textContent = saving ? 'Saving…' : playable ? (muted() ? 'Save & open player' : 'Save & play') : 'Save for reading only';
    const location = library.shared() ? 'Shared across browsers on this computer.' : 'Saved only in this browser.';
    $('sheetPrivacy').textContent = library.synced ? 'Saving copies the original and any attached notes to your private account.'
      : online ? 'Saved pages and notes stay in this browser. Keep your originals.'
      : paired
      ? (playable ? 'Saved pieces and notes stay on your laptop.' : 'Save the pages on your laptop without playback. You can scan later.')
      : macBeta
      ? (playable ? 'The original and notes stay together in the Mac beta library.' : 'You can attach notes later in Pieces.')
      : playable ? location : 'Pages only, without playback. You can scan later.';
    $('reviewTitle').textContent = source?.scanPage ? `Notes from page ${source.scanPage}` : 'Check the notes';
    const help = source?.check ? [] : ['Choose a bar, then select a note to change its pitch.'];
    $('scanWarnings').textContent = [...help, ...(source?.warnings ?? [])].join(' ');
  }

  function read(on) {
    if (on) stop();
    dialog.classList.toggle('readingPage', on);
    view.read(on);
    $('readerMode').setAttribute('aria-pressed', String(on));
    $('readerMode').textContent = on ? 'Show tools' : 'Read full page';
  }

  $('readerMode').onclick = () => read(!dialog.classList.contains('readingPage'));

  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  dialog.addEventListener('click', event => {
    if (saving) { event.preventDefault(); event.stopPropagation(); }
  }, true);

  function stop() {
    listenAfterScan = false;
    review.stop();
  }

  function cancel() {
    pending?.abort();
    pending = null;
    stop();
    options();
  }

  async function draft(attached = null, listen = false) {
    if (!source || pending || saving || (attachOnly && !attached)) return;
    error();
    stop();
    // Unlock audio in the button gesture. Recognition can take several minutes.
    listenAfterScan = listen;
    if (listen) enableSound();
    const controller = pending = new AbortController();
    $('scanState').textContent = attached ? 'Opening notes…' : 'Reading the score…';
    options();
    try {
      const { file: original, type, pages } = source;
      const scanPage = !attached && pages > 1 && $('onlyPage').checked ? view.page : undefined;
      let file = attached;
      let bars;
      if (!file) {
        if (type !== 'application/pdf') $('scanState').textContent = 'Checking lighting and staff lines…';
        const scan = await view.forScan(original, type, Boolean(scanPage), controller.signal);
        controller.signal.throwIfAborted();
        const data = scan.data;
        bars = scan.bars;
        $('scanState').textContent = 'Reading the score…';
        file = await recognize(data, data === original ? type : data.type, controller.signal);
      }
      const { importFile } = await import('../music/import.js');
      const music = await importFile(file);
      if (controller.signal.aborted || !dialog.open) return;
      if (!attached) {
        const result = await view.check(music.song, scanPage, controller.signal, (page, count) => {
          $('scanState').textContent = `Checking notes against page ${page} of ${count}…`;
        }, bars);
        if (controller.signal.aborted || !dialog.open) return;
        music.song = result.song;
        music.check = result.check;
      }
      source.check = music.check;
      source.warnings = music.warnings;
      source.scanPage = scanPage;
      source.replaced = true;
      report.load(source.check);
      view.link([], []);
      review.load(music.song);
      linkMeasures();
      $('sheetReview').parentElement.scrollTop = 0;
      if (listenAfterScan && !document.hidden && !muted()) review.play();
    } catch (e) {
      const unreachable = paired ? laptopScanner : 'Could not reach the local scanner. Check the server and try again.';
      if (!controller.signal.aborted) error(!attached && e instanceof TypeError ? unreachable : e instanceof Error ? e.message : 'The score could not be read.');
    } finally {
      if (pending === controller) { pending = null; options(); }
    }
  }

  if (!attachOnly) {
    if (paired) $('scanProgress').querySelector('p').textContent = 'The scanner runs on your laptop. Longer scores can take a few minutes.';
    $('scanNotes').onclick = () => draft(null, true);
    $('rescan').onclick = () => draft();
  }
  $('stopScan').onclick = cancel;
  $('pairScore').onclick = () => $('scoreFile').click();
  $('scoreFile').onchange = () => {
    const [file] = $('scoreFile').files;
    $('scoreFile').value = '';
    if (file) draft(file);
  };

  $('saveSheet').onclick = () => save();
  $('sheetPractice').onclick = () => save(true);

  async function save(startPractice = false) {
    if (saving || pending || !source) return;
    const title = $('sheetName').value.trim();
    if (!title) { read(false); $('sheetName').focus(); error('Give your piece a title.'); return; }
    saving = true;
    const bar = review.index;
    stop();
    if (review.song) enableSound();
    error();
    options();
    const { file, type, entry, warnings } = source;
    // Trying again after a failed save must not leave two copies.
    const id = entry?.id ?? (source.id ??= library.newId());
    const music = review.song && { song: { ...review.song, title, id }, warnings, check: source.check };
    /** @type {Entry} */
    const item = { id, title, filename: file.name, sheet: type === 'application/pdf' ? 'pdf' : 'image',
      playable: !!music, rotation: view.rotation, scanPage: source.scanPage, composer: music?.song.composer };
    try {
      // Merely practicing a saved piece must never overwrite another window's edits.
      if (!startPractice || needsSave()) await library.store(item, file, music, !!entry);
      const editedBar = entry?.playable ? review.editedBar : undefined;
      dialog.close();
      if (startPractice) await practice(item, music, bar);
      else await saved(item, music, editedBar);
    } catch (e) {
      read(false);
      error(e instanceof Error ? e.message : macBeta ? 'Studio could not save this sheet.' : 'This browser could not save the sheet. Try enabling site storage.');
    } finally {
      saving = false;
      options();
    }
  }

  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    locating?.abort();
    cancel();
    view.clear();
    review.clear();
    report.load();
    source = null;
  });

  /** @param {File} file @param {Entry} [entry] @param {Music} [music] @param {number} [bar] */
  async function open(file, entry, music, bar) {
    const type = await identifySheet(file);
    $('onlyPage').checked = !!entry?.scanPage;
    let pages;
    try { pages = await view.load(file, type, entry?.rotation, entry?.scanPage); }
    catch (e) { view.clear(); throw e; }
    if (!pages || !$('libraryDialog').open) { view.clear(); return; }
    source = { file, type, pages, entry, scanPage: entry?.scanPage, warnings: music?.warnings ?? [], check: music?.check };
    error();
    $('sheetSoundError').hidden = true;
    read(false);
    review.clear();
    report.load(source.check);
    if (music) review.load(music.song, bar);
    $('sheetName').value = entry?.title ?? (file.name.replace(/\.[^.]+$/, '').trim() || 'Untitled').slice(0, 120);
    $('sheetHeading').textContent = entry?.title || 'Add sheet music';
    const format = type === 'application/pdf' ? 'PDF' : type === 'image/png' ? 'PNG' : 'JPG';
    $('scanOptions').querySelector('p').textContent = paired
      ? 'Send this ' + (format === 'PDF' ? 'PDF' : 'photo') + ' to your laptop to read the notes and check each measure before playback.'
      : format === 'PDF'
      ? 'Scan on this computer, then automatically check each bar against the PDF before playback.'
      : 'Use an upright photo. We’ll straighten the scan and check both hands against the photo before playback.';
    $('sheetInfo').textContent = `${format} · ${pages} ${pages === 1 ? 'page' : 'pages'} · ${file.name}`;
    options();
    dialog.showModal();
    if (music) linkMeasures();
    $('sheetDetails').parentElement.scrollTop = 0;
  }

  return { open, stop, blocked };
}
