// Settings remembered between visits, in this browser only. Storage can be missing, full
// or hold anything, so every value is checked on the way in and failures are ignored.

import { accountId } from './account.js';
import { accountKey } from './account-key.js';

const KEY = accountKey('piano-practice', accountId);
const VERSION = 1;

/** @type {{volume: number, metronome: boolean, countIn: number, clickVolume: number, names: boolean, sustain: boolean, fingering: boolean, fadeHints:boolean, left: boolean, right: boolean, song: string}} */
export const DEFAULTS = { volume: 76, metronome: false, countIn: 0, clickVolume: 65, names: true, sustain: true, fingering: true, fadeHints: false, left: true, right: true, song: 'first-steps' };

/**
 * @typedef {{from: number, to: number, hand: import('./engine/practice.js').PracticeHand, firstTry: number, total: number, hardest: number|null}} Round
 * @typedef {{bpm?: number, position?: number, hands?: {left: boolean, right: boolean}, loop?: {from: number, to: number}|null, round?: Round}} SongPrefs
 * Position in seconds at the written tempo. Loop in zero-based measures, inclusive
 */

/** @param {Pick<Storage, 'getItem'|'setItem'>|null} [storage] */
export function createPrefs(storage = safeStorage()) {
  let data = read() ?? { ...DEFAULTS, songs: {} };

  function read() {
    try {
      const saved = JSON.parse(storage?.getItem(KEY) ?? 'null');
      if (saved?.version !== VERSION) return null;
      const clean = { ...DEFAULTS, songs: typeof saved.songs === 'object' && saved.songs ? saved.songs : {} };
      for (const name of Object.keys(DEFAULTS)) if (typeof saved[name] === typeof DEFAULTS[name]) clean[name] = saved[name];
      if (!(clean.volume >= 0 && clean.volume <= 100)) clean.volume = DEFAULTS.volume;
      if (!(clean.clickVolume >= 0 && clean.clickVolume <= 100)) clean.clickVolume = DEFAULTS.clickVolume;
      if (![0, 1, 2].includes(clean.countIn)) clean.countIn = DEFAULTS.countIn;
      return clean;
    } catch { return null; }
  }
  let kept = true; // Whether the last change reached the browser
  /** Save one change on top of whatever other tabs have saved since this one opened.
   * @param {(saved: typeof data) => typeof data} change */
  function write(change) {
    const saved = kept && read();
    data = change(data);
    const next = saved ? change(saved) : data;
    const songs = Object.fromEntries(Object.entries(next.songs).filter(([id]) => !id.startsWith('session:')));
    data.songs = { ...data.songs, ...songs };
    try { storage?.setItem(KEY, JSON.stringify({ version: VERSION, ...next, songs })); kept = true; }
    catch { kept = false; /* Private mode or full. Carry on without. */ }
  }

  return {
    get: () => data,
    /** @param {Partial<typeof DEFAULTS>} changes */
    set(changes) { write(d => ({ ...d, ...changes })); },
    /** @param {string} id @param {{measures: number, duration: number}} limits @returns {SongPrefs} */
    song(id, { measures, duration }) {
      const { bpm, position, loop, round, hands } = data.songs[id] ?? {};
      /** @type {SongPrefs} */
      const clean = {};
      if (bpm >= 10 && bpm <= 400) clean.bpm = bpm;
      if (position >= 0 && position < duration) clean.position = position;
      const inRange = r => r && Number.isInteger(r.from) && Number.isInteger(r.to) && r.from >= 0 && r.from <= r.to && r.to < measures;
      if (typeof hands?.left === 'boolean' && typeof hands?.right === 'boolean' && (hands.left || hands.right)) {
        clean.hands = hands;
      }
      if (inRange(loop)) clean.loop = { from: loop.from, to: loop.to };
      if (inRange(round) && ['left', 'right', 'both'].includes(round.hand)
        && Number.isInteger(round.total) && round.total > 0 && Number.isInteger(round.firstTry) && round.firstTry >= 0 && round.firstTry <= round.total
        && (round.hardest === null || (Number.isInteger(round.hardest) && round.hardest >= round.from && round.hardest <= round.to))) {
        clean.round = round;
      }
      return clean;
    },
    /** @param {string} id @param {SongPrefs} changes */
    setSong(id, changes) { write(d => ({ ...d, songs: { ...d.songs, [id]: { ...d.songs[id], ...changes } } })); },
    /** @param {string} id */
    forget(id) { write(d => ({ ...d, songs: Object.fromEntries(Object.entries(d.songs).filter(([name]) => name !== id)) })); },
  };
}

function safeStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}
