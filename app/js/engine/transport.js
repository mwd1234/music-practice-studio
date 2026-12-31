// Playback. Knows about time and notes, not about the DOM or Web Audio, so it can be
// tested with a fake clock.
//
// Positions are seconds in the score at its written tempo. `rate` turns them into real
// time. Notes are queued on the audio clock a little ahead of when they sound, and every
// time is computed from an anchor (this clock time = that position), never by adding up
// frames. A slow page can therefore delay the drawing but cannot change the tempo.

import { pulseAt, nextPulse, countInFor, countNumber } from './beats.js';

/**
 * @typedef {import('../music/song.js').ScoreNote} ScoreNote
 * @typedef {import('../music/song.js').Score} Score
 * @typedef {{start: number, end: number}} Loop  Score seconds
 *
 * @typedef {object} Voice
 * @property {(time: number) => void} releaseAt Let the note go at this clock time
 * @property {() => void} cancel               Stop at once, used before it has sounded
 *
 * @typedef {object} Output
 * @property {(note: ScoreNote, when: number, release: number, offset: number) => Voice} play
 *   `offset` is how many seconds of the note have already passed
 * @property {(when: number, accent: boolean) => {cancel: () => void}} [click]
 *
 * @typedef {object} Queued
 * @property {ScoreNote} note
 * @property {number} index
 * @property {number} from   Clock time it starts
 * @property {number} until  Clock time it is released
 * @property {Voice} voice
 * @property {Anchor} anchor
 *
 * @typedef {object} Anchor  From `time` on, the position moves forward from `position`
 * @property {number} time
 * @property {number} position
 * @property {number} rate
 * @property {number} next   Index of the next note to queue in this pass
 * @property {ReturnType<typeof pulseAt>} pulse Next metronome click in this pass
 */

const TICK_MS = 25;
const HORIZON = 0.18;
const MAX_HORIZON = 2.5;
const LEAD = 0.05;
/** How long the last notes ring after the final bar line, in real seconds. */
export const TAIL = 2.2;
const EPSILON = 1e-6;
const countBars = value => Math.min(2, Math.max(0, Math.round(value)));

/**
 * @param {object} options
 * @param {() => number} options.clock             Audio clock in seconds
 * @param {Output} options.output
 * @param {() => number} [options.latency]         Seconds between queueing and hearing
 * @param {() => void} [options.onChange]          Play, pause and end
 * @param {{setInterval: Function, clearInterval: Function}} [options.timer]
 */
export function createTransport({ clock, output, latency = () => 0, onChange = () => {}, timer = globalThis }) {
  /** @type {ScoreNote[]} */
  let notes = [];
  let duration = 0;
  let rate = 1;
  let sustain = true;
  /** @type {Record<import('../music/song.js').Hand, boolean>} */
  let hands = { left: true, right: true };
  /** @type {Loop|null} */
  let loop = null;
  /** @type {Score|null} */
  let score = null;
  let metronome = false, countIn = 0, fresh = true, startTime = 0;
  /** @type {ReturnType<typeof countInFor>} */
  let count = null;
  /** @type {Set<{when: number, handle: {cancel: () => void}}>} */
  const clicks = new Set();

  let playing = false;
  let ended = false;
  let resting = 0;
  /** @type {Anchor[]} */
  let anchors = [];
  /** @type {Set<Queued>} */
  const queue = new Set();
  let interval = null;
  let lastTick = 0;

  const passEnd = () => loop?.end ?? duration;
  const soundEnd = note => {
    const end = Math.min(sustain ? note.pedalEnd : note.end, passEnd());
    return sustain && !loop && end >= duration - EPSILON ? end + TAIL * rate : end;
  };
  const firstFrom = position => {
    let low = 0, high = notes.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (notes[middle].start < position - EPSILON) low = middle + 1; else high = middle;
    }
    return low;
  };

  function anchorAt(time) {
    let found = anchors[0];
    for (const a of anchors) if (a.time <= time + EPSILON) found = a;
    return found;
  }
  function positionAt(time) {
    if (!playing) return resting;
    const a = anchorAt(time);
    return Math.min(duration, a.position + Math.max(0, time - a.time) * a.rate);
  }

  function strike(note, index, anchor, now) {
    if (!hands[note.hand]) return;
    const from = anchor.time + (note.start - anchor.position) / rate;
    const until = anchor.time + (soundEnd(note) - anchor.position) / rate;
    const late = now - from;
    // After a stall, join a note part-way through rather than play it out of time.
    if (late > 0.04 && until - now < 0.08) return;
    const offset = late > 0.04 ? late : 0;
    const when = Math.max(now, from);
    queue.add({ note, index, from: when, until, anchor, voice: output.play(note, when, until, offset) });
  }

  function click(when, accent, now) {
    // Skip a missed tick after a stall instead of rattling off a backlog.
    if (!output.click || when < now - 0.04) return;
    const handle = output.click(Math.max(when, now), accent);
    if (handle && when > now) clicks.add({ when, handle });
  }

  function cancelClicks(now, keepCount = false) {
    for (const item of clicks) {
      if (keepCount && item.when < startTime) continue;
      if (item.when > now + EPSILON) item.handle.cancel();
      clicks.delete(item);
    }
  }

  function queuePulses(anchor, reach, now) {
    while (anchor.pulse && anchor.pulse.start < reach - EPSILON) {
      const { start, end, number } = anchor.pulse;
      click(anchor.time + (start - anchor.position) / anchor.rate, number === 1, now);
      anchor.pulse = pulseAt(score, end);
    }
  }

  // A live switch must not touch the piano voices or interrupt the count-in.
  // A short loop may already have more than one pass in the scheduling window.
  function switchPulse(enabled) {
    metronome = enabled;
    if (!playing) return;
    const now = clock();
    cancelClicks(now, true);
    const current = anchorAt(now);
    for (const anchor of anchors) {
      if (anchor.time < current.time) continue;
      const upcoming = anchor.time > now + EPSILON;
      anchor.pulse = enabled ? nextPulse(score, upcoming ? anchor.position : positionAt(now), upcoming) : null;
      if (anchor !== anchors.at(-1)) queuePulses(anchor, passEnd(), now);
    }
    fill();
  }

  function fill() {
    const now = clock();
    // Background tabs run timers rarely. Look further ahead when that happens.
    const gap = now - lastTick;
    lastTick = now;
    const horizon = now + Math.min(MAX_HORIZON, Math.max(HORIZON, gap * 1.6));
    for (const item of clicks) if (item.when <= now) clicks.delete(item);
    while (count && count.next < count.length - EPSILON) {
      const when = count.start + count.next * count.period;
      if (when >= horizon) break;
      click(when, countNumber(count, count.next) === 1, now);
      count.next++;
    }
    for (;;) {
      const anchor = anchors.at(-1);
      const end = passEnd();
      const reach = Math.min(end, anchor.position + (horizon - anchor.time) * rate);
      queuePulses(anchor, reach, now);
      while (anchor.next < notes.length && notes[anchor.next].start < reach - EPSILON) {
        strike(notes[anchor.next], anchor.next, anchor, now);
        anchor.next++;
      }
      if (reach < end - EPSILON) break;
      const endTime = anchor.time + (end - anchor.position) / rate;
      if (!loop) {
        if (now - latency() >= endTime) finish();
        break;
      }
      anchors.push(makeAnchor(loop.start, endTime));
    }
    const current = anchorAt(now - 1);
    anchors = anchors.filter(a => a.time >= current.time);
    for (const item of queue) if (item.until < now - 1) queue.delete(item);
  }

  function finish() {
    halt();
    fresh = true;
    resting = duration;
    ended = true;
    onChange();
  }
  function halt() {
    playing = false;
    timer.clearInterval(interval);
    interval = null;
  }
  function silence() {
    const now = clock();
    cancelClicks(now);
    for (const item of queue) item.from > now ? item.voice.cancel() : item.voice.releaseAt(now);
    queue.clear();
  }

  function makeAnchor(position, time, next = firstFrom(position), includeStart = true) {
    const pulse = metronome ? nextPulse(score, position, includeStart) : null;
    return { time, position, rate, next, pulse };
  }

  /** Start a pass at a position, bringing back notes that should be ringing there. */
  function begin(position, time) {
    startTime = time;
    const anchor = makeAnchor(position, time);
    anchors = [anchor];
    // A key has one set of strings, so only its latest strike can still be ringing.
    const ringing = new Map();
    for (let i = 0; i < anchor.next; i++) {
      const note = notes[i];
      if (hands[note.hand] && soundEnd(note) > position + 0.05 * rate) ringing.set(note.midi, i);
    }
    for (const i of ringing.values()) {
      const note = notes[i];
      const until = time + (soundEnd(note) - position) / rate;
      queue.add({ note, index: i, from: time, until, anchor, voice: output.play(note, time, until, (position - note.start) / rate) });
    }
  }

  /** Apply a change of speed, loop, pedal or hands without losing the place. */
  function rebase(change) {
    if (!playing) { change(); return; }
    const now = clock();
    const position = positionAt(now);
    const before = anchorAt(now);
    cancelClicks(now);
    // Look again at everything still to come, including notes passed over while a hand was off.
    let next = Math.min(before.next, firstFrom(position + 0.0001));
    for (const item of queue) {
      if (item.from <= now + EPSILON) continue;
      item.voice.cancel();
      queue.delete(item);
      if (item.anchor === before) next = Math.min(next, item.index);
    }
    change();
    if (loop && position >= loop.end - EPSILON) {
      count = null;
      silence();
      begin(loop.start, now + LEAD);
    } else if (now + EPSILON < before.time) {
      // No score notes have sounded yet. Keep the elapsed fraction of a
      // count-in beat across speed changes, including the initial lead time.
      if (count) {
        const elapsed = (now - count.start) / count.period;
        count.next = Math.max(0, Math.floor(elapsed + EPSILON / count.period) + 1);
        count.period *= before.rate / rate;
        if (elapsed > 0) count.start = now - elapsed * count.period;
      }
      begin(position, count ? count.start + count.length * count.period : before.time);
    } else {
      // Earlier anchors stay, because what is heard now was queued a moment ago.
      const anchor = makeAnchor(position, now, next, false);
      const { time } = anchor;
      anchors = [...anchors.filter(a => a.time < time), anchor];
      for (const item of queue) {
        if (!hands[item.note.hand]) {
          item.voice.releaseAt(now);
          queue.delete(item);
        } else if (item.anchor === before) {
          item.anchor = anchor;
          item.until = Math.max(now, time + (soundEnd(item.note) - position) / rate);
          item.voice.releaseAt(item.until);
        }
      }
    }
    lastTick = now;
    fill();
  }

  /** What the listener hears right now, allowing for output delay. */
  const position = () => (playing ? positionAt(clock() - latency()) : resting);

  function beat() {
    if (!playing) return null;
    const heard = clock() - latency();
    if (count && heard < startTime - EPSILON) {
      const elapsed = Math.max(0, (heard - count.start) / count.period);
      const index = Math.floor(elapsed + EPSILON / count.period);
      return {
        counting: true, number: countNumber(count, index), total: count.total, measure: count.measure,
        bar: Math.min(count.bars, Math.floor(index / count.total) + 1),
        bars: count.bars, progress: Math.max(0, elapsed - index),
      };
    }
    const at = positionAt(heard);
    const pulse = pulseAt(score, at);
    if (!pulse) return null;
    const { number, total, measure, start, end } = pulse;
    return { counting: false, number, total, measure, bar: 0, bars: 0, progress: Math.max(0, (at - start) / (end - start)) };
  }

  return {
    position,
    /** @param {Score|{notes: ScoreNote[], duration: number}} source */
    load(source) {
      if (playing) halt();
      silence();
      ({ notes, duration } = source);
      score = 'measures' in source ? source : null;
      count = null; fresh = true; startTime = 0;
      loop = null; resting = 0; ended = false;
      onChange();
    },
    /** @param {{countIn?: number}} [options] Override once, e.g. to resume a scrub immediately. */
    play({ countIn: bars = fresh ? countIn : 0 } = {}) {
      if (playing || !(duration > 0)) return;
      silence();
      if (ended || resting >= duration - EPSILON) resting = 0;
      if (loop && resting >= loop.end - EPSILON) resting = loop.start;
      ended = false;
      playing = true;
      lastTick = clock();
      const first = lastTick + LEAD;
      count = countInFor(score, resting, first, rate, countBars(bars));
      begin(resting, count ? first + count.length * count.period : first);
      fill();
      interval = timer.setInterval(fill, TICK_MS);
      onChange();
    },
    pause() {
      if (!playing) return;
      // Stop where the listener is, not where the queue has got to.
      resting = position();
      fresh = clock() - latency() < startTime;
      halt();
      silence();
      onChange();
    },
    /** @param {number} to */
    seek(to) {
      const target = Math.max(0, Math.min(to, duration));
      ended = false;
      silence();
      fresh = true;
      count = null;
      if (!playing) { resting = target; onChange(); return; }
      begin(loop && target >= loop.end ? loop.start : Math.min(target, duration - 0.01), clock() + LEAD);
      lastTick = clock();
      fill();
    },
    /** @param {number} value */
    setRate(value) { rebase(() => { rate = value; }); },
    /** Count-in length applies to the next fresh start. The pulse can be toggled live.
     * @param {{enabled?: boolean, countIn?: number}} options */
    setMetronome(options) {
      if (options.countIn !== undefined) countIn = countBars(options.countIn);
      if (options.enabled !== undefined && metronome !== options.enabled) switchPulse(options.enabled);
    },
    /** @param {Loop|null} value */
    setLoop(value) { rebase(() => { loop = value && value.end - value.start > 0.05 ? value : null; }); },
    /** @param {boolean} value */
    setSustain(value) { rebase(() => { sustain = value; }); },
    /** @param {Partial<typeof hands>} value */
    setHands(value) { rebase(() => { hands = { ...hands, ...value }; }); },
    get playing() { return playing; },
    get beat() { return beat(); },
    get startTime() { return startTime; },
    get ended() { return ended; },
    get rate() { return rate; },
    get loop() { return loop; },
    get duration() { return duration; },
  };
}
