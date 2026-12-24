// A full 88-key piano. A window onto it follows the music, and a small map above shows
// which part of a real piano that window is.

import { html, svg, clamp, reducedMotion } from './dom.js';
import { keyWindows } from './framing.js';
import { FIRST_KEY, LAST_KEY, MIDDLE_C, isBlackKey, spellMidi, pitchClassLabel, pitchWords } from '../music/pitch.js';

/** Black keys sit off-center between their neighbours, as on a real piano. */
const BLACK_OFFSET = { 1: -0.1, 3: 0.1, 6: -0.13, 8: 0, 10: 0.13 };
const BLACK_WIDTH = 0.6;
const NARROWEST = 25.5, WIDEST = 56;

/** White keys from the left, or the white key just below a black one. */
const whiteIndex = new Map();
for (let midi = FIRST_KEY, white = -1; midi <= LAST_KEY; midi++) { if (!isBlackKey(midi)) white++; whiteIndex.set(midi, white); }
const WHITE_COUNT = 52;

const blackLeft = midi => whiteIndex.get(midi) + 1 - BLACK_WIDTH / 2 + BLACK_OFFSET[midi % 12];

// In white-key units. The game draws these lanes against the live position
// of #keys, including the in-between frames while the keyboard slides.
export const lanes = new Map([...whiteIndex].map(([midi, white]) => {
  const black = isBlackKey(midi);
  return [midi, { black, center: black ? blackLeft(midi) + BLACK_WIDTH / 2 : white + 0.5 }];
}));

/**
 * @param {object} options
 * @param {HTMLElement} options.frame
 * @param {HTMLElement} options.keys
 * @param {HTMLElement} options.map
 * @param {HTMLButtonElement} options.lower
 * @param {HTMLButtonElement} options.higher
 * @param {(id: string|number, midi: number) => void} options.onPress
 * @param {(id: string|number) => void} options.onRelease
 * @param {() => boolean} [options.allowSlide]
 */
export function createKeyboard({ frame, keys, map, lower, higher, onPress, onRelease, allowSlide = () => true }) {
  /** @type {Map<number, HTMLButtonElement>} */
  const nodes = new Map();
  /** @type {import('../music/song.js').Score} */
  let score;
  let fit = 20, keyWidth = 50, windows = /** @type {number[]} */ ([]), left = 0, measureShown = -1;
  let lit = new Map(), held = new Set();
  let signature = 0;
  const labels = new Map();
  function labelFinger(midi, hand, number) {
    const node = nodes.get(midi);
    if (!node) return;
    const badge = number && hand !== 'both' ? (hand === 'left' ? 'L' : 'R') + number : undefined;
    if (node.dataset.keyFinger === badge) return;
    if (badge) {
      node.dataset.keyFinger = badge;
      node.setAttribute('aria-description', hand + ' hand, finger ' + number);
    } else {
      delete node.dataset.keyFinger;
      node.removeAttribute('aria-description');
    }
  }
  function labelKey(midi, pitch) {
    const node = nodes.get(midi);
    const label = pitchWords(pitch) + (midi === MIDDLE_C ? ', middle C' : '');
    if (!node || labels.get(midi) === label) return;
    labels.set(midi, label);
    node.replaceChildren(html('span', { className: 'name' }, pitchClassLabel(pitch), html('span', { className: 'oct' }, String(pitch.octave))));
    node.setAttribute('aria-label', label);
  }
  function setSignature(key) {
    signature = key;
    for (const midi of nodes.keys()) labelKey(midi, spellMidi(midi, key));
  }

  for (let midi = FIRST_KEY; midi <= LAST_KEY; midi++) {
    const black = isBlackKey(midi);
    const key = /** @type {HTMLButtonElement} */ (html('button', { className: `pkey ${black ? 'black' : 'white'}`, type: 'button', tabIndex: -1 }));
    if (midi % 12 === 0) key.classList.add('c');
    if (midi === MIDDLE_C) key.classList.add('middle');
    key.dataset.midi = String(midi);
    key.style.left = black ? `calc(var(--kw) * ${blackLeft(midi)})` : `calc(var(--kw) * ${whiteIndex.get(midi)} + .6px)`;
    nodes.set(midi, key);
    keys.append(key);
  }
  keys.style.width = `calc(var(--kw) * ${WHITE_COUNT})`;

  // One key is in the tab order. Arrow keys move along the piano from there.
  nodes.get(MIDDLE_C).tabIndex = 0;
  keys.addEventListener('keydown', event => {
    if (event.repeat && event.key === 'Enter') { event.preventDefault(); return; }
    const from = Number(/** @type {HTMLElement} */ (event.target).dataset.midi);
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: 12, ArrowDown: -12 }[event.key];
    if (!from || !step) return;
    event.preventDefault();
    event.stopPropagation();
    const next = nodes.get(clamp(from + step, FIRST_KEY, LAST_KEY));
    nodes.get(from).tabIndex = -1;
    next.tabIndex = 0;
    show(whiteIndex.get(Number(next.dataset.midi)));
    next.focus({ preventScroll: true });
  });
  let assistiveId = 0;
  keys.addEventListener('click', event => {
    // A click with no pointer behind it comes from Enter, Space or a screen reader.
    const key = keyFrom(event.target);
    if (!key || event.detail !== 0) return;
    const id = 'assistive:' + assistiveId++;
    onPress(id, key);
    setTimeout(() => onRelease(id), 450);
  });

  const keyFrom = target => Number(target?.closest?.('.pkey')?.dataset.midi) || null;
  // A piano key plays on pointerdown. Suppress the follow-up touch click
  // so lifting the last finger can't press a newly opened dialog button.
  keys.addEventListener('touchstart', event => {
    if (keyFrom(event.target) && event.cancelable) event.preventDefault();
  }, { passive: false });
  /** @type {Map<number, number>} */
  const pointers = new Map();
  keys.addEventListener('pointerdown', event => {
    const midi = keyFrom(event.target);
    if (!midi || event.button !== 0) return;
    event.preventDefault();
    keys.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, midi);
    onPress(event.pointerId, midi);
  });
  keys.addEventListener('pointermove', event => {
    // In Learn the next key can move under a resting finger. Require a fresh tap.
    if (!pointers.has(event.pointerId) || !allowSlide()) return;
    const midi = keyFrom(document.elementFromPoint(event.clientX, event.clientY));
    if (midi === pointers.get(event.pointerId)) return;
    onRelease(event.pointerId);
    pointers.set(event.pointerId, midi);
    if (midi) onPress(event.pointerId, midi);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    keys.addEventListener(type, event => { if (pointers.delete(/** @type {PointerEvent} */ (event).pointerId)) onRelease(/** @type {PointerEvent} */ (event).pointerId); });
  }
  keys.addEventListener('contextmenu', event => event.preventDefault());

  // The map
  const view = svg('rect', { class: 'mapView', y: 0.75, height: 12.5, rx: 2 });
  const mapKeys = new Map();
  const drawing = svg('svg', { viewBox: `0 0 ${WHITE_COUNT * 7} 14`, preserveAspectRatio: 'none' });
  for (const black of [false, true]) {
    for (let midi = FIRST_KEY; midi <= LAST_KEY; midi++) {
      if (isBlackKey(midi) !== black) continue;
      const rect = svg('rect', black
        ? { class: 'mapBlack', x: blackLeft(midi) * 7, y: 2, width: BLACK_WIDTH * 7, height: 6 }
        : { class: `mapWhite${midi === MIDDLE_C ? ' middle' : ''}`, x: whiteIndex.get(midi) * 7 + 0.4, y: 2, width: 6.2, height: 10 });
      mapKeys.set(midi, rect);
      drawing.append(rect);
    }
  }
  drawing.append(view);
  map.append(drawing);
  let mapping = false;
  const goTo = event => {
    const { left: x, width } = map.getBoundingClientRect();
    moveTo((event.clientX - x) / width * WHITE_COUNT - fit / 2, true);
  };
  map.addEventListener('pointerdown', event => { mapping = true; map.setPointerCapture(event.pointerId); goTo(event); });
  map.addEventListener('pointermove', event => { if (mapping) goTo(event); });
  for (const type of ['pointerup', 'pointercancel']) map.addEventListener(type, () => { mapping = false; });

  lower.onclick = () => moveTo(left - 7);
  higher.onclick = () => moveTo(left + 7);

  /** @param {number} white @param {boolean} [instant] */
  function moveTo(white, instant = false) {
    left = clamp(instant ? white : Math.round(white), 0, WHITE_COUNT - fit);
    keys.classList.toggle('still', instant || reducedMotion.matches);
    keys.style.transform = `translate3d(${-left * keyWidth}px,0,0)`;
    view.setAttribute('x', String(left * 7));
    view.setAttribute('width', String(fit * 7));
    lower.disabled = left <= 0;
    higher.disabled = left >= WHITE_COUNT - fit;
  }
  /** Bring a white key into view if it is not. */
  function show(white) {
    if (white < left) moveTo(white - 1); else if (white > left + fit - 1) moveTo(white - fit + 2);
  }

  function plan() {
    const span = source => {
      const notes = source.filter(n => whiteIndex.has(n.midi));
      if (!notes.length) return null;
      const whites = notes.flatMap(n => [whiteIndex.get(n.midi), whiteIndex.get(n.midi) + (isBlackKey(n.midi) ? 1 : 0)]);
      return { low: Math.min(...whites), high: Math.max(...whites) };
    };
    const whole = span(score.notes) ?? { low: 0, high: WHITE_COUNT - 1 };
    const width = frame.clientWidth;
    // As many keys as the piece needs, within sizes a finger can use.
    fit = clamp(whole.high - whole.low + 3, Math.ceil(width / WIDEST), Math.max(10, Math.floor(width / NARROWEST)));
    fit = Math.min(fit, WHITE_COUNT);
    keyWidth = width / fit;
    keys.style.setProperty('--kw', `${keyWidth}px`);
    const byMeasure = score.measures.map(() => /** @type {import('../music/song.js').ScoreNote[]} */ ([]));
    for (const note of score.notes) byMeasure[note.measure].push(note);
    windows = keyWindows(byMeasure.map(span), fit, WHITE_COUNT);
  }

  return {
    /** @param {import('../music/song.js').Score} next */
    load(next) {
      score = next;
      setSignature(score.measures[0].key);
      measureShown = -1;
      if (frame.clientWidth) { plan(); moveTo(windows[0], true); }
    },
    resize() {
      if (!score || !frame.clientWidth) return;
      plan();
      moveTo(windows[Math.max(0, measureShown)], true);
    },
    /** @param {number} measure @param {boolean} [force] */
    follow(measure, force = false) {
      if (measure === measureShown && !force) return;
      if (score.measures[measure].key !== signature) setSignature(score.measures[measure].key);
      const changed = windows[measure] !== windows[measureShown];
      measureShown = measure;
      if (changed || force) moveTo(windows[measure]);
    },
    /** A passage may span more keys than fit on a phone. Reveal the remaining
     * chord tones one at a time, including the full width of each black key.
     * @param {number[]} pitches */
    reveal(pitches) {
      if (!pitches.length) return;
      const low = Math.min(...pitches.map(key => whiteIndex.get(key)));
      const high = Math.max(...pitches.map(key => whiteIndex.get(key) + Number(isBlackKey(key))));
      if (low < left || high >= left + fit) {
        moveTo(high - low >= fit ? low : (low + high + 1 - fit) / 2);
      }
    },
    /** Show the spelling printed for this note even outside the key signature.
     * @param {Map<number, 'left'|'right'|'both'>} next
     * @param {Map<number, import('../music/pitch.js').Pitch>} pitches
     * @param {Map<number, number>} [fingers] */
    light(next, pitches, fingers) {
      for (const [midi, hand] of lit) if (next.get(midi) !== hand) {
        nodes.get(midi)?.classList.remove('lit', hand);
        mapKeys.get(midi)?.classList.remove('lit', hand);
        labelKey(midi, spellMidi(midi, signature));
        labelFinger(midi, hand, undefined);
      }
      for (const [midi, hand] of next) {
        labelKey(midi, pitches.get(midi));
        labelFinger(midi, hand, fingers?.get(midi));
        if (lit.get(midi) !== hand) {
          nodes.get(midi)?.classList.add('lit', hand);
          mapKeys.get(midi)?.classList.add('lit', hand);
        }
      }
      lit = next;
    },
    /** Show the keys under the reader's fingers. @param {Set<number>} next */
    hold(next) {
      for (const midi of held) if (!next.has(midi)) nodes.get(midi)?.classList.remove('held');
      for (const midi of next) if (!held.has(midi)) nodes.get(midi)?.classList.add('held');
      held = next;
    },
  };
}
