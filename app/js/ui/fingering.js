import { $, html } from './dom.js';
import { changeFinger, fingerKey, planFingers } from '../engine/fingering.js';
import { fingering, shared, synced } from '../library.js';
import { pitchLabel, pitchWords } from '../music/pitch.js';
import { TPQ } from '../music/song.js';

/** @typedef {import('../music/song.js').Score} Score
 * @typedef {import('../music/song.js').ScoreNote} Note
 * @typedef {import('../engine/fingering.js').Choices} Choices
 */

const names = ['', 'Thumb', 'Index', 'Middle', 'Ring', 'Little'];
const hands = { left: 'Left', right: 'Right' };

// Offer a movement cue only when the preceding attack is unambiguous.
function movementTip(note, finger, previous, map) {
  if (!finger || previous?.length !== 1 || note.tick - previous[0].endTick >= TPQ) return '';
  const before = previous[0], last = map.get(before.id);
  if (!last || before.endTick > note.tick) return '';
  if (before.midi === note.midi && last === finger) return 'Use the same finger again. Let the key rise before you press it.';
  const interval = note.midi - before.midi;
  if (Math.abs(interval) > 7) return 'Release the previous key and move your whole hand. Keep the reach comfortable.';
  const direction = interval * (note.hand === 'right' ? 1 : -1);
  if (Math.abs(interval) <= 2 && direction > 0 && last > 1 && finger === 1) {
    return 'Pass your thumb under finger ' + last + ' and let your hand follow.';
  }
  if (Math.abs(interval) <= 2 && direction < 0 && last === 1 && finger > 1) {
    return 'Bring finger ' + finger + ' over your thumb and let your hand follow.';
  }
  return '';
}

/** @param {object} controls
 * @param {()=>{score:Score}} controls.player
 * @param {(map:Map<number,number>|null)=>void} controls.change
 * @param {ReturnType<typeof import('../prefs.js').createPrefs>} controls.prefs
 */
export function createFingering({ player, change, prefs }) {
  const dialog = $('fingerDialog'), selector = $('fingerMeasure');
  let active = false, hints = true, step = 0, selected = 0;
  /** @type {{tick:number, measure:number, beat:number, notes:Note[]}[]} */
  let steps = [];
  /** @type {Score} */
  let score;
  /** @type {Choices} */
  let choices = {};
  /** @type {Map<string, Choices>} */
  const unsaved = new Map();
  let all = new Map(), pinned = new Map();
  /** @type {Map<number, number>|null} */
  let applied = null;
  let busy = false, error = '';
  const temporary = () => score.song.id.startsWith('session:');

  function apply() {
    const next = !active ? null : hints && prefs.get().fingering ? all : pinned;
    if (next === applied) return;
    applied = next;
    change(applied);
  }

  function calculate() {
    all = planFingers(score, choices);
    pinned = planFingers(score, choices, false);
    apply();
  }

  // Request fresh choices when opening the editor or starting a round. Don't
  // redraw the staff (or interrupt a correction cue) when nothing changed.
  /** @param {import('../engine/fingering.js').Edit} [edit] */
  async function sync(edit) {
    if (busy || (temporary() && !edit)) return;
    const current = score;
    busy = true;
    error = '';
    if (dialog.open) render();
    try {
      const saved = temporary() ? changeFinger(choices, edit) : await fingering(score.song.id, edit);
      if (current !== score) return;
      if (JSON.stringify(choices) !== JSON.stringify(saved)) {
        choices = saved;
        if (temporary()) unsaved.set(score.song.id, saved);
        calculate();
      }
    } catch {
      if (current === score) error = edit ? 'Couldn’t save this choice. Try again.' : 'Couldn’t load saved choices. Reopen Fingering to retry.';
    } finally {
      if (current === score) {
        busy = false;
        if (dialog.open) render();
      }
    }
  }

  function load(next) {
    if (score !== next) {
      score = next;
      choices = unsaved.get(score.song.id) ?? {};
      error = '';
      busy = false;
      calculate();
    }
    sync();
  }

  const buttons = names.slice(1).map((name, i) => {
    const finger = i + 1;
    const button = html('button', { type: 'button' }, html('b', {}, String(finger)), name);
    button.dataset.finger = String(finger);
    button.setAttribute('aria-label', finger + ' · ' + name);
    button.onclick = () => save(finger);
    return button;
  });
  $('fingerHand').append(...buttons);

  function save(finger) {
    const note = steps[step].notes[selected];
    sync({ key: fingerKey(score, note), finger });
  }
  $('resetFinger').onclick = () => save(null);
  $('fingerSuggestions').onchange = () => {
    prefs.set({ fingering: $('fingerSuggestions').checked });
    apply();
  };
  $('prevFinger').onclick = () => seek(step - 1);
  $('nextFinger').onclick = () => seek(step + 1);
  selector.onchange = () => seek(Number(selector.value));

  function seek(index) {
    if (!steps[index]) return;
    step = index;
    selected = 0;
    const current = steps[index];
    selector.value = String(steps.findIndex(s => s.measure === current.measure));
    $('prevFinger').disabled = index === 0;
    $('nextFinger').disabled = index === steps.length - 1;
    const beat = Number(current.beat.toFixed(2));
    $('fingerStep').textContent = 'Beat ' + beat + ' · Step ' + (step + 1) + ' of ' + steps.length;
    const chips = current.notes.map((note, i) => {
      const label = (note.hand === 'left' ? 'L' : 'R') + ' ' + pitchLabel(note.pitch);
      const chip = html('button', { className: note.hand }, label, html('b'));
      chip.onclick = () => { selected = i; render(); };
      return chip;
    });
    $('fingerNotes').replaceChildren(...chips);
    render();
  }

  function render() {
    const notes = steps[step].notes;
    notes.forEach((note, i) => {
      const chip = $('fingerNotes').children[i];
      const finger = all.get(note.id);
      chip.setAttribute('aria-pressed', String(i === selected));
      chip.setAttribute('aria-label', hands[note.hand] + ' ' + pitchWords(note.pitch) + (finger ? ', finger ' + finger : ''));
      chip.querySelector('b').textContent = finger ?? '–';
    });
    const note = notes[selected];
    const manual = choices[fingerKey(score, note)];
    const finger = all.get(note.id);
    $('fingerCue').textContent = hands[note.hand] + ' hand · ' + (finger ? names[finger] + ' (' + finger + ')' : pitchLabel(note.pitch));
    $('fingerSource').textContent = !finger ? 'No comfortable shape found. Try splitting the chord.'
      : (manual ? 'Your choice' : note.finger ? 'Written in the score' : 'Suggested') + ' for ' + pitchLabel(note.pitch);

    // The left thumb sits at the right edge when you look down at the keys.
    const hand = $('fingerHand');
    if (hand.className !== note.hand) {
      hand.className = note.hand;
      hand.replaceChildren(...(note.hand === 'left' ? [...buttons].reverse() : buttons));
    }
    const chord = notes.filter(n => n.hand === note.hand && n.midi !== note.midi);
    let restricted = false;
    buttons.forEach((button, i) => {
      const value = i + 1;
      const conflict = chord.some(n => {
        const other = pinned.get(n.id);
        return other && (other - value) * (n.midi - note.midi) * (note.hand === 'left' ? -1 : 1) <= 0;
      });
      restricted ||= conflict;
      button.setAttribute('aria-pressed', String(value === finger));
      button.disabled = busy || (conflict && value !== finger);
    });
    const previous = steps[step - 1]?.notes.filter(n => n.hand === note.hand);
    const tip = chord.length ? '' : movementTip(note, finger, previous, all);
    $('fingerTip').textContent = restricted ? 'Some fingers would cross another marked note. Select that note to change it first.'
      : tip || 'Both thumbs are 1. Choose the finger that feels comfortable, without stretching.';
    $('resetFinger').hidden = !manual;
    $('resetFinger').disabled = busy;
    $('resetFinger').textContent = note.finger ? 'Restore written ' + note.finger : 'Use the suggestion';
    $('fingerStatus').classList.toggle('error', !!error);
    $('fingerStatus').textContent = error || (busy ? 'Updating…' : temporary() ? 'Choices stay in this tab for this unsaved piece.'
      : synced ? 'Choices save to your account.' : shared() ? 'Choices save to your local library.' : 'Choices save in this browser.');
  }

  return {
    get map() { return applied; },
    /** @param {Score} next */
    start(next, show = true) {
      active = true;
      hints = show;
      load(next);
      apply();
    },
    setHints(on) { hints = on; apply(); },
    stop() { active = false; apply(); dialog.close(); },
    forget(id) {
      unsaved.delete(id);
      if (score?.song.id === id) score = undefined;
    },
    /** @param {Note[]} notes @returns {Note[]} */
    withFingers(notes) {
      return notes.map(note => ({ ...note, finger: applied?.get(note.id) ?? note.finger }));
    },
    /** @param {{from:number,to:number}} range @param {import('../engine/practice.js').PracticeHand} hand @param {number} [tick] */
    open({ from, to }, hand, tick) {
      load(player().score);
      steps = score.steps.filter(s => s.measure >= from && s.measure <= to)
        .map(s => ({ ...s, notes: s.notes.filter(n => hand === 'both' || n.hand === hand) }))
        .filter(s => s.notes.length);
      if (!steps.length) return;
      $('fingerPiece').textContent = score.song.title;
      $('fingerSuggestions').checked = prefs.get().fingering;
      selector.replaceChildren();
      steps.forEach(({ measure }, i) => {
        if (measure !== steps[i - 1]?.measure) selector.append(new Option('Measure ' + score.measures[measure].number, String(i)));
      });
      selector.disabled = selector.length === 1;
      seek(Math.max(0, steps.findIndex(s => s.tick === tick)));
      dialog.showModal();
    },
  };
}
