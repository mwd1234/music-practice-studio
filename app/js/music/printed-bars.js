// Distances inside a system are in staff spaces. Coordinates for navigating
// the original are fractions of its page, independent of zoom or pixel density.

/** @typedef {import('./printed-symbols.js').PrintedGlyph} Glyph
 * @typedef {import('./printed-symbols.js').PrintedCurve} Curve
 * @typedef {{left:number,top:number,right:number,bottom:number}} Box
 * @typedef {{page:number, box:Box, space:number, upper:number, lower:number,
 *   first:boolean, glyphs:Glyph[], curves:Curve[], obscured:boolean}} PrintedBar
 */

export const isHead = g => ['filled', 'half', 'whole'].includes(g.kind);

// A full grand staff is two matching groups of five evenly spaced lines.
function staves(lines, width) {
  const long = lines.filter(l => Math.abs(l.y1 - l.y2) < 0.2 && Math.abs(l.x1 - l.x2) >= width * 0.28)
    .sort((a, b) => a.y1 - b.y1);
  const rows = [];
  for (const l of long) {
    if (rows.at(-1)?.y + 0.5 > l.y1) continue;
    rows.push({ y: l.y1, left: Math.min(l.x1, l.x2), right: Math.max(l.x1, l.x2) });
  }
  const groups = [];
  for (let i = 0; i + 4 < rows.length; i++) {
    const { y, left, right } = rows[i];
    const space = (rows[i + 4].y - y) / 4;
    if (space < 1 || space > width / 18) continue;
    if (rows.slice(i, i + 5).some((r, j) => Math.abs(r.y - y - j * space) > space * 0.09 ||
      Math.abs(r.left - left) > space || Math.abs(r.right - right) > space)) continue;
    groups.push({ top: y, bottom: y + space * 4, space, left, right });
    i += 4;
  }
  return groups;
}

/**
 * @param {ReturnType<typeof import('./printed-symbols.js').readSymbols> & {obscured?:Box[]}} marks
 * @param {{width:number,height:number}} viewport
 * @param {number} page
 * @returns {PrintedBar[]}
 */
export function splitSystems({ glyphs, lines, curves, obscured = [] }, { width, height }, page) {
  if (!glyphs.some(isHead)) return [];
  const staffs = staves(lines, width);
  if (!staffs.length || staffs.length % 2 || staffs.length > 80) return [];
  const bars = [];
  let total = 0;
  for (let i = 0; i < staffs.length; i += 2) {
    const upper = staffs[i], lower = staffs[i + 1];
    const { left, right, space } = upper;
    if (Math.abs(lower.space / space - 1) > 0.04 || Math.abs(left - lower.left) > space ||
      Math.abs(right - lower.right) > space || lower.top - upper.bottom < 2 * space) return [];
    const top = Math.max(0, upper.top - 4 * space, ((staffs[i - 1]?.bottom ?? -Infinity) + upper.top) / 2);
    const bottom = Math.min(height, lower.bottom + 4 * space, (lower.bottom + (staffs[i + 2]?.top ?? Infinity)) / 2);
    const system = glyphs.filter(g => g.y >= top && g.y < bottom && g.x >= left - 0.1 * space && g.x < right);
    // Ignore stems, and merge the two strokes of a double barline.
    const x = lines.filter(l => Math.abs(l.x1 - l.x2) < space * 0.08 && l.x1 > left && l.x1 < right &&
      Math.abs(Math.min(l.y1, l.y2) - upper.top) < space * 0.4 &&
      Math.abs(Math.max(l.y1, l.y2) - lower.bottom) < space * 0.4)
      .map(l => l.x1).sort((a, b) => a - b);
    const edges = [left];
    for (const at of x) if (at - edges.at(-1) > space * 1.4 && right - at > space * 1.4) edges.push(at);
    edges.push(right);
    if (edges.length > 100 || system.length > 5000) return [];
    for (let j = 0; j + 1 < edges.length; j++) {
      const a = edges[j], b = edges[j + 1];
      const items = system.filter(g => g.x >= a && g.x < b);
      // A courtesy key change can be printed beyond the last double bar.
      if (j && j === edges.length - 2 && b - a < space * 4 &&
        items.every(g => ['flat', 'sharp', 'natural', 'time'].includes(g.kind))) continue;
      total += items.filter(isHead).length;
      bars.push({
        page, space, first: j === 0, upper: upper.bottom, lower: lower.bottom,
        box: { left: a / width, right: b / width, top: top / height, bottom: bottom / height },
        glyphs: items,
        curves: curves.filter(c => c.x2 >= a && c.x1 < b && c.y1 >= top && c.y1 < bottom),
        obscured: obscured.some(o => o.left < b && o.right > a && o.top < bottom && o.bottom > top),
      });
    }
  }
  // An unassigned head can mean we have missed a whole system.
  return total === glyphs.filter(isHead).length ? bars : [];
}
