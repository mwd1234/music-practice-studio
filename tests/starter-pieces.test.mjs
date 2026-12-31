import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createPractice } from '../app/js/engine/practice.js';
import { createRhythm } from '../app/js/engine/rhythm.js';
import { compileSong } from '../app/js/music/song.js';
import { layoutScore } from '../app/js/notation/layout.js';
import { DEFAULTS } from '../app/js/prefs.js';
import catalogue from '../app/songs/index.json' with { type: 'json' };

const load = file => compileSong(JSON.parse(readFileSync(new URL('../app/' + file, import.meta.url), 'utf8')));

test('each starter opens the right score with named practice sections covering every measure', () => {
  assert.equal(catalogue[0].id, DEFAULTS.song);
  assert.deepEqual(catalogue.filter(piece => piece.beginner).map(piece => piece.id), ['first-steps']);
  const lengths = {
    'first-steps': 8, 'ode-to-joy': 8, twinkle: 24, 'minuet-in-g': 16, 'fur-elise': 45,
    'fur-elise-full': 126, 'prelude-in-c': 35, 'gymnopedie-no-1': 78,
    'the-entertainer': 20, 'the-entertainer-full': 152,
  };
  assert.deepEqual(catalogue.map(entry => entry.id), Object.keys(lengths));
  for (const { id, file, title, composer } of catalogue) {
    const { song, measures } = load(file);
    assert.deepEqual([song.id, song.title, song.composer], [id, title, composer]);
    assert.equal(measures.length, lengths[id], id);
    let next = 1;
    for (const section of song.sections) {
      assert.equal(section.from, next, id);
      assert.ok(section.name.trim() && section.to >= section.from, id);
      next = section.to + 1;
    }
    assert.equal(next, measures.length + 1, id);
  }
});

test('starter notation and practice work through the final attack with each available hand and both together', () => {
  for (const { id, file } of catalogue) {
    const score = load(file);
    const layout = layoutScore(score, 62);
    for (const step of score.steps) assert.ok(Number.isFinite(layout.xAt(step.tick)), id);
    for (const hand of /** @type {const} */ (['both', 'left', 'right'])) {
      if (hand !== 'both' && !score.notes.some(n => n.hand === hand)) continue;
      const keys = createPractice(score, { hand });
      const timed = createRhythm(score, { hand });
      for (const step of score.steps) {
        const targets = step.notes.filter(n => hand === 'both' || hand === n.hand);
        for (const key of new Set(targets.map(n => n.midi))) {
          keys.press(key);
          timed.press(key, step.start);
        }
      }
      assert.ok(keys.total > 0 && keys.done && !keys.outOfRange, id);
      assert.equal(keys.firstTry, keys.total, id);
      assert.equal(timed.finish().onTime, keys.total, id);
    }
  }
});

test('both full editions preserve the opening learned in the shorter score', () => {
  for (const id of ['fur-elise', 'the-entertainer']) {
    const excerpt = load('songs/' + id + '.json');
    const full = load('songs/' + id + '-full.json');
    // The shorter score closes the phrase instead of leading into the next section.
    const lastBar = excerpt.measures.at(-1).tick;
    const opening = score => score.notes.filter(note => note.tick < lastBar)
      .map(note => [note.hand, note.midi, note.tick, note.endTick]);
    assert.deepEqual(opening(full), opening(excerpt), id);
  }
});
