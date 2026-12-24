// The original stays in the browser. Draw one page at a time without running
// document scripts, following links, or embedding the browser's PDF plug-in.
import { $, html, clamp } from './dom.js';

const vendor = new URL('../../vendor/pdfjs/', import.meta.url);

/** @param {File} file */
export async function identifySheet(file) {
  if (!file.size || file.size > 20 * 1024 * 1024) throw new Error('Choose a nonempty PDF or image up to 20 MB.');
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const starts = (...bytes) => bytes.every((value, i) => head[i] === value);
  if (starts(37, 80, 68, 70, 45)) return 'application/pdf';
  if (starts(137, 80, 78, 71, 13, 10, 26, 10)) return 'image/png';
  if (starts(255, 216, 255)) return 'image/jpeg';
  throw new Error('Choose a PDF, JPG or PNG of your sheet music.');
}

/** @typedef {import('../music/printed-bars.js').Box} Box
 * @typedef {{page?: number, box?: Box}} PrintedLocation */
/** @param {(message:string)=>void} report @param {(bar:number)=>void} select */
export function createSheetView(report, select) {
  const pane = $('sheetWindow');
  let zoom = 1, page = 1, count = 1;
  let task, pdf, ops, rendering, url, turning = false;
  let version = 0;
  let photo, rotation = 0, checkedRotation = 0;
  const overlay = html('div', { className: 'measureMap' });
  /** @type {PrintedLocation[]} */
  let locations = [];
  /** @type {string[]} */
  let numbers = [];
  let index = 0, reading = false, picked = false;

  // Each bar is a real button. Keep the whole page to one tab stop and let
  // the arrow keys move the selection without stepping through every bar.
  function showMap() {
    overlay.replaceChildren();
    locations.forEach(({ box, page: printedPage }, i) => {
      if (!box || page !== printedPage) return;
      for (let n = 0; photo && n < (rotation - checkedRotation + 4) % 4; n++) {
        box = { left: 1 - box.bottom, top: box.left, right: 1 - box.top, bottom: box.right };
      }
      const button = html('button', { className: 'printedMeasure', type: 'button', tabIndex: -1 });
      button.dataset.bar = String(i);
      button.setAttribute('aria-label', 'Select measure ' + numbers[i]);
      button.setAttribute('aria-controls', 'sheetBarTools reviewStaff');
      Object.assign(button.style, { left: box.left * 100 + '%', top: box.top * 100 + '%',
        width: (box.right - box.left) * 100 + '%', height: (box.bottom - box.top) * 100 + '%' });
      button.onclick = () => { picked = true; select(i); };
      button.onkeydown = e => {
        const next = e.key === 'ArrowLeft' ? button.previousElementSibling :
          e.key === 'ArrowRight' ? button.nextElementSibling : null;
        if (next instanceof HTMLButtonElement) {
          e.preventDefault();
          next.click();
          next.focus({ preventScroll: true });
        }
      };
      overlay.append(button);
    });
    position();
  }

  // The overlay is a sibling of the canvas, so it never becomes part of a
  // single-page scan. Keep it aligned when the dialog opens or changes size.
  function position() {
    const canvas = pane.querySelector('canvas,img');
    if (!canvas || turning) return;
    const buttons = [...overlay.querySelectorAll('button')];
    const mapped = buttons.length > 0;
    $('sheetBarHint').textContent = mapped ? 'Tap a measure' : reading ? 'Show tools to select a bar' : 'Use the bar menu';
    $('sheetBarTools').classList.toggle('readingHint', reading && !picked);
    const current = !reading || picked ? buttons.find(b => Number(b.dataset.bar) === index) : null;
    for (const button of buttons) {
      button.classList.toggle('printHighlight', button === current);
      button.setAttribute('aria-pressed', String(button === current));
      button.tabIndex = button === (current ?? overlay.firstElementChild) ? 0 : -1;
    }
    if (!mapped || !canvas.offsetWidth) return;
    Object.assign(overlay.style, { left: canvas.offsetLeft + 'px', top: canvas.offsetTop + 'px',
      width: canvas.offsetWidth + 'px', height: canvas.offsetHeight + 'px' });
    if (!current) return;
    const x = canvas.offsetLeft + current.offsetLeft, y = canvas.offsetTop + current.offsetTop;
    const w = current.offsetWidth, h = current.offsetHeight;
    if (x < pane.scrollLeft || x + w > pane.scrollLeft + pane.clientWidth)
      pane.scrollLeft = x + (w - pane.clientWidth) / 2;
    if (y < pane.scrollTop || y + h > pane.scrollTop + pane.clientHeight)
      pane.scrollTop = y + (h - pane.clientHeight) / 2;
  }
  new ResizeObserver(position).observe(pane);

  function highlight(bar) {
    index = bar;
    position();
    const target = locations[index];
    if (target?.box && target.page !== page) turn(target.page - page, true);
  }

  /** @param {PrintedLocation[]} bars @param {string[]} labels */
  function link(bars, labels, turns = 0) {
    locations = bars.length === labels.length ? bars : [];
    numbers = labels;
    checkedRotation = turns;
    showMap();
    highlight(index);
  }

  function read(on) {
    const align = reading && !on && page !== locations[index]?.page;
    reading = on;
    picked = false;
    if (align && !turning && overlay.childElementCount) select(Number(overlay.querySelector('button').dataset.bar));
    position();
  }

  function busy(on) {
    if (overlay.hidden === on) return;
    overlay.hidden = on;
    if (!on) position();
  }
  /** Render an upright copy for recognition, including the phone's EXIF
   * orientation. Only the original bytes and rotation are kept in the library. */
  function upright(edge = 0) {
    const width = photo.naturalWidth, height = photo.naturalHeight;
    const ratio = edge ? edge / Math.max(width, height) : Math.min(1, 4200 / Math.max(width, height));
    const canvas = html('canvas', {
      width: Math.round((rotation % 2 ? height : width) * ratio),
      height: Math.round((rotation % 2 ? width : height) * ratio),
    });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(rotation * Math.PI / 2);
    // Align both edges with the pixel grid even when scaling rounds one
    // dimension. Half a pixel of blur can erase a narrow stem.
    const w = rotation % 2 ? canvas.height : canvas.width;
    const h = rotation % 2 ? canvas.width : canvas.height;
    ctx.drawImage(photo, -w / 2, -h / 2, w, h);
    return canvas;
  }
  function showPhoto() {
    const picture = rotation ? upright() : photo;
    picture.setAttribute('aria-label', 'Original sheet music');
    pane.replaceChildren(picture, overlay);
    pane.scrollTo(0, 0);
    showMap();
  }
  $('rotateSheet').onclick = () => {
    rotation = (rotation + 1) % 4;
    showPhoto();
  };

  async function forScan(file, type, onlyPage, signal) {
    if (type === 'application/pdf' && !onlyPage) return { data: file };
    let bars;
    if (photo) {
      const { readPhoto } = await import('./check-image.js');
      try {
        signal.throwIfAborted();
        const { naturalWidth: w, naturalHeight: h } = photo;
        const size = Math.min(3200, Math.floor(Math.max(w, h) * Math.sqrt(7_900_000 / (w * h))));
        const result = await readPhoto(upright, Math.min(size, Math.max(w, h, 2448)), signal);
        bars = result.bars;
        if (result.cleaned) return { data: result.cleaned, bars };
      } catch {
        signal.throwIfAborted();
        // A failed visual check should not block ordinary recognition.
        bars = [];
      }
      if (type === 'image/png' && !rotation) return { data: file, bars };
    }
    const canvas = photo ? upright() : pane.querySelector('canvas');
    if (!canvas || turning || rendering) throw new Error('Wait for the page to finish loading.');
    const format = type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    const blob = await new Promise(resolve => canvas.toBlob(resolve, format, 0.97));
    if (!blob) throw new Error('Could not prepare this page. Try a smaller image.');
    return { data: blob, bars };
  }

  function scale(factor) {
    zoom = clamp(factor, 0.5, 4);
    pane.style.setProperty('--magnify', `${zoom * 100}%`);
    $('zoomIn').disabled = zoom >= 4;
    $('zoomOut').disabled = zoom <= 0.5;
    $('sheetFit').textContent = zoom === 1 ? 'Fit' : Math.round(zoom * 100) + '%';
    position();
  }
  $('zoomIn').onclick = () => scale(zoom * 1.3);
  $('zoomOut').onclick = () => scale(zoom / 1.3);
  $('sheetFit').onclick = () => scale(1);
  $('pageBack').onclick = () => turn(-1);
  $('pageNext').onclick = () => turn(1);

  function controls() {
    $('sheetPage').textContent = `Page ${page} of ${count}`;
    $('pageBack').disabled = page <= 1;
    $('pageNext').disabled = page >= count;
    $('pageBack').hidden = $('pageNext').hidden = count <= 1;
  }

  async function drawPage() {
    const token = version;
    const source = await pdf.getPage(page);
    if (token !== version) return;
    const size = source.getViewport({ scale: 1 });
    const scale = Math.min(3, 2800 / Math.max(size.width, size.height));
    const viewport = source.getViewport({ scale });
    const canvas = html('canvas', { width: Math.ceil(viewport.width), height: Math.ceil(viewport.height) });
    canvas.setAttribute('aria-label', `Original score, page ${page}`);
    rendering = source.render({ canvas, viewport });
    try {
      await rendering.promise;
      if (token !== version) return;
      pane.replaceChildren(canvas, overlay);
      pane.scrollTo(0, 0);
      controls();
    } finally {
      if (token === version) rendering = null;
      source.cleanup();
    }
  }

  async function turn(direction, follow = false) {
    if (turning || rendering || !pdf) return;
    const previous = page;
    page = clamp(page + direction, 1, count);
    if (page === previous) return;
    const token = version;
    const initial = index;
    turning = true;
    overlay.replaceChildren();
    $('pageBack').disabled = $('pageNext').disabled = true;
    try { await drawPage(); }
    catch {
      if (token !== version) return;
      page = previous;
      controls();
      report('That page could not be displayed. Try another copy of the PDF.');
    } finally {
      if (token === version) {
        turning = false;
        if (!follow) picked = false;
        showMap();
        if (index !== initial) highlight(index);
        else if (!follow && page !== previous && !reading && overlay.childElementCount) {
          select(Number(overlay.querySelector('button').dataset.bar));
        }
      }
    }
  }

  function clear() {
    version++;
    turning = false;
    locations = [];
    numbers = [];
    index = 0;
    overlay.replaceChildren();
    rendering?.cancel();
    rendering = null;
    if (task) task.destroy().catch(() => {});
    pdf = task = photo = null;
    if (url) URL.revokeObjectURL(url);
    url = null;
    pane.replaceChildren();
  }

  /** @param {File} file @param {string} type */
  async function load(file, type, turns = 0, first = 1) {
    clear();
    const token = version;
    rotation = turns;
    $('rotateSheet').hidden = type === 'application/pdf';
    page = count = 1;
    controls();
    scale(1);
    if (type === 'application/pdf') {
      const lib = await import(new URL('pdf.min.js', vendor).href);
      lib.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.js', vendor).href;
      const data = await file.arrayBuffer();
      if (token !== version) return;
      task = lib.getDocument({
        data, wasmUrl: new URL('wasm/', vendor).href, isEvalSupported: false,
        enableXfa: false, maxImageSize: 32_000_000, stopAtErrors: true,
      });
      try {
        const document = await task.promise;
        if (token !== version) return;
        pdf = document;
        ops = lib.OPS;
        count = pdf.numPages;
        page = clamp(first, 1, count);
        await drawPage();
      } catch (error) {
        if (error instanceof Error && error.name === 'PasswordException') {
          throw new Error('This PDF needs a password. Open an unlocked copy to add it.');
        }
        throw new Error('This PDF could not be displayed. Try another copy or a clear photo of the page.');
      }
    } else {
      url = URL.createObjectURL(file.slice(0, file.size, type));
      const img = html('img', { src: url, alt: 'Original sheet music' });
      try { await img.decode(); }
      catch { throw new Error('That image could not be displayed. Try a new JPG or PNG.'); }
      if (token !== version) return;
      if (img.naturalWidth * img.naturalHeight > 32_000_000) throw new Error('Reduce the photo to 32 megapixels or less.');
      photo = img;
      showPhoto();
    }
    return count;
  }
  async function check(song, scanPage, signal, progress, bars) {
    if (photo) {
      const { checkPrint, unchecked } = await import('../music/check-print.js');
      signal.throwIfAborted();
      const result = bars?.length ? checkPrint(song, bars) :
        unchecked(song, 'Could not locate the bars. Try a brighter photo taken directly above the page.');
      result.check.rotation = rotation;
      return result;
    }
    const { checkPdf } = await import('./check-pdf.js');
    signal.throwIfAborted();
    return checkPdf(song, pdf, ops, scanPage, signal, progress);
  }
  // Older library sheets and attached MusicXML can lack a scan report. Read
  // only their geometry, and never replace approved notes with a new draft.
  /** @param {number} length @param {number|undefined} scanPage @param {AbortSignal} signal */
  async function locate(length, scanPage, signal) {
    if (photo) {
      const { readImage, SIZES } = await import('./check-image.js');
      signal.throwIfAborted();
      const canvas = upright(SIZES.at(-1));
      try {
        const bars = readImage(canvas, 1).bars;
        return { bars: bars.map(({ left, top, right, bottom }) => ({ page: 1, box: { left, top, right, bottom } })), rotation };
      } finally { canvas.width = canvas.height = 0; }
    }
    const { readPdfBars } = await import('./check-pdf.js');
    signal.throwIfAborted();
    const { printed } = await readPdfBars(length, pdf, ops, scanPage, signal);
    const bars = printed?.map(bar => {
      const { left, top, right, bottom } = 'box' in bar ? bar.box : bar;
      return { page: bar.page, box: { left, top, right, bottom } };
    });
    return { bars: bars ?? [], rotation: 0 };
  }
  return { load, clear, forScan, check, locate, link, read, busy, highlight, get page() { return page; }, get rotation() { return rotation; } };
}
