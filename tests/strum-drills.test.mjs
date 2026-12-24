import test from 'node:test';
import assert from 'node:assert/strict';
import { progressions, patterns, drill } from '../app/js/music/strum-drills.js';
import { lessons } from '../app/js/music/guitar.js';
import { createStrumRound } from '../app/js/engine/strum-round.js';
import { transitionTip } from '../app/js/music/guitar-changes.js';

test('every progression uses taught open shapes with a coached switch on each bar, including the return', () => {
  const names = new Set(lessons.map(l => l.chord));
  assert.deepEqual(new Set(progressions.map(p => p.chords.length)), new Set([3, 4]));
  assert.equal(new Set(progressions.map(p => p.id)).size, progressions.length);
  for (const progression of progressions) {
    for (const pattern of patterns) {
      const { bars, slots, steps } = drill(progression, pattern, 2);
      assert.deepEqual(bars, progression.chords.concat(progression.chords));
      for (const [index, chord] of bars.entries()) {
        assert.ok(names.has(chord));
        if (index) assert.ok(transitionTip(bars[index - 1], chord));
        const here = slots.slice(index * 8, index * 8 + 8);
        assert.equal(here.length, 8);
        assert.ok(here.every(s => s.chord === chord));
        assert.equal(here[0].beat, index * 4);
        assert.equal(here[0].contact, true);
        assert.ok(here.every((m, i) => m.stroke === (i % 2 ? 'up' : 'down')));
      }
      for (const mode of /** @type {const} */ (['tap', 'mic'])) {
        const round = createStrumRound(steps, 70, bars.length, mode);
        for (const move of steps) {
          const input = mode === 'mic' ? { chord: move.chord, stroke: move.stroke } : { stroke: move.stroke };
          assert.equal(round.strike(input, move.beat * 60 / 70), 'onTime');
        }
        assert.ok(round.complete);
        assert.equal(round.points, steps.length * 100);
        assert.deepEqual(round.score.notes, []);
      }
    }
  }
});

test('pattern changes keep time while leaving all air strokes ungraded', () => {
  const [group] = progressions;
  const targetCounts = { basic: 4, lift: 6, alternate: 8, skip: 6 };
  for (const pattern of patterns) {
    const { steps, bars, motion } = drill(group, pattern, 1);
    assert.equal(steps.length, targetCounts[pattern.id] * bars.length);
    assert.equal(steps.filter(s => s.stroke === 'up').length, motion.filter(m => m.contact && m.stroke === 'up').length * bars.length);
    if (pattern.id === 'skip') {
      assert.ok(motion[3].contact && !motion[4].contact && motion[5].contact);
      assert.ok(!steps.some(s => s.beat % 4 === 2));
    }
  }
  assert.throws(() => drill(group, patterns[0], 0), RangeError);
});
