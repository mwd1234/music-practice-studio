// The scrolling score. Draws only the measures near the viewport, so length costs nothing.

import { html, clamp, reducedMotion } from './dom.js';
import { scrollTarget, pageTarget, PLAYHEAD } from './framing.js';
import { layoutScore, signatureAt } from '../notation/layout.js';
import { renderMeasure, renderSignature } from '../notation/render.js';

/** Seconds for the view to close most of the distance to where it should be. */
const GLIDE = 0.1;

/**
 * @param {object} options
 * @param {HTMLElement} options.scroller
 * @param {HTMLElement} options.track
 * @param {HTMLElement} options.signature
 * @param {(tick: number) => void} options.onPick       A place in the music was tapped
 * @param {() => void} options.onGrab                   The reader took hold of the page
 * @param {(tick: number|null) => void} options.onBrowsed Scrolling stopped. A tick if the
 *   playhead is no longer in view, for the music now under it
 */
export function createScoreView({ scroller, track, signature, onPick, onGrab, onBrowsed }) {
  /** @type {import('../music/song.js').Score} */
  let score;
  /** @type {Map<number,number>|null} */
  let fingering = null;
  /** @type {import('../notation/layout.js').Layout} */
  let layout;
  let scale = 1, viewport = 0, content = 0;
  /** @type {Map<number, {box: HTMLElement, notes: Map<number, Element[]>, number: Element|null}>} */
  const drawn = new Map();
  let midiById = new Map();
  let lit = new Set(), matchMidi = /** @type {number|null} */ (null), measureIndex = -1, signatureKey = '';
  /** @type {{from: number, to: number}|null} */
  let loop = null;
  /** @type {{from: number, to: number}|null} */
  let loopMeasures = null;

  /** Where the page rests when it is not following. Null leaves it to the reader. */
  let rest = /** @type {number|null} */ (0);
  let shown = 0, lastTarget = 0, offset = 0, lastTime = 0, playheadX = 0;

  const playhead = html('div', { className: 'playhead' });
  const shade = html('div', { className: 'loopShade', hidden: true });

  /** @param {import('../music/song.js').Score} next */
  function load(next) {
    score = next;
    fingering = null;
    loopMeasures = null;
    lit = new Set();
    matchMidi = null;
    midiById = new Map(score.notes.map(n => [n.id, n.midi]));
    rest = shown = lastTarget = offset = 0;
    build();
  }

  function resize() {
    if (!score || !layout) return;
    const center = layout.tickAtX((shown + viewport * PLAYHEAD) / scale);
    build();
    shown = lastTarget = clamp(layout.xAt(center) * scale - viewport * PLAYHEAD, 0, Math.max(0, content - viewport));
    offset = 0;
    if (rest !== null) rest = shown;
    place(shown);
    fillWindow();
  }

  /** Lay the score out for the space available. */
  function build() {
    const height = scroller.clientHeight;
    if (!height || !scroller.clientWidth) return;
    scale = height / layoutScore(score, 60, fingering).height;
    // Wide screens get roomier music. Phones still see about two bars of three beats.
    const quarter = clamp(scroller.clientWidth / 15.2, 41, 64);
    layout = layoutScore(score, quarter / scale, fingering);
    signatureKey = '';
    drawSignature();
    viewport = scroller.clientWidth;
    content = layout.width * scale;
    measureIndex = -1;
    drawn.clear();
    track.style.width = `${content}px`;
    track.replaceChildren(shade, playhead);
    setLoop(loopMeasures);
    place(shown);
    fillWindow();
  }

  /** The clefs and key for the music next to the panel, which may be bars behind the playhead. */
  function drawSignature() {
    const measure = score.measures[signatureAt(layout, shown / scale)];
    const id = `${measure.key} ${measure.clefs.upper} ${measure.clefs.lower}`;
    if (id === signatureKey) return;
    signatureKey = id;
    const { node, width } = renderSignature(layout, measure);
    signature.replaceChildren(node);
    const pixels = `${width * scale}px`;
    if (signature.style.width !== pixels) {
      signature.style.width = pixels;
      viewport = scroller.clientWidth;
    }
  }

  /** Draw measures coming into view and drop those long gone. */
  function fillWindow() {
    drawSignature();
    const from = (shown - viewport * 0.6) / scale, to = (shown + viewport * 1.8) / scale;
    for (const [index, { box }] of drawn) {
      const { x, width } = layout.measures[index];
      if (x + width < from - viewport / scale || x > to + viewport / scale) { box.remove(); drawn.delete(index); }
    }
    let low = 0, high = layout.measures.length - 1;
    while (low < high) { const middle = (low + high) >> 1; if (layout.measures[middle].x + layout.measures[middle].width < from) low = middle + 1; else high = middle; }
    for (let i = low; i < layout.measures.length && layout.measures[i].x <= to; i++) if (!drawn.has(i)) draw(i);
  }

  function draw(index) {
    const { x, width } = layout.measures[index];
    const node = renderMeasure(score, layout, index, fingering);
    const box = html('div', { className: 'bar' }, node);
    box.style.left = `${x * scale}px`;
    box.style.width = `${width * scale}px`;
    const notes = new Map();
    const register = (id, element) => { if (!notes.has(id)) notes.set(id, []); notes.get(id).push(element); };
    for (const element of node.querySelectorAll('[data-note]')) register(Number(element.getAttribute('data-note')), element);
    const entry = { box, notes, number: node.querySelector('.measureNo') };
    drawn.set(index, entry);
    entry.number?.classList.toggle('current', index === measureIndex);
    for (const id of lit) notes.get(id)?.forEach(e => e.classList.add('lit'));
    if (matchMidi !== null) markMatches(entry);
    track.append(box);
  }

  function markMatches({ notes }) {
    for (const [id, elements] of notes) {
      const on = matchMidi !== null && midiById.get(id) === matchMidi;
      for (const element of elements) element.classList.toggle('match', on);
    }
  }

  /** Whole pixels through the scroller, the remainder through a transform, for smooth slow movement. */
  function place(x) {
    shown = clamp(x, 0, Math.max(0, content - viewport));
    const whole = Math.floor(shown);
    if (Math.abs(scroller.scrollLeft - whole) >= 1) scroller.scrollLeft = whole;
    track.style.transform = `translate3d(${whole - shown}px,0,0)`;
  }

  /**
   * @param {{tick: number, measure: number, notes: Set<number>, follow: boolean, now: number}} state
   * @returns {boolean} Whether the page is still moving into place
   */
  function update({ tick, measure, notes, follow, now }) {
    playheadX = layout.xAt(tick) * scale;
    playhead.style.transform = `translate3d(${playheadX}px,0,0)`;
    if (measure !== measureIndex) {
      drawn.get(measureIndex)?.number?.classList.remove('current');
      measureIndex = measure;
      drawn.get(measure)?.number?.classList.add('current');
    }
    for (const id of lit) if (!notes.has(id)) toggle(id, false);
    for (const id of notes) if (!lit.has(id)) toggle(id, true);
    lit = notes;

    const elapsed = Math.min(0.1, Math.max(0, (now - lastTime) / 1000));
    lastTime = now;
    if (follow) { rest = null; grabbed = false; clearTimeout(settle); }
    else if (rest === null || grabbed) return false;
    const target = follow
      ? (reducedMotion.matches ? pageTarget({ x: playheadX, viewport, content, current: lastTarget }) : scrollTarget({ x: playheadX, viewport, content, loop: loopPixels() }))
      : /** @type {number} */ (rest);
    // Ordinary scrolling is followed exactly. A jump becomes a short glide, however far it is.
    if (Math.abs(target - lastTarget) > 30 || Math.abs(shown - offset - lastTarget) > 1.5) offset = clamp(shown - target, -viewport / 2, viewport / 2);
    lastTarget = target;
    offset = reducedMotion.matches || Math.abs(offset) < 0.4 ? 0 : offset * Math.exp(-elapsed / GLIDE);
    place(target + offset);
    fillWindow();
    return offset !== 0;
  }

  function toggle(id, on) {
    for (const { notes } of drawn.values()) notes.get(id)?.forEach(e => e.classList.toggle('lit', on));
  }

  const loopPixels = () => loop && { from: loop.from * scale, to: loop.to * scale };
  /** @param {{from: number, to: number}|null} measures Inclusive */
  function setLoop(measures) {
    loopMeasures = measures;
    const last = measures && layout.measures[measures.to];
    loop = measures && { from: layout.measures[measures.from].x, to: last.x + last.width };
    shade.hidden = !loop;
    const pixels = loopPixels();
    if (!pixels) return;
    shade.style.left = `${pixels.from}px`;
    shade.style.width = `${pixels.to - pixels.from}px`;
  }

  // Reader input. Touch uses the browser's own scrolling, the mouse drags.
  /** @type {{x: number, from: number, mouse: boolean, moved: boolean}|null} */
  let drag = null;
  let grabbed = false, ignoreClick = false, settle = 0;

  function grab() {
    if (!grabbed) { grabbed = true; onGrab(); }
    rest = null; offset = 0;
    clearTimeout(settle);
  }
  function waitToSettle() {
    clearTimeout(settle);
    settle = window.setTimeout(() => {
      if (!grabbed || drag) return;
      grabbed = false;
      lastTarget = shown;
      const visible = playheadX >= shown + 8 && playheadX <= shown + viewport - 24;
      onBrowsed(visible ? null : layout.tickAtX((shown + viewport * PLAYHEAD) / scale));
    }, 150);
  }

  scroller.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    ignoreClick = false;
    drag = { x: event.clientX, from: scroller.scrollLeft, mouse: event.pointerType === 'mouse', moved: false };
  });
  scroller.addEventListener('pointermove', event => {
    if (!drag) return;
    const distance = drag.x - event.clientX;
    if (!drag.moved && Math.abs(distance) > 5) {
      if (drag.mouse) scroller.setPointerCapture(event.pointerId);
      scroller.classList.add('dragging');
      drag.moved = ignoreClick = true;
      grab();
    }
    if (drag.mouse && drag.moved) scroller.scrollLeft = drag.from + distance;
  });
  const release = () => {
    if (!drag) return;
    scroller.classList.remove('dragging');
    drag = null;
    if (grabbed) waitToSettle();
  };
  window.addEventListener('pointerup', release);
  scroller.addEventListener('pointercancel', () => {
    // The browser has taken over a touch to scroll natively.
    if (drag && !drag.mouse) grab();
    release();
  });
  scroller.addEventListener('scroll', () => {
    if (!layout || !grabbed) return;
    shown = scroller.scrollLeft;
    track.style.transform = '';
    fillWindow();
    waitToSettle();
  }, { passive: true });
  scroller.addEventListener('wheel', event => {
    if (event.ctrlKey || event.metaKey) return;
    const delta = (Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY) * (event.deltaMode === 1 ? 24 : 1);
    const edge = content - viewport;
    if ((delta < 0 && shown <= 0) || (delta > 0 && shown >= edge - 1)) return;
    event.preventDefault();
    grab();
    scroller.scrollLeft += delta;
    waitToSettle();
  }, { passive: false });
  track.addEventListener('click', event => {
    if (ignoreClick) { ignoreClick = false; return; }
    onPick(layout.tickAtX((event.clientX - track.getBoundingClientRect().left) / scale));
  });

  return {
    load, update, resize, setLoop,
    /** @param {Map<number,number>|null} map */
    setFingering(map) {
      if (map === fingering) return;
      fingering = map;
      resize();
    },
    /**
     * Make sure a tick can be seen. Leaves the page alone if it already can, unless asked to
     * frame it as playback would.
     * @param {number} tick
     */
    reveal(tick, { instant = false, frame = false } = {}) {
      clearTimeout(settle);
      grabbed = false;
      const x = layout.xAt(tick) * scale;
      const seen = x >= shown + Math.min(24, viewport * 0.08) && x <= shown + viewport * 0.86;
      rest = seen && !frame ? shown : scrollTarget({ x, viewport, content, loop: loopPixels() });
      if (instant) { lastTarget = rest; offset = 0; place(rest); fillWindow(); }
    },
    /** Mark every note with this pitch. @param {number|null} midi */
    setMatch(midi) {
      if (midi === matchMidi) return;
      matchMidi = midi;
      for (const entry of drawn.values()) markMatches(entry);
    },
  };
}
