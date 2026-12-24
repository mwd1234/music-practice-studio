import test from 'node:test';
import assert from 'node:assert/strict';
import { changeTargets, timedChanges, timedRound } from '../app/js/engine/guitar-time.js';
import { createRound } from '../app/js/engine/guitar.js';
import { lessons, guitarPitch } from '../app/js/music/guitar.js';

test('each correct strum earns one beat, and a ringing chord cannot fill later beats', () => {
  for (const lesson of lessons.filter(l => l.chord)) {
    const timed = timedRound(lesson, 100, true);
    const hit = { chord: lesson.chord };
    assert.equal(timed.score.steps.length, 4);
    for (let i = 0; i < 4; i++) assert.equal(timed.strike(hit, i * 0.6), 'onTime');
    assert.ok(timed.complete);
    assert.equal(timed.stats.onTime, 4);
    assert.equal(timed.bestStreak, 4);

    const retry = timedRound(lesson, 60, true);
    assert.equal(retry.strike(lesson.steps[0], 0), undefined);
    assert.equal(retry.strike({ chord: null }, 0), 'wrong');
    assert.equal(retry.index, 0);
    assert.equal(retry.strike(hit, 0.06), 'onTime');
    assert.equal(retry.strike(hit, 0.09), undefined);
    assert.equal(retry.advance(1.5), 'missed');
    assert.equal(retry.strike(hit, 1.8), 'early');
    assert.equal(retry.strike(hit, 3.15), 'late');
    assert.deepEqual(retry.results, ['corrected', 'missed', 'corrected', 'corrected']);
    assert.equal(retry.stats.wrong, 1);
  }
});

test('timed challenges follow the selected tempo, without adding targets in short bars', () => {
  for (const lesson of lessons) {
    const timed = timedRound(lesson, 80);
    assert.equal(timed.score.steps.length, lesson.steps.length);
    assert.equal(timed.strike(lesson.steps[0], -1), undefined);
    for (const [i, step] of lesson.steps.entries()) {
      assert.equal(timed.strike({ midi: guitarPitch(step.string, step.fret) }, i * .75), 'onTime');
    }
    assert.ok(timed.complete);
    assert.equal(timed.bestStreak, lesson.steps.length);
    assert.equal(timed.stats.onTime, lesson.steps.length);
  }
});

test('timed rounds check exact taps, handle late frames and keep early, late and missed separate', () => {
  const timed = timedRound(lessons[0], 60);
  assert.equal(timed.strike({ midi: 40 }, -.2), 'early');
  assert.equal(timed.strike({ string: 6, fret: 5 }, 1), 'wrong');
  assert.equal(timed.strike({ string: 5, fret: 0 }, 1.02), 'onTime');
  assert.equal(timed.streak, 0);
  assert.equal(timed.strike({ midi: 50 }, 2.2), 'late');
  assert.equal(timed.strike({ string: 2, fret: 0 }, 4), 'onTime');
  assert.equal(timed.advance(6), 'missed');
  assert.deepEqual(timed.results, ['corrected', 'corrected', 'corrected', 'missed', 'clean', 'missed']);
  assert.equal(timed.stats.wrong, 1);
  assert.equal(timed.stats.missed, 2);
  assert.equal(timed.index, 6);
  assert.ok(timed.complete);
});

test('slides ignore intermediate mic pitches in both modes, while taps and the final pitch still count', () => {
  const slides = lessons.find(l => l.id === 'slides');
  const timed = timedRound(slides, 60);
  const round = createRound(slides.steps);
  for (const [i, step] of slides.steps.entries()) {
    if (step.move) {
      assert.equal(round.strike({ midi: 58 }), 'ignored');
      assert.equal(timed.strike({ midi: 58 }, i - 0.1), undefined);
      assert.equal(round.index, i);
      assert.equal(timed.index, i);
    }
    const midi = guitarPitch(step.string, step.fret);
    assert.equal(round.strike({ midi }), 'correct');
    assert.equal(timed.strike({ midi }, i), 'onTime');
  }
  assert.equal(round.accuracy, 100);
  assert.equal(timed.stats.wrong, 0);
  const wrong = createRound(slides.steps);
  wrong.strike(slides.steps[0]);
  assert.equal(wrong.strike({ string: 3, fret: 3 }), 'wrong');
  assert.equal(wrong.strike({ midi: 60 }), 'wrong', 'went too far');
  assert.equal(wrong.index, 1);
});

const pair = lessons.filter(lesson => lesson.chord).slice(0, 2);

test('change previews and timed targets switch together for all three hold lengths', () => {
  const patterns = { 4: '0000111100001111', 2: '0011001100110011', 1: '0101010101010101' };
  for (const hold of [4, 2, 1]) {
    const targets = changeTargets(pair, hold);
    const timed = timedChanges(pair, 80, hold);
    assert.equal(targets.length, 16);
    assert.equal(timed.score.measures.length, 4);
    assert.ok(Math.abs(timed.score.duration - 12) < 1e-6);
    for (const [i, target] of targets.entries()) {
      assert.equal(target, pair[Number(patterns[hold][i])]);
      assert.deepEqual(timed.score.steps[i].notes.map(note => note.midi),
        target.steps.map(step => guitarPitch(step.string, step.fret)));
      assert.equal(timed.strike({ chord: target.chord }, i * .75), 'onTime');
    }
    assert.ok(timed.complete);
    assert.equal(timed.bestStreak, 16);
    assert.equal(timed.stats.onTime, 16);
    assert.equal(timed.strike({ chord: pair[0].chord }, 12), undefined);
  }
});

test('a partial strum or the previous shape cannot satisfy the new chord', () => {
  const timed = timedChanges(pair, 60, 1);
  const first = { chord: pair[0].chord }, second = { chord: pair[1].chord };
  assert.equal(timed.strike(first, -1), undefined);
  assert.equal(timed.strike(first, 0), 'onTime');
  assert.equal(timed.strike(first, .04), undefined);
  assert.equal(timed.strike(pair[1].steps[0], .96), undefined);
  assert.equal(timed.strike(first, .98), 'wrong');
  assert.equal(timed.strike({ chord: null }, 1), 'wrong');
  assert.equal(timed.index, 1);
  assert.equal(timed.streak, 0);
  assert.equal(timed.strike(second, 1.06), 'onTime');
  assert.deepEqual(timed.results, ['clean', 'corrected']);
  assert.equal(timed.stats.wrong, 2);
  assert.equal(timed.strike(first, 2), 'onTime');
  assert.equal(timed.streak, 1);
});

test('a delayed frame expires missed switches before checking the measured onset', () => {
  const timed = timedChanges(pair, 100, 2);
  const first = { chord: pair[0].chord }, second = { chord: pair[1].chord };
  assert.equal(timed.strike(second, 0), 'wrong');
  assert.equal(timed.strike(second, 1.25), 'onTime');
  assert.deepEqual(timed.results, ['missed', 'missed', 'clean']);
  assert.equal(timed.stats.averageMs, 50);
  assert.equal(timed.strike(first, 2.2), 'early');
  assert.equal(timed.strike(second, 3.8), 'late');
  assert.deepEqual(timed.results.slice(3), ['missed', 'corrected', 'missed', 'corrected']);
  assert.equal(timed.advance(10), 'missed');
  assert.equal(timed.index, 16);
  assert.equal(timed.stats.missed, 13);
  assert.equal(timed.stats.wrong, 1);
  assert.ok(timed.complete);
});

test('change drills require two different chord lessons and a supported hold', () => {
  for (const invalid of [[], [pair[0]], [pair[0], pair[0]], [pair[0], lessons[0]]]) {
    assert.throws(() => changeTargets(invalid, 2), RangeError);
  }
  for (const hold of [0, 3, 8]) assert.throws(() => timedChanges(pair, 60, hold), RangeError);
});
