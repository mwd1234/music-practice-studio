import { macBeta, macMicPermission, macMicUnavailable } from '../studio-mode.js';
import { $, html, reducedMotion } from './dom.js';
import { diagram } from './guitar-changes.js';
import { icon } from './guitar-board.js';
import { guitarMeter } from './guitar-input.js';
import { createStrumRecognizer } from '../input/guitar-chords.js';
import { correctionEditor } from './guitar-corrections.js';

const motion = direction => direction === 'down' ? 'Down' : direction === 'up' ? 'Up' : 'Unclear';
const errors = {
  denied: macBeta ? macMicPermission : 'Mic access blocked. Allow microphone access in your browser, then try again.',
  unsupported: macBeta ? macMicUnavailable : 'Mic unavailable. Open the app on localhost or HTTPS in a browser with mic support.',
  error: 'The mic disconnected. Check your input and start listening again.',
};

export function freePlay({ mic, shapes, getProfile }) {
  const root = $('freePlay');
  const button = $('freeMic');
  const history = $('freeHistory');
  const meter = guitarMeter($('freeMeter').firstElementChild);
  const library = new Map();
  for (const [symbol, shape] of shapes) {
    const card = html('div', {}, html('b', {}, symbol), diagram(shape));
    library.set(symbol, card);
    $('freeShapes').append(card);
  }

  // Keep only a few observations, not samples. Re-evaluate the same
  // attacks after calibration so the player can see exactly what changed.
  const recent = [];
  let reader, selected, count = 0;
  const editor = correctionEditor({ shapes, stop, display, getProfile });

  function display() {
    const profile = getProfile();
    const estimate = selected && editor.reading(selected);
    const chord = estimate?.chord;
    const shape = shapes.get(chord);
    const standard = selected?.stroke;
    const direction = estimate?.stroke;
    const changed = estimate?.raw !== standard;
    editor.show(selected);
    $('freeCount').textContent = count + (count === 1 ? ' strum' : ' strums');
    $('freeEmpty').hidden = !!selected;
    $('freeReading').hidden = $('freeLog').hidden = !selected;
    $('freeNumber').textContent = selected ? (recent[0] === selected ? 'Latest' : 'Strum') + ' · ' + selected.number +
      (estimate.learned ? ' · Corrected' : '') : '';
    $('freeChord').textContent = chord || 'Unknown';
    $('freeFullName').textContent = shape?.title || 'Check the chord shape';
    $('freeShape').replaceChildren(...(shape ? [diagram(shape)] : []));
    $('freeStroke').className = direction || '';
    $('freeStroke').replaceChildren(...(direction ? [icon(direction)] : []), motion(direction));
    $('freeStandard').textContent = selected ? motion(standard) : '—';
    $('freePersonal').textContent = !profile ? 'Not calibrated' : selected ? motion(estimate.raw) : '—';
    $('freeCompare').classList.toggle('resolved', changed);
    $('freeHint').textContent = estimate?.learned ? 'Your feedback changed the reading from ' +
      (selected.chord || 'Unknown') + ' · ' + motion(estimate.raw) + '.'
      : selected && !shape ? 'Direction needs a recognized chord. Check the bass string.'
      : selected && !direction ? 'Try a slower sweep so the mic can hear the string order.'
      : !profile ? 'Calibrate to compare both readings on the same strum.'
      : changed ? 'Your calibration resolved this stroke.'
      : !selected ? 'Play a chord to compare both readings.'
      : 'Both readings agree. Calibration helps with close calls.';
    for (const [key, card] of library) card.classList.toggle('heard', key === chord);
    for (const item of recent) {
      const { chord, stroke, learned } = editor.reading(item);
      item.button.className = stroke || '';
      item.button.setAttribute('aria-pressed', String(item === selected));
      item.button.ariaLabel = 'Strum ' + item.number + ', ' + (chord || 'unknown chord') + ', ' + motion(stroke) +
        (learned ? ', corrected' : '');
      item.button.replaceChildren(html('small', {}, String(item.number) + (learned ? ' ✓' : '')), html('b', {}, chord || '?'),
        stroke ? icon(stroke) : html('span', {}, '—'));
    }
  }

  function hear({ chord, stroke, evidence, tones }) {
    const tile = html('button');
    const item = { chord, stroke, evidence, tones, number: ++count, button: tile };
    tile.onclick = () => { selected = item; display(); };
    selected = item;
    recent.unshift(item);
    history.prepend(tile);
    if (recent.length > 8) recent.pop().button.remove();
    display();
    // Give repeated strokes on an unchanged chord a visible attack.
    if (!reducedMotion.matches) {
      $('freeStroke').animate([{ transform: 'scale(.92)' }, { transform: 'scale(1)' }], { duration: 140, easing: 'ease-out' });
    }
  }

  function frame(samples, now, rate) {
    meter.update(samples, now, rate);
    reader ??= createStrumRecognizer(rate, null, true);
    const hit = reader(samples, now);
    if (hit) hear(hit);
  }

  // Runs and Free play use identical readings. Calibration deliberately
  // uses its own raw detector, so it never learns from earlier guesses.
  function recognizer(rate) {
    const read = createStrumRecognizer(rate, null, true);
    return (samples, now) => {
      const hit = read(samples, now);
      if (!hit) return null;
      const { chord, stroke } = editor.reading(hit);
      return { chord, stroke, delay: hit.delay };
    };
  }

  function status(value) {
    const pending = value === 'connecting', live = value === 'connected';
    reader = null;
    meter.reset();
    root.dataset.mic = value;
    $('freeState').textContent = live ? 'Listening' : pending ? 'Connecting' : 'Mic off';
    button.replaceChildren(icon(live || pending ? 'stop' : 'mic'),
      live ? 'Stop listening' : pending ? 'Cancel' : 'Start listening');
    $('freeStatus').textContent = errors[value] || (live ? 'Strum a chord and let it ring briefly.'
      : pending ? (macBeta ? 'Allow microphone access when your Mac asks.' : 'Allow microphone access in your browser.') : 'Your audio stays on this device.');
  }

  function stop() {
    reader = null;
    mic.disconnect();
  }

  button.onclick = () => {
    if (mic.state.status === 'connecting' || mic.state.status === 'connected') { stop(); return; }
    if (!mic.supported) { status('unsupported'); return; }
    mic.connect();
  };
  $('freeClear').onclick = () => {
    count = recent.length = 0;
    reader = selected = null;
    history.replaceChildren();
    display();
    button.focus({ preventScroll: true });
  };
  status('off');
  return { frame, status, stop, display, recognizer, get visible() { return !root.hidden; } };
}
