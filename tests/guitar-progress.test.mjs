import test from 'node:test';
import assert from 'node:assert/strict';
import {
  level, starsFor, unlocked, localDay, streak, focusFor, metrics, nextSpeed,
  rankedPairs, switches, trackChanges, validWorkout, workout, pairFor,
} from '../app/js/engine/guitar-progress.js';
import { patterns, progressions, drill } from '../app/js/music/strum-drills.js';
import { createStrumRound } from '../app/js/engine/strum-round.js';

test('a replay retains actual wrong chords, direction, extras and misses without mic measurements', () => {
  const { steps } = drill(progressions[0], patterns[0], 1);
  const game = createStrumRound(steps, 60, 3, 'mic');
  const hit = { chord: 'C', stroke: /** @type {const} */ ('up'), tones: [1, 2, 3] };
  game.strike(hit, .15);
  game.strike(hit, .52);
  game.strike({ chord: 'G', stroke: 'down' }, 1.86);
  game.advance(12);
  const [wrong, extra, missed, early] = game.replay;
  assert.deepEqual(wrong, { beat: 0, chord: 'G', stroke: 'down', heard: 'C', played: 'up', offset: 150, result: 'wrong' });
  assert.equal(extra.result, 'extra');
  assert.equal(extra.beat, .5);
  assert.equal(extra.offset, 20);
  assert.equal(missed.result, 'missed');
  assert.equal(missed.offset, null);
  assert.equal(early.offset, -140);
  assert.equal(early.result, 'early');
  assert.equal(game.replay.length, steps.length + 1);
});

test('adaptive suggestions retire old misses, compare each direction and ignore repeated bars', () => {
  const data = { pairs: {}, speeds: { 'C-D': 55 } };
  const chords = ['G', 'G', 'C', 'D', 'C'];
  const changes = switches(chords.map(chord => ({ chord })), ['missed', 'missed', 'onTime', 'wrong', 'onTime']);
  assert.equal(changes.length, 3);
  trackChanges(data.pairs, changes);
  assert.deepEqual(data.pairs, { 'G-C': '1', 'C-D': '0', 'D-C': '1' });
  assert.equal(focusFor(data).group, 'C-D');
  assert.equal(focusFor(data, 'D-C').bpm, 55);
  assert.equal(focusFor(data, 'invalid').group, 'C-D');
  assert.equal(pairFor('C-C'), undefined);
  assert.equal(nextSpeed(40, changes), 40);
  assert.equal(nextSpeed(55, changes), 50);
  const clean = Array(8).fill({ pair: 'C-D', hit: true });
  assert.equal(nextSpeed(55, clean), 60);
  assert.equal(nextSpeed(70, clean), 70);
  trackChanges(data.pairs, clean);
  assert.equal(data.pairs['C-D'], '11111111');
  assert.ok(rankedPairs(data.pairs).every(p => p.accuracy === 1));
});

test('practice days include yesterday until the current day ends and work across the new year', () => {
  const now = new Date(2027, 0, 1, 0, 1);
  assert.equal(localDay(now, -1), '2026-12-31');
  const days = ['2026-12-31', '2026-12-30', '2026-12-30', '2026-12-26'];
  assert.equal(streak(days, now), 2);
  assert.equal(streak([...days, '2027-01-01'], now), 3);
  assert.equal(streak(days, new Date(2027, 0, 2)), 0);
});

test('challenge unlocks require previous stars and dashboard uses total attempts and elapsed playing time', () => {
  assert.deepEqual([.69, .70, .84, .85, .94, .95].map(starsFor), [0, 1, 1, 2, 2, 3]);
  assert.equal(unlocked({}, 0), true);
  assert.equal(unlocked({ lift: 3 }, 2), false);
  assert.equal(unlocked({ pulse: 1, lift: 2 }, 2), true);
  assert.equal(level({ pulse: 1, lift: 2 }), 2);
  const runs = [
    { bpm: 65, clean: 10, total: 20, changes: 3, seconds: 40 },
    { bpm: 50, clean: 10, total: 10, changes: 2, seconds: 20 },
  ];
  assert.deepEqual(metrics(runs), { count: 2, best: 50, accuracy: 67, rate: '5.0' });
});

test('daily workout uses mic history and spans exactly ten minutes of playable bars at every pace', () => {
  for (const bpm of [40, 50, 60, 70]) {
    const data = { pairs: { 'C-D': '0100' }, speeds: { 'C-D': 45 }, runs: [
      { mode: 'tap', bpm: 70, pattern: 'alternate', clean: 40, total: 40, changes: 0, seconds: 30 },
      { mode: 'mic', bpm, pattern: 'basic', clean: 12, total: 12, changes: 2, seconds: 16 },
      { mode: 'mic', bpm, pattern: 'skip', clean: 12, total: 18, changes: 1, seconds: 16 },
    ] };
    const plan = workout(data, '2026-12-24');
    assert.ok(validWorkout(plan, plan.day));
    assert.ok(!validWorkout(plan, '2026-12-25'));
    assert.ok(!validWorkout({ ...plan, done: [1, 1] }, plan.day));
    assert.equal(plan.tasks[1].group, 'C-D');
    assert.equal(plan.tasks.at(-1).pattern, 'skip');
    assert.equal(plan.tasks.at(-1).bpm, bpm);
    let duration = 0;
    for (const task of plan.tasks) {
      const group = progressions.find(p => p.id === task.group) || { ...progressions[0], chords: pairFor(task.group) };
      const pattern = patterns.find(p => p.id === task.pattern);
      const { steps, bars } = drill(group, pattern, 1, task.bpm / 2);
      duration += createStrumRound(steps, task.bpm, bars.length, 'tap').score.duration;
    }
    assert.ok(Math.abs(duration - 600) < 1e-6);
  }
});
