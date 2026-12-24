import { quizTopics } from './music/fifths.js';

// Append lessons and topics to preserve saved indices. A missing best is
// different from a completed set with zero correct answers.
export const fifthsLessonCount = 13;
// Playing the exercise and answering its knowledge check are independent.
// Keep only lesson indices for successful chord checks.
/** @typedef {{completed:number[], best:(number|null)[], played?:number[]}} FifthsProgress */
export class FifthsError extends Error {}

function validLessons(indices) {
  return Array.isArray(indices) && indices.length <= fifthsLessonCount && new Set(indices).size === indices.length
    && [...indices].every(n => Number.isInteger(n) && n >= 0 && n < fifthsLessonCount);
}

/** @param {number[]} a @param {number[]} b */
function union(a, b = []) {
  return [...new Set([...a, ...b])].sort((x, y) => x - y);
}

/** @returns {FifthsProgress} */
export function readFifths(data) {
  const { completed, best, played = [] } = data ?? {};
  if (!validLessons(completed) || !validLessons(played) || !Array.isArray(best)
    || Object.keys(data).some(key => !['completed', 'best', 'played'].includes(key))
    || best.length > quizTopics.length || best.some(n => n !== null && (!Number.isInteger(n) || n < 0 || n > 5))) {
    throw new FifthsError('Invalid circle of fifths progress.');
  }
  return {
    completed: union(completed),
    best: quizTopics.map((_, i) => best[i] ?? null),
    ...(played.length ? { played: union(played) } : {}),
  };
}

/** @param {FifthsProgress} a @param {FifthsProgress} b @returns {FifthsProgress} */
export function mergeFifths(a, b) {
  const played = union(a.played ?? [], b.played);
  return {
    completed: union(a.completed, b.completed),
    best: quizTopics.map((_, i) => {
      const high = Math.max(a.best[i] ?? -1, b.best[i] ?? -1);
      return high < 0 ? null : high;
    }),
    ...(played.length ? { played } : {}),
  };
}
