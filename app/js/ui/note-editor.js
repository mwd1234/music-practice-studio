import { html } from './dom.js';
import { addNote, removeNote } from '../music/edit.js';
import { TPQ } from '../music/song.js';
import { midiOf, parsePitch, pitchLabel } from '../music/pitch.js';

/** @typedef {import('../music/song.js').Score} Score */

/**
 * The review owns the draft and playback. Each edit returns a fresh score.
 * @param {{container: HTMLElement, change: (score: Score, selectId?: number) => void}} options
 */
export function createNoteEditor({ container, change }) {
  /** @type {Score} */
  let score;
  /** @type {import('../music/song.js').ScoreNote} */
  let selected;
  let measure = 0;

  const button = (id, label, className = 'textButton') => html('button', { id, type: 'button', className }, label);
  const row = (...children) => html('div', { className: 'noteActions' }, ...children);
  const add = button('addNote', 'Add note', 'secondary');
  const remove = button('removeNote', 'Remove note');
  const actions = row(add, remove);
  const hand = html('select', { id: 'newHand' },
    html('option', { value: 'right', ariaLabel: 'R · Right hand' }, 'R'),
    html('option', { value: 'left', ariaLabel: 'L · Left hand' }, 'L'));
  const pitch = html('input', { id: 'newPitch', placeholder: 'C5', required: true, spellcheck: false,
    autocomplete: 'off', autocapitalize: 'off', maxLength: 8 });
  const beats = id => html('input', { id, type: 'number', step: 'any', inputMode: 'decimal', required: true });
  const beat = beats('newBeat'), length = beats('newLength');
  const heading = html('strong');
  const cancelAdd = button('cancelAddNote', 'Cancel');
  const form = html('form', { hidden: true }, heading,
    html('div', { className: 'noteFields' },
      html('label', {}, 'Hand', hand), html('label', {}, 'Pitch', pitch),
      html('label', {}, 'Beat', beat), html('label', {}, 'Length', length)),
    html('small', {}, 'Try C5, F#4 or Bb3. Length is in beats, including fractions like 0.5 or 1.5.'),
    row(cancelAdd, html('button', { id: 'addNoteSubmit', type: 'submit', className: 'primary' }, 'Add & hear')));

  const question = html('strong', { id: 'removeNoteQuestion' });
  const cancelRemove = button('cancelRemoveNote', 'Cancel');
  const confirm = button('removeNoteConfirm', 'Remove', 'secondary');
  const confirmation = html('div', { hidden: true, role: 'group' }, question, row(cancelRemove, confirm));
  confirmation.setAttribute('aria-labelledby', question.id);
  const error = html('p', { id: 'noteEditorError', className: 'error', role: 'alert', hidden: true });
  container.replaceChildren(actions, form, confirmation, error);

  function close() {
    form.hidden = confirmation.hidden = error.hidden = true;
    actions.hidden = false;
  }
  function cancel() {
    const trigger = form.hidden ? remove : add;
    close();
    trigger.focus();
  }
  cancelAdd.onclick = cancelRemove.onclick = cancel;
  container.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !actions.hidden || event.isComposing) return;
    event.preventDefault();
    cancel();
  });

  add.onclick = () => {
    const bar = score.measures[measure];
    const unit = TPQ * 4 / bar.time[1];
    // Start at the selected note so adding a missing chord tone keeps its rhythm.
    const start = Math.max(bar.tick, selected?.tick ?? bar.tick);
    const end = Math.min(bar.tick + bar.ticks, selected?.endTick ?? start + unit);
    heading.textContent = `Add to bar ${bar.number}`;
    hand.value = selected?.hand ?? 'right';
    pitch.value = '';
    beat.value = String(Number((1 + (start - bar.tick) / unit).toFixed(5)));
    length.value = String(Number(((end - start) / unit).toFixed(5)));
    actions.hidden = true;
    form.hidden = false;
    pitch.focus();
    container.scrollIntoView({ block: 'nearest' });
  };
  remove.onclick = () => {
    const side = selected.hand === 'left' ? 'L' : 'R';
    const tied = score.measures[measure].events.some(event => event.heads.some(head =>
      head.noteId === selected.id && (head.tiedOn || head.continued)));
    question.textContent = `Remove ${side} · ${pitchLabel(selected.pitch)}${tied ? ' and its tied notes' : ''}?`;
    actions.hidden = true;
    confirmation.hidden = false;
    cancelRemove.focus();
    container.scrollIntoView({ block: 'nearest' });
  };

  function report(err) {
    error.textContent = err instanceof Error ? err.message : 'Could not edit this note.';
    error.hidden = false;
    container.scrollIntoView({ block: 'nearest' });
  }
  form.oninput = () => { error.hidden = true; };
  form.onsubmit = event => {
    event.preventDefault();
    const name = pitch.value.trim().toLowerCase().replace(/^[a-g]/, letter => letter.toUpperCase())
      .replaceAll('♭', 'b').replaceAll('♯', '#');
    const side = hand.value;
    if (side !== 'left' && side !== 'right') return report(new Error('Choose a hand.'));
    /** @type {Parameters<typeof addNote>[1]} */
    const options = { measure, hand: side, pitch: name, beat: beat.valueAsNumber, duration: length.valueAsNumber };
    let next;
    try { next = addNote(score.song, options); }
    catch (err) { report(err); return; }
    // Compilation can renumber every subsequent note. Match by sound and position.
    const bar = next.measures[measure];
    const tick = bar.tick + Math.round((options.beat - 1) * 4 * TPQ / bar.time[1]);
    const midi = midiOf(parsePitch(name));
    const added = next.notes.find(n => n.tick === tick && n.hand === options.hand && n.midi === midi);
    close();
    change(next, added?.id);
    add.focus();
  };
  confirm.onclick = () => {
    let next;
    try { next = removeNote(score.song, selected.id); }
    catch (err) { report(err); return; }
    close();
    change(next);
    (remove.disabled ? add : remove).focus();
  };

  return {
    /** @param {Score} draft @param {number} index @param {number} [selectedId] */
    update(draft, index, selectedId) {
      close();
      score = draft;
      measure = index;
      selected = score.notes.find(n => n.id === selectedId);
      remove.disabled = !selected;
      container.hidden = false;
    },
    clear() {
      close();
      container.hidden = true;
      score = selected = null;
    },
  };
}
