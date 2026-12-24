// What to keep in view. Pure functions, shared by the score and the keyboard.

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

/** Where the playhead sits while music scrolls past it, as a share of the width. */
export const PLAYHEAD = 0.34;
const LOOP_MARGIN = 28;

/**
 * Scroll offset that puts `x` at the playhead. A loop that fits on screen stays still, so
 * repeats do not move the page.
 * @param {{x: number, viewport: number, content: number, loop?: {from: number, to: number}|null}} view
 */
export function scrollTarget({ x, viewport, content, loop }) {
  const furthest = Math.max(0, content - viewport);
  let target = x - viewport * PLAYHEAD;
  if (loop && x >= loop.from - 1 && x <= loop.to + 1) {
    const room = viewport - (loop.to - loop.from);
    target = room >= LOOP_MARGIN * 2
      ? loop.from - Math.min(room / 2, viewport * PLAYHEAD)
      : clamp(target, loop.from - LOOP_MARGIN, loop.to + LOOP_MARGIN - viewport);
  }
  return clamp(target, 0, furthest);
}

/**
 * For readers who prefer reduced motion: turn the page only when the playhead nears the edge.
 * @param {{x: number, viewport: number, content: number, current: number}} view
 */
export function pageTarget({ x, viewport, content, current }) {
  const inside = x >= current + viewport * 0.04 && x <= current + viewport * 0.88;
  return inside ? current : clamp(x - viewport * 0.12, 0, Math.max(0, content - viewport));
}

/**
 * Divide the measures into runs whose notes all fit on the visible keys, so the keyboard
 * moves as rarely as possible.
 * @param {({low: number, high: number}|null)[]} ranges White-key positions used by each measure
 * @param {number} fit     White keys visible at once
 * @param {number} count   White keys in all
 * @returns {number[]}     Leftmost white key for each measure
 */
export function keyWindows(ranges, fit, count) {
  /** @type {{low: number, high: number, measures: number[]}[]} */
  const runs = [];
  ranges.forEach((range, measure) => {
    const run = runs.at(-1);
    if (!range) { run ? run.measures.push(measure) : runs.push({ low: Infinity, high: -Infinity, measures: [measure] }); return; }
    const low = Math.min(run?.low ?? Infinity, range.low), high = Math.max(run?.high ?? -Infinity, range.high);
    if (run && high - low < fit) { run.low = low; run.high = high; run.measures.push(measure); } else runs.push({ ...range, measures: [measure] });
  });
  const windows = [];
  for (const run of runs) {
    const middle = run.low === Infinity ? count / 2 : (run.low + run.high + 1) / 2;
    const left = clamp(Math.round(middle - fit / 2), 0, Math.max(0, count - fit));
    for (const measure of run.measures) windows[measure] = left;
  }
  return windows;
}
