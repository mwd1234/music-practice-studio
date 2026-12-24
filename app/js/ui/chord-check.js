import { macBeta, macMicPermission, macMicUnavailable } from '../studio-mode.js';
import { $, html } from './dom.js';
import { chordPrompt, checkStrike } from '../engine/chord-check.js';
import { neighbor } from '../music/fifths.js';

/** @typedef {import('../input/microphone.js').MicrophoneStatus|'preview'} Status */

/** @param {{mic:ReturnType<typeof import('./listening.js').createListening>,
 * hear:(midis:number[])=>void, piano:(midis:number[], names:string[], root:number)=>SVGElement}} controls */
export function createChordCheck({ mic, hear, piano }) {
  const dialog = $('chordDialog'), toggle = $('chordMic'), hints = $('chordHints');
  const feedback = $('chordFeedback'), next = $('chordNext');
  const auto = $('chordAuto');
  let timer;
  const level = toggle.querySelector('b');
  let openedMic = false, showKeys = true;
  let fifths = 0, minor = false, degree = 0, inversion = 0;
  let position = 0, solved = false;
  const matched = new Set();
  /** @type {ReturnType<typeof chordPrompt>} */
  let prompt;
  /** @type {ReturnType<typeof checkStrike>|null} */
  let last = null;
  /** @type {Status} */
  let input = 'off';
  /** @type {(()=>void)|undefined} */
  let credit;

  function message(state, title, detail) {
    feedback.dataset.state = state;
    feedback.querySelector('strong').textContent = title;
    feedback.querySelector('p').textContent = detail;
  }

  function displayKeys() {
    const reveal = showKeys || solved;
    const { midis, labels, names, root } = prompt;
    const diagram = piano(reveal ? midis : [], reveal ? names : [], root);
    if (!reveal) diagram.setAttribute('aria-label', 'Keyboard with middle C marked. Hints hidden.');
    $('chordKeys').replaceChildren(diagram);
    $('chordNotes').replaceChildren(...labels.map((label, i) => {
      const state = last?.status[i] ?? 'target';
      const mark = { target: '', heard: '✓ ', uncertain: '? ', missing: '– ' }[state];
      const chip = html('span', {}, mark + (reveal ? label : ['Lowest', 'Middle', 'Top'][i]));
      chip.dataset.note = state;
      return chip;
    }));
    hints.textContent = solved ? 'Play again' : showKeys ? 'Hide hints' : 'Show hints';
    if (solved) hints.removeAttribute('aria-pressed');
    else hints.setAttribute('aria-pressed', String(showKeys));
    $('chordCount').textContent = 'Chord ' + (position + 1) + ' of 12 · ' + matched.size + ' matched';
    next.className = solved ? 'primary' : 'secondary';
    next.querySelector('span').textContent = position === 11 ? 'Finish' : solved ? 'Next fifth' : 'Skip chord';
  }

  function response() {
    if (solved) {
      const upcoming = chordPrompt(neighbor(fifths, 1), minor, degree, inversion);
      const detail = position === 11 ? matched.size + ' of 12 matched. You made it around the circle.'
        : 'One step clockwise takes you to ' + upcoming.name + '.';
      message('correct', '✓ You played ' + prompt.name + '!', detail);
    } else if (last) {
      message(last.ambiguous ? 'uncertain' : 'retry', last.ambiguous ? 'That was unclear' : 'Try again',
        last.detail + ' Lift all keys and play together.');
    } else {
      message('listening', 'Listening for ' + prompt.name, 'Press all three keys together. Hold briefly, then release.');
    }
  }

  /** @param {Status} status */
  function state(status) {
    input = status;
    const active = status === 'connected' || status === 'preview';
    toggle.setAttribute('aria-pressed', String(active || status === 'connecting'));
    toggle.disabled = status === 'unsupported';
    toggle.querySelector('span').textContent = active ? 'Stop mic' : status === 'connecting' ? 'Cancel' : 'Use mic';
    level.parentElement.hidden = !active;
    clearTimeout(timer);
    if (status === 'connected') { response(); scheduleNext(); return; }
    const [title, text] = {
      off: ['Ready at your piano?', 'Choose Use mic. Play all three keys together in the octave shown, without pedal.'],
      connecting: ['Waiting for permission', 'Allow microphone access to check this chord.'],
      denied: ['Microphone access blocked', macBeta ? macMicPermission : 'Allow the mic for this site in your browser settings, then try again.'],
      unsupported: ['Microphone unavailable', macBeta ? macMicUnavailable : 'Open the app on localhost or HTTPS in a browser with mic access.'],
      error: ['Mic disconnected', 'Check your input device and try Use mic again.'],
      preview: ['Listen first', 'The mic will listen again when the example fades.'],
    }[status];
    message(status, title, text);
  }

  /** @param {import('../input/microphone.js').ChordStrike} result */
  function strike(result) {
    if (!dialog.open || solved || input !== 'connected') return;
    last = checkStrike(prompt, result);
    if (last.correct) {
      solved = true;
      matched.add(position);
      if (position === 0) credit?.();
    }
    displayKeys();
    response();
    scheduleNext();
  }

  function ask() {
    clearTimeout(timer);
    last = null;
    solved = false;
    prompt = chordPrompt(fifths, minor, degree, inversion);
    $('chordTarget').textContent = 'Play ' + prompt.name;
    $('chordContext').textContent = prompt.context;
    displayKeys();
    mic.checkChord({ keys: prompt.midis, state, strike,
      level: amount => { level.style.transform = 'scaleX(' + amount.toFixed(2) + ')'; } });
  }
  hints.onclick = () => {
    if (solved) ask();
    else { showKeys = !showKeys; displayKeys(); }
  };
  $('chordHear').onclick = () => hear(prompt.midis);
  toggle.onclick = () => {
    if (input !== 'connecting' && input !== 'connected' && input !== 'preview') openedMic = true;
    mic.toggleMic();
  };
  function advance() {
    if (position === 11) { dialog.close(); return; }
    fifths = neighbor(fifths, 1);
    position++;
    ask();
  }
  function scheduleNext() {
    clearTimeout(timer);
    if (auto.checked && position < 11 && solved && input === 'connected') {
      timer = setTimeout(() => {
        if (dialog.open && !document.hidden) advance();
      }, 2300);
    }
  }
  next.onclick = advance;
  auto.onchange = scheduleNext;
  dialog.onclose = () => {
    if (dialog.open) return;
    clearTimeout(timer);
    mic.checkChord(null);
    if (openedMic) mic.disconnect();
    openedMic = false;
    credit = undefined;
    last = null;
  };

  /** @param {number} key @param {boolean} isMinor @param {number} index
   * @param {number} rotation @param {()=>void} [onMatch] */
  return function open(key, isMinor, index, rotation, onMatch) {
    fifths = key;
    minor = isMinor;
    degree = index;
    inversion = rotation;
    position = 0;
    matched.clear();
    showKeys = true;
    credit = onMatch;
    ask();
    dialog.showModal();
    dialog.scrollTop = 0;
  };
}
