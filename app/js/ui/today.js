import { $, html } from './dom.js';
import { calendarDay, retention } from '../engine/retention.js';
import { weaknesses } from '../engine/weakness.js';
import { playable } from '../engine/adaptive.js';
import { rangeName } from './guided.js';

/** @typedef {Parameters<typeof import('./learn.js').createLearning>[0]} Controls
 * @typedef {Awaited<ReturnType<Controls['repertoire']>>[number]} Entry
 * @typedef {import('../engine/retention.js').Review} Review
 * @typedef {import('../engine/weakness.js').Observation} Observation
 * @typedef {Entry & {rounds:import('../history.js').Attempt[], score?:import('../music/song.js').Score,
 * memory?:ReturnType<typeof retention>, failed?:boolean}} Piece */

const side = { left: 'L · Left hand', right: 'R · Right hand', both: 'L + R' };
function when(day) {
  const days = day - calendarDay();
  if (days < 0) return -days + (days === -1 ? ' day overdue' : ' days overdue');
  return days === 0 ? 'Due today' : days === 1 ? 'Tomorrow' : 'In ' + days + ' days';
}

/** @param {{player:Controls['player'], repertoire:Controls['repertoire'], notice:Controls['notice'],
 * prepare:Controls['prepare'], journal:ReturnType<typeof import('../practice-log.js').createPracticeLog>,
 * daily:ReturnType<typeof import('./daily.js').createDaily>, drill:(insight:Observation)=>void}} controls */
export function createToday({ player, repertoire, notice, prepare, journal, daily, drill }) {
  const dialog = $('coachDialog'), start = $('startToday'), button = $('openCoach');
  const status = $('coachNotice');
  let request = 0;

  // Work in small batches. Unplayed library items need no score parsing.
  async function collect() {
    const { score } = player();
    const entries = await repertoire();
    const now = Date.now();
    /** @type {Piece[]} */
    const items = [];
    for (let index = 0; index < entries.length; index += 3) {
      await Promise.all(entries.slice(index, index + 3).map(async entry => {
        await journal.refresh(entry.id);
        const rounds = journal.recent(entry.id);
        /** @type {Piece} */
        const piece = { ...entry, rounds };
        items.push(piece);
        if (entry.id !== score.song.id && !rounds.length) return;
        try {
          piece.score = await entry.inspect();
          piece.memory = retention(piece.score, rounds, now);
        } catch { piece.failed = true; }
      }));
    }
    const order = item => item.memory?.due[0]?.due ?? Infinity;
    return items.sort((a, b) => order(a) - order(b)
      || Number(b.id === score.song.id) - Number(a.id === score.song.id)
      || a.title.localeCompare(b.title));
  }

  /** @param {Piece} piece @param {() => void} action */
  async function select(piece, action) {
    if (dialog.hasAttribute('aria-busy')) return;
    dialog.setAttribute('aria-busy', 'true');
    try {
      const changing = player().score.song.id !== piece.id;
      await piece.choose();
      if (!dialog.open || player().score.song.id !== piece.id) return;
      dialog.close();
      if (changing) $('learnDialog').close();
      action();
    } catch {
      status.textContent = 'This piece could not be opened. Check Pieces and try again.';
      status.scrollIntoView({ block: 'nearest' });
    } finally { dialog.removeAttribute('aria-busy'); }
  }

  /** @param {Piece} piece */
  function row(piece) {
    const { memory, score } = piece;
    const next = memory?.next;
    const label = next ? 'Measure ' + score.measures[next.measure].number + ' · ' + side[next.hand] + ' · ' + when(next.due)
      : piece.failed ? 'Couldn’t open this score' : memory?.playable === 0 ? 'No playable measures'
      : piece.rounds.length ? 'Play a clean measure to schedule a review' : 'Start with a short passage';
    const meter = html('progress', { value: memory?.mastery ?? 0, max: 100 });
    meter.setAttribute('aria-label', 'Mastery of ' + piece.title);
    const scoreLabel = html('span', { className: 'coachPercent' }, piece.failed ? '—' : (memory?.mastery ?? 0) + '%');
    const line = html('div', { className: 'coachPieceLine' }, html('strong', {}, piece.title), scoreLabel);
    const due = memory?.due.length ?? 0;
    const action = html('button', { className: 'secondary', disabled: piece.failed || memory?.playable === 0 },
      due ? 'Review' + (due > 1 ? ' · ' + due : '') : 'Practice');
    action.setAttribute('aria-label', (due ? 'Review ' : 'Practice ') + piece.title);
    action.onclick = () => select(piece, () => daily.startNext(due ? next : undefined));
    const info = html('div', { className: 'coachPieceText' }, line, meter, html('small', {}, label));
    return html('div', { className: 'coachPiece' + (due ? ' due' : '') }, info, action);
  }

  /** @param {Observation} insight @param {Piece} piece */
  function card(insight, piece) {
    const { title, evidence, tip, hand } = insight;
    const target = rangeName(piece.score, insight) + ' · ' + side[hand];
    const action = html('button', { className: 'coachDrill primary' }, 'Practice · ' + target);
    action.onclick = () => select(piece, () => drill(insight));
    return html('section', { className: 'coachCard' }, html('h3', {}, title), html('p', {}, evidence + '.'),
      html('p', { className: 'coachTip' }, tip), html('strong', {}, piece.title), action);
  }

  /** @param {Piece[]} items */
  function render(items) {
    const insights = weaknesses(items.filter(p => p.score)).filter(w => {
      const piece = items.find(p => p.id === w.id);
      return piece && playable(piece.score, w, w.hand);
    });
    const advice = $('coachAdvice');
    advice.replaceChildren(...insights.slice(0, 3).map(w => card(w, items.find(p => p.id === w.id))));
    if (!insights.length) {
      const count = items.reduce((n,p) => n + p.rounds.filter(r => r.mode !== 'manual' && !r.run?.single).length, 0);
      advice.append(html('section', { className: 'coachCard' }, html('h3', {}, count < 2 ? 'Let’s get to know your playing' : 'No recurring difficulty yet'),
        html('p', {}, 'I look for repeated issues with jumps, chords, hands together and timing. Play at least two full rounds of the same passage to give me a comparison.'),
        html('p', { className: 'coachTip' }, 'Try each hand separately, then both together. Notice where you need extra time to find a key.')));
    }
    advice.append(html('small', { className: 'coachSource' }, 'Based on up to 24 recent measured rounds across your pieces. Mic results are estimates.'));
    const due = items.reduce((n, p) => n + (p.memory?.due.length ?? 0), 0);
    $('dueCount').textContent = due ? due + ' due' : 'Up to date';
    $('repertoire').replaceChildren(...items.map(row));
    status.textContent = items.some(i => i.failed || journal.limited(i.id) && !i.id.startsWith('session:'))
      ? 'Some history is unavailable. Showing the results on hand.' : '';
  }

  button.onclick = async () => {
    const ticket = ++request;
    $('repertoire').replaceChildren();
    $('coachAdvice').replaceChildren();
    $('dueCount').textContent = '';
    status.textContent = 'Checking your practice history…';
    dialog.showModal();
    dialog.scrollTop = 0;
    try {
      const items = await collect();
      if (dialog.open && ticket === request) render(items);
    } catch { status.textContent = 'Couldn’t read your practice history. Try reopening My coach.'; }
  };

  start.onclick = async () => {
    if (start.disabled) return;
    const original = player().score;
    start.disabled = true;
    start.setAttribute('aria-busy', 'true');
    prepare();
    try {
      const items = await collect();
      if (player().score !== original || document.querySelector('dialog[open]') || document.body.classList.contains('learning')) return;
      // Keep a started plan together, even if another piece has more
      // measures waiting than would fit in today's warm-up.
      const due = !daily.started && items.find(p => p.memory?.due.length && daily.hasReview(p.score));
      if (due) await due.choose();
      daily.startNext();
    } catch {
      notice('Couldn’t load a review. Open Learn to practice the current piece.');
    } finally {
      start.disabled = false;
      start.removeAttribute('aria-busy');
    }
  };
}
