// Read the drawing instructions independently of the scanner. A PDF text
// extractor merges glyphs and loses the individual baselines inside chords.
// Only the public Unicode mapping is meaningful; fontChar and originalCharCode
// can be renumbered independently in every embedded font subset.

// SMuFL: https://www.w3.org/2021/03/smufl14/tables/noteheads.html
// and https://www.w3.org/2021/03/smufl14/tables/individual-notes.html
const SYMBOLS = new Map([
  [0xe0a2, 'whole'], [0xe0a3, 'half'], [0xe0a4, 'filled'], [0xe1e7, 'dot'],
  [0xe1d2, 'whole'], [0xe1d3, 'half'], [0xe1d4, 'half'],
  [0xe050, 'treble'], [0xe062, 'bass'], [0xe260, 'flat'], [0xe261, 'natural'], [0xe262, 'sharp'],
  [0x1d157, 'half'], [0x1d158, 'filled'], [0x1d15d, 'whole'], [0x1d15e, 'half'], [0x1d16d, 'dot'],
  [0x1d11e, 'treble'], [0x1d122, 'bass'], [0x266d, 'flat'], [0x266e, 'natural'], [0x266f, 'sharp'],
  // Opus and Opus Special encode symbols in the Windows private-use block.
  [0xf077, 'whole'], [0xf0fa, 'half'], [0xf0cf, 'filled'], [0xf0aa, 'dot'],
  [0xf026, 'treble'], [0xf03f, 'bass'], [0xf062, 'flat'], [0xf06e, 'natural'], [0xf023, 'sharp'],
  [0xf06a, 'flag'], [0xf04a, 'flag'], [0xf070, 'dynamic'], [0xf066, 'dynamic'],
]);

/** @param {number} code */
function kindOf(code) {
  if (!code || code === 0xfffd) return 'unknown';
  if (SYMBOLS.has(code)) return SYMBOLS.get(code);
  if ((code >= 0xe1d5 && code <= 0xe1e6) || (code >= 0x1d15f && code <= 0x1d164)) return 'filled';
  if ((code >= 0xe080 && code <= 0xe08b) || (code >= 0xf030 && code <= 0xf039)) return 'time';
  if ((code >= 0xe240 && code <= 0xe251) || (code >= 0x1d16e && code <= 0x1d172)) return 'flag';
  if ((code >= 0xe4e0 && code <= 0xe4f6) || (code >= 0x1d13a && code <= 0x1d142)) return 'rest';
  if ((code >= 0xe520 && code <= 0xe549) || (code >= 0x1d18c && code <= 0x1d193)) return 'dynamic';
  if (code === 0xf07b || code === 0xe000 || code === 0x1d114 || code === 0xf02d) return null; // brace, hyphen
  if ((code >= 0xe4a0 && code <= 0xe4bf) || (code >= 0x1d17b && code <= 0x1d182)) return null; // articulations
  if ((code >= 0xe000 && code <= 0xf8ff) || (code >= 0x1d100 && code <= 0x1d1ff)) return 'unknown';
  return null;
}

// PDF affine transforms are six numbers in column order. Keep the page
// viewport in the stack so paths and glyphs share top-left coordinates.
const IDENTITY = [1, 0, 0, 1, 0, 0];
function point(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}
function compose(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    ...point(a, b[4], b[5]),
  ];
}

/**
 * @typedef {{x:number, y:number, kind:string}} PrintedGlyph
 * @typedef {{x1:number, y1:number, x2:number, y2:number}} PrintedLine
 * @typedef {PrintedLine & {cx1:number, cy1:number, cx2:number, cy2:number}} PrintedCurve
 * @param {{fnArray: number[], argsArray: any[]}} ops Page.getOperatorList()
 * @param {Record<string, number>} OPS PDF.js operation codes
 * @param {{transform: number[]}} viewport Page.getViewport({ scale: 1 })
 */
export function readSymbols(ops, OPS, viewport) {
  /** @type {PrintedGlyph[]} */
  const glyphs = [];
  /** @type {PrintedLine[]} */
  const lines = [];
  /** @type {PrintedCurve[]} */
  const curves = [];
  /** @type {{left:number, top:number, right:number, bottom:number}[]} */
  const obscured = [];
  const arcs = new Set();
  const stack = [];
  let state = { matrix: viewport.transform, text: IDENTITY, x: 0, y: 0, lineX: 0,
    size: 0, scale: 1, rise: 0, leading: 0, charSpace: 0, wordSpace: 0, invisible: false };

  // Images and letters converted to outlines have no Unicode mapping.
  // The absence of a symbol here isn't evidence it's missing in print.
  function cover(bounds) {
    if (!bounds) {
      obscured.push({ left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity });
      return;
    }
    const [l, t, r, b] = bounds;
    const corners = [[l, t], [l, b], [r, t], [r, b]].map(([x, y]) => point(state.matrix, x, y));
    const xs = corners.map(([x]) => x), ys = corners.map(([, y]) => y);
    obscured.push({ left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) });
  }

  // PDF.js 6 emits compact draw opcodes inside constructPath. They are
  // distinct from OPS.moveTo etc. A tie can have a stroke and two edges
  // with exactly the same endpoints. Keep just one left-to-right arc.
  function path(data, bounds) {
    // After painting, PDF.js may replace the raw commands with a Path2D.
    if (!data?.length) return cover(bounds);
    const before = lines.length;
    function outline() {
      lines.length = before;
      cover(bounds);
    }
    let x = 0, y = 0, startX = 0, startY = 0;
    let i = 0, edges = 0;
    const next = () => point(state.matrix, data[i++], data[i++]);
    while (i < data.length) {
      const command = data[i++];
      if (command === 0) {
        edges = 0;
        [x, y] = next();
        startX = x;
        startY = y;
      } else if (command === 1 || command === 4) {
        // Rectangular bars, beams and staff rules use at most four
        // sides. Longer polygons can be flattened glyph outlines.
        if (++edges > 5) return outline();
        const [x2, y2] = command === 1 ? next() : [startX, startY];
        if (x !== x2 || y !== y2) lines.push({ x1: x, y1: y, x2, y2 });
        x = x2;
        y = y2;
      } else if (command === 2) {
        // A single tie outline has a move, two cubics and an optional
        // close. More complex curves could be the edges of a glyph.
        if (data.length > 18) return outline();
        const [a, b] = next(), [c, d] = next(), [x2, y2] = next();
        const curve = x < x2
          ? { x1: x, y1: y, x2, y2, cx1: a, cy1: b, cx2: c, cy2: d }
          : { x1: x2, y1: y2, x2: x, y2: y, cx1: c, cy1: d, cx2: a, cy2: b };
        const id = [curve.x1, curve.y1, curve.x2, curve.y2].join();
        if (!arcs.has(id)) { arcs.add(id); curves.push(curve); }
        x = x2;
        y = y2;
      } else return outline();
    }
  }

  function show(run) {
    const matrix = compose(state.matrix, state.text);
    // Some engravers print a dynamic as plain italic text.
    const dynamic = run.length <= 16 && /^(?:p{1,6}|f{1,6}|m[pf]|[rs]?ff?z?p{0,2}|pf)$/.test(
      run.map(g => g?.unicode).join('').trim());
    for (const g of run) {
      if (typeof g === 'number') { // TJ kerning adjustment
        state.x -= g * state.size * state.scale / 1000;
        continue;
      }
      const kind = dynamic && g.unicode?.trim() ? 'dynamic' : kindOf(g.unicode?.codePointAt(0));
      if (kind && state.size && !state.invisible) {
        const [x, y] = point(matrix, state.x, state.y + state.rise);
        if (Number.isFinite(x) && Number.isFinite(y)) glyphs.push({ x, y, kind });
      }
      const spacing = state.charSpace + (g.isSpace ? state.wordSpace : 0);
      state.x += ((g.width ?? 0) * state.size / 1000 + spacing) * state.scale;
    }
  }

  // Excessive or unsupported pages must fall back to review, never return
  // a truncated set of heads which could be mistaken for missing notes.
  let budget = 2_000_000;
  for (let i = 0; i < ops.fnArray.length; i++) {
    const args = ops.argsArray[i];
    const code = ops.fnArray[i];
    const length = code === OPS.constructPath ? args[1]?.[0]?.length ?? 0 : code === OPS.showText ? args[0].length : 0;
    budget -= length + 1;
    if (budget < 0 || length > 100000) {
      throw new Error('This page is too complex for a symbol check.');
    }
    switch (code) {
      case OPS.save:
      case OPS.paintFormXObjectBegin:
        stack.push({ ...state });
        if (code === OPS.paintFormXObjectBegin && args[0]) state.matrix = compose(state.matrix, args[0]);
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd: state = stack.pop() ?? state; break;
      case OPS.transform: state.matrix = compose(state.matrix, args); break;
      case OPS.constructPath:
        if (args[0] !== OPS.endPath) path(args[1]?.[0], args[2]);
        break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
      case OPS.paintSolidColorImageMask:
        cover([0, 0, 1, 1]);
        break;
      case OPS.paintImageMaskXObjectGroup:
      case OPS.paintInlineImageXObjectGroup:
      case OPS.paintImageXObjectRepeat:
      case OPS.paintImageMaskXObjectRepeat:
      case OPS.rawFillPath:
        cover(null);
        break;
      case OPS.beginText:
        state.text = IDENTITY;
        state.x = state.lineX = state.y = 0;
        break;
      case OPS.setTextMatrix:
        state.text = args[0];
        state.x = state.lineX = state.y = 0;
        break;
      case OPS.setFont: state.size = args[1]; break;
      case OPS.setLeading: state.leading = -args[0]; break;
      case OPS.setTextRise: state.rise = args[0]; break;
      case OPS.setHScale: state.scale = args[0] / 100; break;
      case OPS.setCharSpacing: state.charSpace = args[0]; break;
      case OPS.setWordSpacing: state.wordSpace = args[0]; break;
      case OPS.setTextRenderingMode: state.invisible = (args[0] & 3) === 3; break;
      case OPS.setLeadingMoveText:
      case OPS.moveText:
        if (code === OPS.setLeadingMoveText) state.leading = args[1];
        state.x = state.lineX += args[0];
        state.y += args[1];
        break;
      case OPS.nextLine:
        state.x = state.lineX;
        state.y += state.leading;
        break;
      case OPS.showText: show(args[0]); break;
    }
    if (stack.length > 512 || lines.length + glyphs.length + curves.length + obscured.length > 100000) {
      throw new Error('This page is too complex for a symbol check.');
    }
  }
  return { glyphs, lines, curves, obscured };
}
