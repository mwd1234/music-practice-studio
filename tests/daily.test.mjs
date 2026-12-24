import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileSong } from '../app/js/music/song.js';
import { dailyPlan } from '../app/js/engine/daily.js';
import { passage, playable } from '../app/js/engine/adaptive.js';

const score = compileSong(JSON.parse(readFileSync(new URL('../app/songs/first-steps.json', import.meta.url), 'utf8')));
const morning = new Date(2026, 2, 8, 9).getTime();
const previousNight = new Date(2026, 2, 7, 23, 59).getTime();
const nextDay = new Date(2026, 2, 9, 0, 1).getTime();
/** @param {Partial<import('../app/js/history.js').Attempt>} [overrides]
 * @returns {import('../app/js/history.js').Attempt} */
function round(overrides = {}) {
  const { from = 0, to = from, hardest = null } = overrides;
  const bars = Array.from({ length: to - from + 1 }, (_, i) => {
    const measure = i + from, wrong = Number(measure === hardest);
    return { measure, total: 3, correct: 3 - wrong, wrong };
  });
  const total = bars.length * 3;
  return { id: 'local:0-1-2-3', at: morning, from, to, hardest, bars, hand: 'right', mode: 'learn',
    total, correct: total - Number(hardest !== null), bpm: 50, hints: true, seconds: 12, ...overrides };
}

test('daily practice budgets give playable, progressively wider tasks on the same material', () => {
  for (const [minutes, count] of [[5, 3], [15, 4], [30, 5]]) {
    const { tasks } = dailyPlan(score, [], minutes, morning);
    assert.equal(tasks.length, count);
    assert.equal(tasks.reduce((n, t) => n + t.minutes, 0), minutes);
    assert.equal(tasks.at(-1).plan.mode, 'rhythm');
    assert.deepEqual(passage(tasks[0].plan), { from: 0, to: 0, hand: 'right' });
    for (const { plan } of tasks) {
      const target = passage(plan);
      assert.ok(playable(score, target, target.hand));
    }
    if (minutes === 30) assert.deepEqual(passage(tasks[3].plan), { from: 0, to: 3, hand: 'both' });
  }
});

test('the local date freezes the choice but new results still advance the checklist', () => {
  const miss = round({ at: previousNight, from: 4, hardest: 4, hand: 'left', mode: 'rhythm' });
  const warm = round({ from: 4, hand: 'left' });
  const today = dailyPlan(score, [warm, miss], 5, morning);
  assert.equal(today.reason, 'review');
  assert.deepEqual(passage(today.tasks[0].plan), { from: 4, to: 4, hand: 'left' });
  assert.equal(today.tasks[2].plan.bpm, 45);
  assert.equal(today.completed, 1);
  assert.equal(today.seconds, warm.seconds);
  const next = dailyPlan(score, [warm, miss], 5, nextDay);
  assert.equal(next.focus, 0);
  assert.equal(next.completed, 0);
  assert.equal(next.seconds, 0);
});

test('one pass earns one credit, misses and partial readings cannot finish the plan', () => {
  const plan = attempts => dailyPlan(score, attempts, 5, morning);
  const warm = round(), wrong = round({ hardest: 0 }), clean = round();
  const missed = round({ mode: 'rhythm', correct: 0, hardest: 0, bars: [{ measure: 0, total: 3, correct: 0, wrong: 0 }] });
  const single = round({ mode: 'rhythm', run: { points: 15, best: 1, single: true } });
  const unrelated = round({ hand: 'left', from: 3 });
  assert.equal(plan([unrelated, wrong, warm]).completed, 1);
  assert.equal(plan([single, missed, clean, warm]).completed, 2);
  assert.equal(plan([round({ mode: 'rhythm' }), clean, warm]).completed, 3);
  const phrase = dailyPlan(score, [round({ to: 1 })], 15, morning);
  assert.equal(phrase.completed, 1);
  assert.equal(phrase.tasks.find(t => t.count).goal, 'link');
});

test('a subsequent day can pick up the prior guide, but ignores stale measures and partial games', () => {
  const prior = { ...dailyPlan(score, [], 15).tasks[0].plan, focus: 1 };
  const held = round({ at: previousNight, plan: prior });
  assert.equal(dailyPlan(score, [held], 5, morning).reason, 'resume');
  assert.equal(dailyPlan(score, [held], 5, morning).focus, 1);
  const stale = round({ at: previousNight, from: 10, plan: prior });
  const game = round({ at: previousNight, from: 5, hardest: 5, run: { points: 5, best: 1, single: true } });
  assert.equal(dailyPlan(score, [game, stale], 5, morning).focus, 0);
});

test('skip rests and impractical hands, including the no-playable-material case', () => {
  const sparse = { ...score, notes: structuredClone(score.notes.filter(n => n.measure === 4)) };
  for (const n of sparse.notes) if (n.hand === 'right') n.midi = 109;
  const { tasks } = dailyPlan(sparse, [], 30, morning);
  assert.deepEqual(tasks.map(t => t.goal), ['warm', 'clean', 'time']);
  for (const task of tasks) assert.deepEqual(passage(task.plan), { from: 4, to: 4, hand: 'left' });
  sparse.notes = [];
  assert.equal(dailyPlan(sparse, [], 30, morning).tasks.length, 0);
});
