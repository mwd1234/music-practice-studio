import test from 'node:test';
import assert from 'node:assert/strict';
import { createStrumRound } from '../app/js/engine/strum-round.js';
import { createTransport } from '../app/js/engine/transport.js';
import { compileSong } from '../app/js/music/song.js';

/** @typedef {import('../app/js/engine/strum-round.js').StrumStep} StrumStep */
/** @param {number} beat @returns {StrumStep} */
const step = beat => ({ beat, stroke: Number.isInteger(beat) ? 'down' : 'up', chord: 'G' });
const down = /** @type {const} */ ({ stroke: 'down' });
const up = /** @type {const} */ ({ stroke: 'up' });

test('silent drill scores opt in to rest-only compilation and schedule only the count-in and clicks', () => {
  const { score } = createStrumRound([step(0)], 80, 2, 'tap');
  assert.throws(() => compileSong(score.song), /no notes/);
  assert.deepEqual(score.notes, []);
  assert.deepEqual(score.steps, []);
  assert.ok(Math.abs(score.duration - 6) < 1e-6);
  const clicks = [];
  let now = 0, tick;
  const transport = createTransport({
    clock: () => now,
    timer: { setInterval: fn => { tick = fn; }, clearInterval: () => { tick = null; } },
    output: {
      play() { throw new Error('A strum target must never schedule a note'); },
      click(when, accent) { clicks.push({ when, accent }); return { cancel() {} }; },
    },
  });
  transport.load(score);
  transport.setMetronome({ enabled: true, countIn: 1 });
  transport.play();
  for (now = 0; now < 10; now += 0.05) tick?.();
  assert.equal(clicks.length, 12);
  for (const [i, click] of clicks.entries()) {
    assert.ok(Math.abs(click.when - (transport.startTime + (i - 4) * .75)) < 1e-6);
    assert.equal(click.accent, i % 4 === 0);
  }
  assert.ok(transport.ended);
});

test('tap mode accepts a slightly anticipated first stroke and scores the first direction only', () => {
  const round = createStrumRound([0, .5, 1, 1.5].map(step), 60, 1, 'tap');
  assert.equal(round.strike(down, -.11), undefined);
  assert.equal(round.strike({ chord: 'G', ...down }, 0), undefined);
  assert.equal(round.strike(down, -.1), 'onTime');
  assert.equal(round.strike(down, -.07), undefined);
  assert.equal(round.strike(down, .5), 'wrongWay');
  assert.equal(round.strike(up, .52), undefined);
  assert.equal(round.index, 2);
  assert.equal(round.streak, 0);
  assert.equal(round.strike(down, 1), 'onTime');
  assert.equal(round.strike(up, 1.5), 'onTime');
  assert.ok(round.complete);
  assert.equal(round.strike(up, 1.7), undefined);
  assert.deepEqual(round.results, ['onTime', 'wrongWay', 'onTime', 'onTime']);
  assert.equal(round.points, 300);
  assert.equal(round.bestStreak, 2);
});

test('a rest cannot advance the next stroke or preserve a streak', () => {
  const round = createStrumRound([0, 1, 2].map(step), 100, 1, 'tap');
  assert.equal(round.strike(down, 0), 'onTime');
  assert.equal(round.strike(up, .3), 'extra');
  assert.equal(round.index, 1);
  assert.equal(round.streak, 0);
  assert.equal(round.points, 60);
  assert.equal(round.strike(down, .48), 'early');
  assert.equal(round.strike(down, 1.32), 'late');
  assert.deepEqual(round.stats, { total: 3, onTime: 1, early: 1, late: 1, missed: 0, wrong: 0, wrongWay: 0, unclear: 0, extra: 1 });
  assert.equal(round.points, 140);
});

test('a delayed mic frame grades the measured onset, with one result per target at a change', () => {
  const steps = [step(3), step(3.5), { ...step(4), chord: 'C' }, { ...step(4.5), chord: 'C' }];
  const round = createStrumRound(steps, 75, 2, 'mic');
  assert.equal(round.strike({ chord: 'G', ...up }, -.05), undefined, 'no attack due at beat zero');
  assert.equal(round.strike(up, 2.8), undefined, 'taps cannot grade mic targets');
  assert.equal(round.index, 0);
  assert.equal(round.advance(3.09 - .45), 'missed');
  assert.equal(round.strike({ chord: 'G', ...up }, 3.09 - .29), 'onTime');
  assert.equal(round.strike({ chord: 'G', ...up }, 3.2), 'wrong');
  assert.equal(round.strike({ chord: null, stroke: null }, 3.6), 'wrong');
  assert.deepEqual(round.results, ['missed', 'onTime', 'wrong', 'wrong']);
  assert.ok(round.complete);
});

test('a reversed stroke on a change breaks the streak even with a perfect chord and timing', () => {
  const round = createStrumRound([step(3.5), { ...step(4), chord: 'C' }, { ...step(4.5), chord: 'C' }], 60, 2, 'mic');
  assert.equal(round.strike({ chord: 'G', ...up }, 3.5), 'onTime');
  assert.equal(round.strike({ chord: 'C', ...up }, 4), 'wrongWay');
  assert.equal(round.strike({ chord: 'C', ...down }, 4.02), undefined);
  assert.equal(round.streak, 0);
  assert.equal(round.strike({ chord: 'C', ...down }, 4.5), 'wrongWay');
  assert.equal(round.stats.wrongWay, 2);
  assert.equal(round.stats.wrong, 0);
  assert.equal(round.points, 100);
});

test('an unclear sweep earns only chord and timing credit, never a clean hit or a wrong direction', () => {
  const round = createStrumRound([0, .5, 1, 1.5, 2].map(step), 60, 1, 'mic');
  const ambiguous = { chord: 'G', stroke: null };
  assert.equal(round.strike({ chord: 'G', ...down }, 0), 'onTime');
  assert.equal(round.strike(ambiguous, .5), 'unclear');
  assert.equal(round.points, 160);
  assert.equal(round.streak, 1);
  assert.equal(round.strike(ambiguous, .85), 'unclear');
  assert.equal(round.streak, 0);
  assert.equal(round.strike(ambiguous, 1.65), 'unclear');
  assert.equal(round.strike({ chord: 'C', stroke: null }, 2), 'wrong');
  assert.equal(round.points, 200);
  assert.equal(round.stats.unclear, 3);
  assert.equal(round.stats.wrongWay, 0);
  assert.equal(round.stats.onTime, 1);
});

test('one late update can expire several targets without shifting the remaining windows', () => {
  const round = createStrumRound([0, .5, 1, 1.5, 2].map(step), 60, 1, 'tap');
  assert.equal(round.strike(up, NaN), undefined);
  assert.equal(round.advance(Infinity), undefined);
  assert.equal(round.strike(up, 1.5), 'onTime');
  assert.deepEqual(round.results, ['missed', 'missed', 'missed', 'onTime']);
  assert.equal(round.advance(2.3), 'missed');
  assert.equal(round.advance(3), undefined);
  assert.ok(round.complete);
  assert.equal(round.stats.missed, 4);
  round.results.pop();
  assert.equal(round.index, 5);
});

test('strum targets must be on the half-beat grid inside the drill', () => {
  for (const list of [[0, 0], [.5, 0], [4], [-.5], [.1]]) {
    assert.throws(() => createStrumRound(list.map(step), 80, 1, 'tap'), RangeError);
  }
  assert.throws(() => createStrumRound([step(0)], 0, 1, 'tap'), RangeError);
  assert.throws(() => createStrumRound([step(0)], 60, 0, 'mic'), RangeError);
});
