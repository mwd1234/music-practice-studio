import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileSong } from '../app/js/music/song.js';
import { createPractice } from '../app/js/engine/practice.js';
import { calendarDay, retention } from '../app/js/engine/retention.js';
import { dailyPlan } from '../app/js/engine/daily.js';
import { passage } from '../app/js/engine/adaptive.js';

const score = compileSong(JSON.parse(readFileSync(new URL('../app/songs/first-steps.json', import.meta.url), 'utf8')));
const time = (offset, hour = 10) => new Date(2026, 2, 7 + offset, hour).getTime();
const day = n => calendarDay(time(n));
/** @typedef {import('../app/js/history.js').Attempt} Attempt */
/** @param {number} d @param {Partial<Attempt>} [changes] @returns {Attempt} */
function played(d, changes = {}) {
  const { from = 0, to = from, hand = 'right', hardest = null } = changes;
  const bars = createPractice(score, { from, to, hand }).bars.map(({ measure, total }) => {
    const wrong = Number(measure === hardest);
    return { measure, total, correct: total - wrong, wrong };
  });
  const total = bars.reduce((n, b) => n + b.total, 0);
  return { id: 'local:0-1-2-' + d, at: time(d), from, to, hand, mode: 'learn', total,
    correct: total - Number(hardest !== null), hardest, bars, bpm: 55, seconds: 15,
    hints: false, review: true, ...changes };
}

test('recall uses local days, never promotes twice on a day and repeats the final interval', () => {
  const rounds = [played(0, { review: undefined, hints: true, at: time(0, 23) })];
  assert.equal(retention(score, rounds, time(1, 0)).due.length, 1);
  for (const [date, stage, delay] of [[1, 2, 3], [4, 3, 7], [11, 4, 14], [25, 5, 14], [39, 5, 14]]) {
    rounds.unshift(played(date));
    rounds.unshift(played(date, { at: time(date, 15) }));
    const result = retention(score, rounds, time(date, 16));
    assert.equal(result.next.stage, stage);
    assert.equal(result.next.due, day(date + delay));
    assert.equal(result.due.length, 0);
    assert.equal(result.mastery, Math.floor(100 * stage / (5 * score.measures.length)));
  }
});

test('an overdue check starts from the actual practice day and help cannot prove recall', () => {
  const initial = played(0);
  const independent = played(3, { mode: 'rhythm', review: undefined, assistance: 3 });
  const rounds = [independent, initial];
  const due = retention(score, rounds, time(3)).next;
  assert.equal(due.due, day(6));
  for (const assisted of [played(6, { hints: true }), played(6, { review: undefined })]) {
    const { next } = retention(score, [played(6, { at: time(6, 11) }), assisted, ...rounds], time(6, 12));
    assert.equal(next.stage, 2);
    assert.equal(next.due, day(7));
  }
  const missed = played(6, { hardest: 0 });
  assert.equal(retention(score, [missed], time(6)).scheduled.length, 0);
  const result = retention(score, [missed, ...rounds], time(6));
  assert.equal(result.next.stage, 0);
  assert.equal(result.next.due, day(7));
  assert.equal(retention(score, [played(7), missed, ...rounds], time(7)).next.stage, 1);
});

test('keep hands separate until a clean combined pass and never schedule rests or partial rounds', () => {
  const single = played(0, { from: 4 });
  const both = played(1, { from: 4, hand: 'both' });
  const initial = retention(score, [single], time(1));
  const combined = retention(score, [both, single], time(2));
  assert.equal(combined.scheduled.length, 1);
  assert.equal(combined.next.hand, 'both');
  assert.ok(combined.mastery > initial.mastery);
  assert.equal(retention(score, [played(0, { hand: 'both' })], time(1)).next.hand, 'right');
  const invalid = [played(0, { hand: 'left' }), played(0, { mode: 'manual' }), played(2),
    played(0, { run: { single: true, points: 10, best: 1 } }),
    played(0, { bars: [{ measure: 0, total: 1, correct: 1, wrong: 0 }] })];
  assert.deepEqual(retention(score, invalid, time(1)).scheduled, []);
});

test('memory checks fit each daily budget, stay in place and earn just one credit', () => {
  const first = played(0, { to: 3, hand: 'both', review: undefined });
  for (const [minutes, limit] of [[5, 1], [15, 2], [30, 4]]) {
    const plan = rounds => dailyPlan(score, rounds, minutes, time(1));
    const yesterday = plan([first]);
    assert.equal(yesterday.tasks.filter(t => t.goal === 'recall').length, limit);
    assert.equal(yesterday.tasks.reduce((n, t) => n + t.minutes, 0), minutes);
    const checked = plan([played(1), first]);
    assert.deepEqual(checked.tasks.map(t => t.plan), yesterday.tasks.map(t => t.plan));
    assert.equal(checked.tasks[0].count, 1);
    assert.equal(checked.completed, 1);
    assert.equal(plan([played(1, { review: undefined }), first]).tasks[0].count, 0);
  }
});

test('the daily focus targets repeated problems, and a new day can retire them', () => {
  const earlier = [played(0, { hardest: 0 }), played(0, { hardest: 0 })];
  const result = dailyPlan(score, earlier, 15, time(1));
  assert.equal(result.reason, 'coach');
  assert.equal(result.insight.kind, 'right');
  const target = passage(result.tasks.find(t => t.goal === 'clean').plan);
  assert.deepEqual(target, { from: 0, to: 0, hand: 'right' });
  const resolved = [played(1), played(1), ...earlier];
  assert.equal(dailyPlan(score, resolved, 15, time(1)).reason, 'coach');
  assert.notEqual(dailyPlan(score, resolved, 15, time(2)).reason, 'coach');
});
