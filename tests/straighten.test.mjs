import assert from 'node:assert/strict';
import test from 'node:test';
import { straighten } from '../app/js/music/straighten.js';
import { inspectPixels } from '../app/js/music/printed-pixels.js';

// Draw two ruled staves directly in the camera's coordinate system.
function camera(angle, { staves = 2, shadow = false, faint = false } = {}) {
  const width = 720, height = 450;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const cos = Math.cos(angle * Math.PI / 180), sin = Math.sin(angle * Math.PI / 180);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - (width - 1) / 2, dy = y - (height - 1) / 2;
      const col = cos * dx + sin * dy + (width - 1) / 2;
      const row = cos * dy - sin * dx + (height - 1) / 2;
      const staff = row < 220 ? 96 : 272;
      const rule = Math.round((row - staff) / 16);
      const line = (staff === 96 || staves === 2) && rule >= 0 && rule < 5 && Math.abs(staff + rule * 16 - row) <= 1;
      const bar = Math.abs(60 + 300 * Math.round((col - 60) / 300) - col) <= 1.3 && row > 95 && row < 337;
      const ink = staves && col >= 58 && col <= 662 && (line || bar);
      const light = shadow ? 0.35 + x * 0.6 / width : 1;
      const p = (y * width + x) * 4;
      data[p] = data[p + 1] = data[p + 2] = light * (ink ? faint ? 199 : 18 : 255);
    }
  }
  return { data, width, height };
}

test('straightening both signs of phone tilt restores measure boundaries under uneven light', () => {
  for (const angle of [-6, -1.5, 0.4, 3, 6]) {
    const input = camera(angle, { shadow: true });
    const copy = input.data.slice();
    const result = straighten(input);
    assert.deepEqual(input.data, copy, 'the original remains intact');
    assert.ok(Math.abs(result.angle - angle) < 0.05, String(result.angle));
    const bars = inspectPixels(result.image, 1);
    assert.equal(bars.length, 2);
    assert.ok(Math.abs(bars[0].left * input.width - 60) < 1);
    assert.ok(Math.abs(bars[0].right * input.width - 360) < 1);
    assert.ok(Math.abs(bars[1].right * input.width - 660) < 1);
  }
});

test('enhance faint paper contrast without rotating a straight scan', () => {
  for (const options of [{ shadow: true }, { faint: true }, { shadow: true, faint: true }]) {
    const input = camera(0, options);
    assert.equal(inspectPixels(input, 1).length, 0);
    const result = straighten(input);
    assert.equal(result.angle, 0);
    assert.equal(inspectPixels(result.image, 1).length, 2);
  }
});

test('a deskewed bar maps back to its sloping location on the original photo', () => {
  const input = camera(5);
  const { box } = straighten(input);
  const bounds = box({ left: 0.1, top: 0.3, right: 0.4, bottom: 0.7 });
  // Original top left corner is near (80.94, 110.24). Top right extends
  // furthest to the right. The opposite corners bound the bottom and left.
  assert.ok(Math.abs(bounds.left * input.width - 65.25) < 0.5);
  assert.ok(Math.abs(bounds.top * input.height - 110.24) < 0.5);
  assert.ok(Math.abs(bounds.right * input.width - 296.12) < 0.5);
  assert.ok(Math.abs(bounds.bottom * input.height - 308.38) < 0.5);
  assert.deepEqual(box({ left: 0, top: 0, right: 1, bottom: 1 }), { left: 0, top: 0, right: 1, bottom: 1 });
});

test('clean scans, blank pages, unpaired lines and unsupported images pass through untouched', () => {
  const base = camera(0);
  for (const image of [base, camera(3, { staves: 0 }), camera(-3, { staves: 1 }), camera(13),
    { ...base, width: 10_000 }, { ...base, data: base.data.subarray(4) }]) {
    const result = straighten(image);
    assert.ok(result.image === image);
    assert.equal(result.angle, 0);
    const bounds = { left: 0.1, top: 0.15, right: 0.6, bottom: 0.55 };
    assert.deepEqual(result.box(bounds), bounds);
  }
});
