import test from 'node:test';
import assert from 'node:assert/strict';
import { readSymbols } from '../app/js/music/printed-symbols.js';

// Minimal PDF.js operator lists, independent of any uploaded music or DOM.
const OPS = {
  save: 10, restore: 11, transform: 12, stroke: 20, fill: 22, endPath: 28, beginText: 31,
  setCharSpacing: 33, setHScale: 35, setFont: 37, setTextRenderingMode: 38, setTextRise: 39,
  moveText: 40, setLeadingMoveText: 41, setTextMatrix: 42, nextLine: 43, showText: 44,
  paintFormXObjectBegin: 74, paintFormXObjectEnd: 75, paintImageXObject: 85, constructPath: 91,
};
const glyph = unicode => ({ unicode, width: 1000 });
const text = value => [OPS.showText, [...value].map(glyph)];
const path = (data, paint = OPS.stroke, box = null) => [OPS.constructPath, paint, [new Float32Array(data)], box];

function read(...commands) {
  return readSymbols({
    fnArray: commands.map(([op]) => op),
    argsArray: commands.map(([, ...args]) => args),
  }, OPS, { transform: [1, 0, 0, -1, 0, 100] });
}

test('the viewport, graphics and text transforms preserve chord baselines and spacing', () => {
  const { glyphs } = read(
    [OPS.transform, 2, 0, 0, 2, 10, 5], [OPS.beginText], [OPS.setFont, 'music', 10],
    [OPS.setTextMatrix, new Float32Array([0.5, 0, 0, 1, 5, 15])],
    [OPS.setTextRise, 1], [OPS.setHScale, 50], [OPS.setCharSpacing, 1],
    [OPS.showText, [glyph('\uf0cf'), 300, glyph('\uf0aa')]],
    [OPS.moveText, 0, 2], text('\uf0cf'),
    [OPS.setLeadingMoveText, 4, -3], text('\uf0fa'), [OPS.nextLine], text('\uf0fa'),
  );
  assert.deepEqual(glyphs, [
    { x: 20, y: 63, kind: 'filled' }, { x: 24, y: 63, kind: 'dot' },
    { x: 20, y: 59, kind: 'filled' },
    { x: 24, y: 65, kind: 'half' }, { x: 24, y: 71, kind: 'half' },
  ]);
});

test('music symbols survive subset renumbering, unrelated text and invisible OCR do not', () => {
  const { glyphs } = read(
    [OPS.beginText], [OPS.setFont, 'music', 8],
    text('\uf026\uf03f\uf023\uf062\uf06e\uf034\uf06a\uf07b'),
    text('\ue0a2\ue0a3\ue0a4\ue1e7\ue4e5\ue4a0\ue52c\ue263'),
    text('𝄞𝄢♯♭♮𝅘𝅥'), [OPS.setTextRenderingMode, 3], text('\ue0a4'),
    [OPS.setTextRenderingMode, 0], [OPS.setFont, 'lyrics', 10],
    [OPS.showText, [{ ...glyph('A'), originalCharCode: 0xf0cf, fontChar: '\ue0a3' }]],
    text('piano'), text('flute'), text('3/4'), text('p'), text('f'),
  );
  assert.deepEqual(glyphs.map(g => g.kind), [
    'treble', 'bass', 'sharp', 'flat', 'natural', 'time', 'flag',
    'whole', 'half', 'filled', 'dot', 'rest', 'dynamic', 'unknown',
    'treble', 'bass', 'sharp', 'flat', 'natural', 'filled', 'dynamic', 'dynamic',
  ]);
});

test('staff and bar strokes share coordinates with symbols, and repeated edges form one tie', () => {
  const { lines, curves, glyphs } = read(
    [OPS.paintFormXObjectBegin, [2, 0, 0, 2, 1, 4]],
    path([0, 8, 6, 1, 28, 6, 1, 28, 15]), path([0, 8, 2, 1, 28, 2], OPS.endPath),
    [OPS.beginText], [OPS.setFont, 'music', 12], [OPS.moveText, 8, 6], text('\ue0a3'),
    [OPS.paintFormXObjectEnd],
    path([0, 36, 20, 2, 34, 23, 22, 23, 20, 20]),
    path([0, 20, 20, 2, 22, 23, 34, 23, 36, 20, 2, 34, 22, 22, 22, 20, 20, 4], OPS.fill),
  );
  assert.deepEqual(lines, [
    { x1: 17, y1: 84, x2: 57, y2: 84 }, { x1: 57, y1: 84, x2: 57, y2: 66 },
  ]);
  assert.deepEqual(glyphs, [{ x: 17, y: 84, kind: 'half' }]);
  assert.deepEqual(curves, [
    { x1: 20, y1: 80, x2: 36, y2: 80, cx1: 22, cy1: 77, cx2: 34, cy2: 77 },
  ]);
});

test('images and outlined lettering block unsupported inferences only within their bounds', () => {
  const { obscured, curves } = read(
    [OPS.save], [OPS.transform, 0, 6, -4, 0, 50, 20], [OPS.paintImageXObject], [OPS.restore],
    path([0, 1, 1, 2, 2, 3, 3, 4, 2, 2, 2, 6, 7, 5, 4, 4, 4, 1, 1, 1], OPS.fill, [1, 1, 6, 7]),
  );
  assert.deepEqual(curves, []);
  assert.deepEqual(obscured, [
    { left: 46, right: 50, top: 74, bottom: 80 },
    { left: 1, right: 6, top: 93, bottom: 99 },
  ]);
});

test('a page that exceeds the nesting limit cannot return partial symbols', () => {
  assert.throws(() => read(...Array(514).fill([OPS.save])), /too complex/);
});
