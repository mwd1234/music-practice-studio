// Keep the comparison made at import time available while a player edits.
import { macBeta } from '../studio-mode.js';
import { $, html } from './dom.js';

/** @typedef {import('../music/check-print.js').PrintCheck} PrintCheck */

/** @param {{jump: (bar: number) => void, revert: (bar: number) => void}} controls */
export function createScanReport({ jump, revert }) {
  const panel = $('scanReport'), details = $('scanDetails'), messages = $('scanMessages');
  const restore = $('restoreScanBar'), picker = $('reviewJump');
  /** @type {PrintCheck['bars']} */
  let bars = [];
  /** @type {number[]} */
  const flagged = [], fixed = [];
  let index = 0, firstOption;
  let photo = false;

  function link(button, targets, label) {
    button.hidden = !targets.length;
    if (!targets.length) return;
    const next = targets.find(i => i > index) ?? targets[0];
    const count = `${targets.length} ${targets.length === 1 ? 'bar' : 'bars'} ${label}`;
    button.querySelector('span').textContent = count;
    const destination = picker.options[next]?.text ?? `bar ${next + 1}`;
    button.title = `Go to ${destination}`;
    button.setAttribute('aria-label', `${count}, go to ${destination}`);
    button.onclick = () => {
      jump(next);
      // Keep the correction above the sticky playback buttons on small screens.
      panel.scrollIntoView({ block: 'start' });
    };
  }

  /** @param {PrintCheck} [check] */
  function load(check) {
    bars = check?.bars ?? [];
    photo = check?.rotation != null;
    flagged.length = fixed.length = 0;
    firstOption = null;
    index = 0;
    panel.hidden = !bars.length;
    details.hidden = true;
    messages.replaceChildren();
    $('scanSummary').replaceChildren();
    if (!bars.length) return;
    let symbols = 0, images = 0;
    bars.forEach((bar, i) => {
      if (bar.method === 'symbols') symbols++;
      if (bar.method === 'image') images++;
      if (bar.method === 'none' || bar.flags.length) flagged.push(i);
      if (bar.fixes.length) fixed.push(i);
    });
    const heading = photo ? 'Photo check' : 'PDF check';
    panel.setAttribute('aria-label', heading);
    const unit = bars.length === 1 ? 'bar' : 'bars';
    $('scanSummary').append(html('strong', {}, heading), ` · ${symbols + images} of ${bars.length} ${unit} checked`);
    if (images) $('scanSummary').append(html('div', {}, 'Checked note positions. Compare accidentals and rhythm with the page.'));
    show(0);
  }

  /** @param {number} bar @param {import('../music/song.js').SongMeasure} [measure] */
  function show(bar, measure) {
    index = bar;
    const result = bars[index];
    if (!result) { details.hidden = true; return; }
    link($('scanFlagged'), flagged, 'to review');
    link($('scanFixed'), fixed, 'fixed');
    // The review rebuilds the menu when a new score opens.
    if (picker.options[0] && firstOption !== picker.options[0]) {
      firstOption = picker.options[0];
      for (const option of picker.options) {
        const item = bars[Number(option.value)];
        if (!item) continue;
        const review = item.flags.length || item.method === 'none';
        option.label = option.text + (review ? ' · Review' : '') + (item.fixes.length ? ' · Fixed' : '');
      }
    }

    const { page, flags, fixes, method, original } = result;
    messages.setAttribute('aria-live', $('reviewPlay').getAttribute('aria-pressed') === 'true' ? 'off' : 'polite');
    messages.replaceChildren();
    details.hidden = !flags.length && !fixes.length && method !== 'none';
    if (details.hidden) return;
    const restored = original && measure && JSON.stringify(measure) === JSON.stringify(original);
    messages.append(html('strong', {}, `Bar ${measure?.number ?? index + 1}` + (page && !photo ? ` · Page ${page}` : '')));
    const add = (label, text, className) => messages.append(
      html('div', { className }, html('b', {}, label), ' · ', text));
    if (!flags.length && method === 'none') add('Review', 'Could not match this bar to the original.', 'scanFlag');
    for (const text of flags) add('Review', text, 'scanFlag');
    if (restored) add('Restored', macBeta ? 'Using the original notes.' : 'Using the original scan.', 'scanFix');
    else for (const text of fixes) add('Fixed', text, 'scanFix');
    restore.hidden = !original || !fixes.length || restored;
  }

  restore.onclick = () => {
    revert(index);
    if (restore.hidden && !$('undoNote').disabled) $('undoNote').focus();
  };
  return { load, show };
}
