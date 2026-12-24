import test from 'node:test';
import assert from 'node:assert/strict';
import { createCalibration, classifyStroke, validProfile } from '../app/js/input/guitar-calibration.js';

/** @param {'down'|'up'} direction */
function strum(direction, brightness = direction === 'down' ? -.4 : .5, gap = 16) {
  return { direction, gap, brightness, span: gap * 5, ratio: 1.2 };
}
const hit = evidence => ({ chord: 'Em', evidence });

test('only distinct Em strokes in the prompted direction advance calibration', () => {
  const set = createCalibration();
  const first = strum('down');
  assert.equal(set.accept({ chord: 'E', evidence: first }), 'chord');
  assert.equal(set.accept(hit(null)), 'unclear');
  assert.equal(set.accept(hit({ ...first, ratio: 1 })), 'unclear');
  assert.equal(set.accept(hit(strum('up'))), 'reversed');
  assert.equal(set.count, 0);
  assert.equal(set.accept(hit(first)), 'next');
  assert.equal(set.accept(hit(first)), 'reversed');
  assert.equal(set.count, 1);
  assert.equal(set.profile, null);
});

test('calibration retains only median string spacing and relative brightness per direction', () => {
  const set = createCalibration();
  for (const e of [strum('down'), strum('up'), strum('down', 1, 40), strum('up', -1, 6), strum('down')]) {
    assert.equal(set.accept(hit(e)), 'next');
    assert.equal(set.profile, null);
  }
  assert.equal(set.accept(hit(strum('up'))), 'done');
  assert.deepEqual(set.profile, { down: { gap: 16, brightness: -.4 }, up: { gap: 16, brightness: .5 } });
  set.accept(hit(strum('down')));
  assert.equal(set.count, 6);
  assert.ok(validProfile(JSON.parse(JSON.stringify(set.profile))));
});

test('unseparated training and invalid saved data cannot supply a profile', () => {
  const set = createCalibration();
  for (let i = 0; i < 3; i++) {
    set.accept(hit(strum('down', .1)));
    const result = set.accept(hit(strum('up', .11)));
    if (i === 2) assert.equal(result, 'similar');
  }
  assert.equal(set.profile, null);
  for (const down of [null, undefined, {}, { brightness: '0', gap: 18 }, { brightness: Infinity, gap: 15 },
    { brightness: -1, gap: 0 }, { brightness: 0, gap: 90 }]) {
    assert.equal(validProfile({ up: strum('up'), down }), false);
  }
  assert.equal(validProfile(null), false);
});

test('personal tone and spacing can resolve a close call, never reverse a clear stroke or grade a block chord', () => {
  const profile = { up: strum('up'), down: strum('down') };
  const close = { ...strum('up'), ratio: 1.03 };
  assert.equal(classifyStroke(close), null);
  assert.equal(classifyStroke(close, profile), 'up');
  assert.equal(classifyStroke(close, { up: strum('up', .9, 40), down: strum('down') }), null);
  assert.equal(classifyStroke(close, { up: strum('up', 1.6), down: strum('down', .4) }), null);
  assert.equal(classifyStroke({ ...close, brightness: 4 }, profile), null);
  assert.equal(classifyStroke({ ...close, ratio: 1.01 }, profile), null);
  assert.equal(classifyStroke({ ...close, span: 25 }, profile), null);
  assert.equal(classifyStroke(strum('down', .5), profile), 'down');
  assert.equal(classifyStroke(null, profile), null);
});
