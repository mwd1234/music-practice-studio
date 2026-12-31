// Two tabs of the installed app sharing one browser, with the local library
// going away and coming back. The real modules run against a stand-in page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { withAttempt } from '../app/js/history.js';
import { mergeGuitar, readGuitar } from '../app/js/guitar-progress.js';

const items = new Map(), listeners = [];
let tab, online = true, rounds = [], refuse, guitar = readGuitar({});
Object.assign(globalThis, {
  localStorage: {
    get length() { return items.size; }, key: i => [...items.keys()][i] ?? null,
    getItem: key => items.get(key) ?? null, removeItem: key => { items.delete(key); },
    setItem(key, value) {
      items.set(key, value);
      for (const listener of listeners) if (listener.tab !== tab) listener.handle({ key, newValue: value });
    },
  },
  location: { hostname: 'localhost', origin: 'http://localhost:8000', protocol: 'http:', pathname: '/' },
  document: { querySelector: q => q.includes('content="local"') ? {} : null, querySelectorAll: () => [] },
  window: { addEventListener(type, handle) { if (type === 'storage') listeners.push({ tab, handle }); } },
  indexedDB: { open() { throw new Error('unavailable'); } },
  async fetch(url, { method, body }) {
    if (!online) throw new TypeError('Failed to fetch');
    /** @type {object} */
    let data = { entries: [], removed: [] };
    if (url.endsWith('/guitar')) {
      if (method === 'POST') guitar = mergeGuitar(guitar, JSON.parse(body));
      data = { progress: guitar };
    } else if (url.includes('/history/')) {
      if (method === 'POST') {
        if (refuse?.(JSON.parse(body))) return { ok: false, status: 409, json: async () => ({ error: 'No.' }) };
        rounds = withAttempt(rounds, JSON.parse(body));
      }
      data = { history: rounds };
    }
    return { ok: true, status: 200, json: async () => structuredClone({ ok: true, ...data }) };
  },
});
const settle = () => new Promise(resolve => setTimeout(resolve, 15));

test('a round that could not be saved is saved the next time History opens', async () => {
  const { createPracticeLog } = await import('../app/js/practice-log.js');
  const log = createPracticeLog(), id = 'first-steps';
  /** @returns {Omit<import('../app/js/history.js').Attempt, 'id'|'at'>} */
  const data = bpm => ({ from: 0, to: 0, hand: 'both', mode: 'manual', bpm, hints: false, seconds: 30, total: 1, correct: 1,
    hardest: null, bars: [], rating: 'clean' });
  await log.refresh(id);
  online = false;
  log.record(id, data(60));
  log.record(id, data(61));
  await settle();
  assert.match(log.location(id), /only be kept in this tab/);
  online = true;
  refuse = round => round.bpm === 61;
  rounds = withAttempt(rounds, { ...data(90), id: 'local:1-1-1-1', at: 5 });
  await log.refresh(id);
  // One that still can't be saved stays listed here, beside everything that is saved.
  assert.deepEqual(rounds.map(r => r.bpm), [60, 90]);
  assert.deepEqual(log.recent(id).map(r => r.bpm).sort(), [60, 61, 90]);
  assert.match(log.location(id), /only be kept in this tab/);
  refuse = undefined;
  await log.refresh(id);
  assert.equal(rounds.length, 3);
  assert.equal(log.limited(id), false);
});

const open = async name => { tab = name; return import('../app/js/guitar-store.js?' + name); };

test('a second Guitar tab keeps what the first is waiting to save', async () => {
  const first = await open('first'), second = await open('second');
  online = false;
  tab = 'first';
  first.setGuitar('course', { lesson: 'open-strings', best: { 'open-strings': 95 }, strummed: [] });
  await settle();
  tab = 'second';
  second.setGuitar('strum-run:v1/g-c-d/basic/2/50/tap', 500);
  await settle();
  // Both tabs close while the library is still away.
  listeners.length = 0;
  online = true;
  const third = await open('third');
  assert.equal(third.getGuitar('course').best['open-strings'], 95);
  assert.equal(guitar.course.best['open-strings'], 95);
  assert.equal(guitar.scores['strum-run:v1/g-c-d/basic/2/50/tap'], 500);
});

test('new results replace older ones saved by a device whose clock runs fast', async () => {
  const history = speeds => ({ days: [], stars: {}, pairs: {}, speeds, daily: null, runs: [] });
  guitar = mergeGuitar(guitar, { history: { ...history({ 'C-D': 40 }), updated: { 'speeds/C-D': Date.now() + 3_600_000 } } });
  const store = await open('fourth');
  store.setGuitar('history', history({ 'C-D': 55 }));
  await settle();
  assert.equal(store.getGuitar('history').speeds['C-D'], 55);
  assert.equal(guitar.history.speeds['C-D'], 55);
});
