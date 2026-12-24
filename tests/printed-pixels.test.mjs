import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectPixels } from '../app/js/music/printed-pixels.js';

// Small raster scores drawn independently of the PDF and MusicXML readers.
// Coordinates are in staff spaces, with two measures per system.
function sheet(space, systems = 1) {
  const width = 40 * space, height = 24 * space * systems;
  const data = new Uint8ClampedArray(4 * width * height).fill(255);
  const black = (x, y) => {
    const start = 4 * (y * width + x);
    data.fill(0, start, start + 3);
  };
  function staff(bottom) {
    for (let line = bottom - 4; line <= bottom; line++) {
      for (let x = 2 * space; x <= 38 * space; x++) black(x, line * space);
    }
  }
  function system(n) {
    staff(n * 24 + 8);
    staff(n * 24 + 18);
    for (const bar of [2, 20, 38, 38.5]) {
      for (let y = (n * 24 + 4) * space; y <= (n * 24 + 18) * space; y++) black(bar * space, y);
    }
  }
  function note(bottom, column, step, { hollow = false, down = false, stem = true } = {}) {
    const cx = column * space, cy = (bottom - step / 2) * space;
    for (let y = cy - space; y <= cy + space; y++) {
      for (let x = cx - space; x <= cx + space; x++) {
        const dx = (x - cx) / space, dy = (y - cy) / space;
        if (((dx + 0.35 * dy) / 0.6) ** 2 + (dy / 0.5) ** 2 > 1) continue;
        if (hollow && ((dx + 0.9 * dy) / 0.37) ** 2 + (dy / 0.21) ** 2 < 1) continue;
        black(x, y);
      }
    }
    if (!stem) return;
    const direction = down ? 1 : -1;
    const x = Math.round(cx - direction * space * 0.57);
    for (let i = 0; i < space * 3.5; i++) black(x, cy + direction * i);
  }
  return { image: { width, height, data }, staff, system, note, black };
}

test('read both staves with up and down stems, repeated positions, a chord and a half note', () => {
  for (const space of [12, 20]) {
    const { image, system, note } = sheet(space);
    system(0);
    note(8, 8, 1);
    note(8, 12, 1);
    note(8, 16, 7, { down: true });
    note(18, 8, 0);
    note(18, 8, 2);
    note(8, 24, -1);
    note(18, 25, 5, { hollow: true, down: true });
    const bars = inspectPixels(image, 3);
    assert.deepEqual(bars.map(b => [b.upper, b.lower]), [
      [[1, 1, 7], [0, 2]], [[-1], [5]],
    ]);
  }
});

test('systems keep their page order, double bars merge and unreadable staves stay unknown', () => {
  const { image, system, note } = sheet(16, 2);
  system(0);
  system(1);
  note(24 + 18, 28, 3);
  const bars = inspectPixels(image, 5);
  assert.equal(bars.length, 4);
  assert.deepEqual(bars[0], { page: 5, left: 2/40, top: 0, right: 20/40, bottom: 22/48, upper: null, lower: null });
  assert.deepEqual(bars[3], { page: 5, left: 20/40, top: 24/48, right: 38/40, bottom: 46/48, upper: null, lower: [3] });
});

test('a head midway between the staves counts once in the hand its stem points toward', () => {
  const { image, system, note } = sheet(16);
  system(0);
  note(8, 10, -6);
  note(18, 24, 14, { down: true });
  const bars = inspectPixels(image, 1);
  assert.deepEqual(bars.map(b => [b.upper, b.lower]), [[[-6], null], [null, [14]]]);
});

test('optional image evidence keeps chord order, center, fill and accidental clearance', () => {
  const space = 16;
  const { image, black, system, note } = sheet(space);
  system(0);
  note(8, 8, 1);
  note(8, 8, 3);
  note(8, 12, 2, { hollow: true });
  note(8, 16, 6, { down: true });
  note(18, 12, 4, { down: true, hollow: true });
  // A vertical stroke in the accidental area must block automatic edits.
  for (let y = 4 * space; y < 6 * space; y++) black(14.5 * space, y);
  const [first, second] = inspectPixels(image, 1, true);
  const { upper, lower } = first.evidence;
  assert.equal(first.evidence.space, space);
  assert.equal(first.evidence.first, true);
  assert.equal(second.evidence.first, false);
  assert.equal(second.evidence.upper, null);
  assert.deepEqual(upper.map(c => c.steps), [[1, 3], [2], [6]]);
  assert.deepEqual(upper.map(c => c.open), [false, true, false]);
  assert.deepEqual(upper.map(c => c.clear), [true, true, false]);
  assert.ok(upper.every((c, i) => Math.abs(c.x - (8 + 4 * i) * space) < 2));
  assert.ok(upper.every(c => c.confidence >= 0.75 && c.confidence <= 1));
  assert.ok(lower[0].open && Math.abs(lower[0].x - upper[1].x) < 2);
});

test('read adjacent notes sharing one stem and withhold ambiguous note lengths', () => {
  const space = 16;
  const { image, system, note } = sheet(space);
  system(0);
  const offset = Math.round(1.14 * space) / space;
  note(8, 8, 3);
  note(8, 8 + offset, 4, { stem: false });
  note(18, 12, 6, { down: true, hollow: true });
  note(18, 12 - offset, 5, { stem: false, hollow: true });
  note(8, 24, 2, { hollow: true });
  note(8, 24, 4);
  const [a, b] = inspectPixels(image, 1, true);
  assert.deepEqual(a.evidence.upper.map(c => c.steps), [[3, 4]]);
  assert.deepEqual(a.evidence.lower.map(c => c.steps), [[5, 6]]);
  assert.equal(a.evidence.upper[0].open, false);
  assert.equal(a.evidence.lower[0].open, true);
  assert.equal(b.evidence.upper[0].open, null);
  assert.ok(b.evidence.upper[0].confidence < 0.75);
});

test('only a single, isolated beam attached to both filled notes qualifies as a pair', () => {
  for (const kind of ['up', 'down', 'plain', 'long', 'double', 'partial', 'broken', 'hollow', 'detached']) {
    const space = 16;
    const { image, black, note, system } = sheet(space);
    system(0);
    const down = kind === 'down', direction = down ? 1 : -1;
    note(8, 8, down ? 8 : 0, { down, hollow: kind === 'hollow' });
    note(8, 12, down ? 6 : 2, { down });
    const start = Math.round((8 - direction * 0.57) * space);
    const end = start + space * (kind === 'long' ? 6 : 4);
    for (let x = start; x <= end; x++) {
      if (kind === 'plain' || (kind === 'broken' && x === start + space)) continue;
      const cy = Math.round((down ? 7.5 : 4.5) * space + direction * (x - start) / 4);
      for (let dy = -3; dy <= 3; dy++) {
        black(x, cy + dy - (kind === 'detached' ? space : 0));
        if (kind === 'double' || (kind === 'partial' && x < start + space * 2)) black(x, cy + dy + space * 0.75);
      }
    }
    const chords = inspectPixels(image, 1, true)[0].evidence.upper;
    assert.equal(chords.length, 2, kind);
    assert.equal(Boolean(chords[0].beamToNext), kind === 'up' || kind === 'down', kind);
    assert.equal(chords[1].beamToNext, undefined);
  }
});

test('skip unpaired staves, missing barlines and invalid image data', () => {
  const { image, staff } = sheet(16);
  staff(8);
  assert.deepEqual(inspectPixels(image, 1), []);
  staff(18);
  assert.deepEqual(inspectPixels(image, 1), []);
  assert.deepEqual(inspectPixels({ ...image, width: 10000 }, 1), []);
  assert.deepEqual(inspectPixels({ ...image, data: image.data.subarray(4) }, 1), []);
});
