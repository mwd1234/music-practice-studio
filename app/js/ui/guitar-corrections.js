import { getGuitar, setGuitar } from '../guitar-store.js';
import { $, html } from './dom.js';
import { correctionFor, maxCorrections, readCorrections, recognize } from '../input/guitar-feedback.js';

const key = 'corrections';
const option = (value, name) => html('option', { value }, name);
const describe = (chord, stroke) => [chord || 'Unknown', stroke || 'unclear direction'].join(' · ');

function load() {
  try { return readCorrections(getGuitar(key)); }
  catch { return []; }
}

export function correctionEditor({ shapes, stop, display, getProfile }) {
  let corrections = load(), selected, storageWarning = '';
  const edit = html('button', { id: 'correctStrum', ariaHasPopup: 'dialog' });
  const reset = html('button', { id: 'resetFeedback', ariaHasPopup: 'dialog' }, 'Reset feedback');
  const status = html('span', { role: 'status' });
  const panel = html('div', { className: 'freeFeedback', hidden: true }, edit, status, reset);
  $('freeCompare').after(panel);
  const dialog = html('dialog', { id: 'correction' });
  dialog.setAttribute('aria-labelledby', 'correctTitle');
  $('freePlay').append(dialog);

  const reading = item => recognize(item, getProfile(), corrections);

  function show(item) {
    selected = item;
    const count = corrections.length;
    panel.hidden = !item && !count && !storageWarning;
    edit.hidden = !item?.tones;
    edit.textContent = 'Correct strum ' + (item?.number || '');
    reset.hidden = !count;
    status.textContent = storageWarning ||
      (item && !item.tones ? 'Play several strings together to teach a correction.'
        : !count ? 'Wrong chord or direction?'
        : count + (count === 1 ? ' correction' : ' corrections') + ' in use');
  }

  function update(next) {
    corrections = next.slice(-maxCorrections);
    storageWarning = '';
    try {
      setGuitar(key, corrections);
    } catch {
      storageWarning = 'Storage blocked. Changes apply only until you reload.';
    }
    dialog.close();
    display();
    if (panel.hidden) $('freeMic').focus({ preventScroll: true });
  }

  const title = text => html('h2', { id: 'correctTitle' }, text);
  const cancel = () => html('button', { onclick: () => dialog.close() }, 'Cancel');

  edit.onclick = () => {
    // Stop before editing so incoming audio can't move the selection.
    stop();
    const item = selected;
    const previous = corrections.includes(item.label) ? item.label : null;
    const remaining = corrections.filter(c => c !== previous);
    const { chord, stroke } = reading(item);
    const shape = html('select', { id: 'actualChord' }, option('', 'No change'),
      ...Array.from(shapes, ([symbol, lesson]) => option(symbol, lesson.title)));
    const motion = html('select', { id: 'actualStroke', disabled: !item.evidence },
      option('', item.evidence ? 'No change' : 'Unavailable'), option('down', '↓ Down'), option('up', '↑ Up'));
    shape.value = previous?.chord || '';
    motion.value = previous?.stroke || '';
    const save = html('button', { className: 'primary', id: 'saveCorrection' }, 'Save correction');
    const remove = html('button', { id: 'removeCorrection', hidden: !previous }, 'Undo this correction');
    const sample = () => correctionFor(item, shape.value || null, motion.value || null);
    const validate = () => { save.disabled = !sample(); };
    shape.oninput = motion.oninput = validate;
    validate();
    save.onclick = () => {
      const label = sample();
      if (!label) return;
      item.label = label;
      update([...remaining, label]);
    };
    remove.onclick = () => update(remaining);
    dialog.replaceChildren(
      html('small', {}, 'Strum ' + item.number + ' · Mic off'),
      title('What did you play?'),
      html('p', {}, 'We heard ' + describe(chord, stroke) + '. ' +
        (!item.evidence ? 'Too little of the attack was heard to teach direction.'
          : !item.chord ? 'Choose a chord first.' : 'Change just the part we missed.')),
      html('div', { className: 'correctFields' },
        html('div', {}, html('label', { htmlFor: shape.id }, 'Chord'), shape),
        html('div', {}, html('label', { htmlFor: motion.id }, 'Direction'), motion)),
      html('p', {}, 'Free play and Strum Run will use this for similar sounds. Only the last ' + maxCorrections +
        ' labels and measurements stay on this computer. No recordings.'),
      html('div', { className: 'correctActions' }, save, remove, cancel()));
    dialog.showModal();
  };

  reset.onclick = () => {
    stop();
    dialog.replaceChildren(
      title('Reset feedback?'),
      html('p', {}, 'Forget all chord and direction corrections on this computer. Your calibration and scores will stay.'),
      html('button', { className: 'primary', id: 'forgetCorrections', onclick: () => update([]) }, 'Forget all corrections'),
      cancel());
    dialog.showModal();
  };

  return { reading, show };
}
