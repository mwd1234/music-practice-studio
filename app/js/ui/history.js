import { accountId } from '../account.js';
// Each square shows the latest pass in the selected hand filter. A player's
// rating covers a passage, so keep it distinct from measured note results.
import { $, html } from './dom.js';
import { createPractice } from '../engine/practice.js';
import { assistanceNames, assistanceSummary } from '../engine/assistance.js';

/** @typedef {import('../music/song.js').Score} Score
 * @typedef {import('../engine/practice.js').PracticeHand} Hand
 * @typedef {import('../history.js').Attempt} Attempt
 * @typedef {import('../history.js').BarResult} BarResult
 */
const hands = { both: 'Both hands', left: 'L · Left', right: 'R · Right' };
const modes = { learn: 'Learn', rhythm: 'Rhythm', manual: 'Self-rated' };
const marks = { clean: '✓', review: '↻', rated: '●', new: '', silent: '' };
const labels = { clean: 'Clean', review: 'Review', rated: 'Self-rated', new: 'Untried', silent: 'No new notes' };
const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function duration(seconds) {
  if (seconds < 60) return seconds + 's';
  const min = Math.floor(seconds / 60);
  if (min < 60) return min + 'm' + (seconds % 60 ? ' ' + seconds % 60 + 's' : '');
  return Math.floor(min / 60) + 'h ' + min % 60 + 'm';
}

/** @param {Score} score @param {Attempt} round */
function range(score, { from, to }) {
  if (!score.measures[to]) return 'Earlier version';
  const start = score.measures[from].number;
  return from === to ? 'Measure ' + start : 'Measures ' + start + '–' + score.measures[to].number;
}

/** @param {Attempt} round @param {BarResult} [bar] */
function result(round, bar) {
  if (round.mode === 'manual') return round.rating === 'clean' ? 'Felt clean' : 'Still tricky';
  const { correct, total } = bar ?? round;
  const wrong = bar?.wrong ?? round.bars.reduce((count, b) => count + b.wrong, 0);
  const grade = round.mode === 'rhythm' ? 'on time' : 'first try';
  const misses = wrong ? ' · ' + wrong + (wrong === 1 ? ' wrong key' : ' wrong keys') : '';
  return correct + '/' + total + ' ' + grade + misses;
}

/** @param {Attempt} round */
function settings(round) {
  const tempo = (round.mode === 'learn' ? 'Listen at ' : '') + round.bpm + ' BPM';
  const list = [hands[round.hand], tempo];
  if (round.assistance !== undefined) list.push('Fade hints · ' + assistanceNames[round.assistance]);
  else if (round.mode !== 'manual') list.push(round.hints ? 'Hints on' : 'Hints off');
  return list.join(' · ');
}

/** @param {Score} score @param {Attempt[]} rounds */
function measureHistory(score, rounds) {
  /** @type {Map<number, {round:Attempt, bar?:BarResult}>} */
  const latest = new Map();
  const best = new Map();
  const independent = new Map();
  for (const round of rounds) {
    // A rescan can shorten the piece. Keep older rounds in the log without
    // offering a practice target that no longer exists.
    if (!score.measures[round.to] || round.run?.single) continue;
    if (round.mode === 'manual') {
      for (let i = round.from; i <= round.to; i++) if (!latest.has(i)) latest.set(i, { round });
      continue;
    }
    for (const bar of round.bars) {
      const { measure } = bar;
      if (!latest.has(measure)) latest.set(measure, { round, bar });
      if (round.mode === 'rhythm' && !bar.wrong && bar.correct === bar.total &&
          round.hand === latest.get(measure).round.hand) {
        best.set(measure, Math.max(best.get(measure) ?? 0, round.bpm));
        if (round.assistance === 3) independent.set(measure, Math.max(independent.get(measure) ?? 0, round.bpm));
      }
    }
  }
  return { latest, best, independent };
}

/** @param {{practice:(bar:number,hand:Hand,bpm?:number)=>void, clear:()=>Promise<void>}} controls */
export function createHistory({ practice, clear }) {
  const dialog = $('historyDialog'), confirm = $('historyDeleteDialog');
  const map = $('historyMap'), filter = $('historyHand'), log = $('historyRounds');
  const start = $('historyPractice');
  const levels = html('table', { id: 'historyAssistance', hidden: true });
  $('historyRoundsTitle').before(levels);
  /** @type {Score} */
  let score;
  /** @type {Attempt[]} */
  let all = [], rounds = [];
  let selected = -1;

  function showAssistance() {
    const summary = assistanceSummary(rounds);
    levels.hidden = !summary.some(level => level.rounds);
    levels.replaceChildren();
    if (levels.hidden) return;
    levels.append(
      html('caption', {}, 'Fade hints'),
      html('thead', {}, html('tr', {}, ...['Level', 'Clean rounds', 'Best clean tempo'].map(label =>
        html('th', { scope: 'col' }, label)))),
      html('tbody', {}, ...summary.map(level => html('tr', {},
        html('th', { scope: 'row' }, level.name),
        html('td', {}, level.rounds ? level.clean + ' of ' + level.rounds : '—'),
        html('td', {}, level.best ? level.best + ' BPM' : '—')))));
  }

  function showMore() {
    const count = log.children.length;
    for (const round of rounds.slice(count, count + (count ? 10 : 5))) {
      const date = new Date(round.at);
      log.append(html('li', {},
        html('div', { className: 'historyLine' },
          html('strong', {}, (round.run ? 'Note Run' : modes[round.mode]) + ' · ' + range(score, round)),
          html('time', { dateTime: date.toISOString() }, timestamp.format(date))),
        html('div', { className: 'historyResult' }, result(round) + (round.run
          ? ' · ' + round.run.points + ' pts · Best streak ' + round.run.best + (round.run.single ? ' · Top notes only' : '') : '')),
        html('small', {}, settings(round) + (round.seconds ? ' · ' + duration(round.seconds) : ''))));
    }
    $('historyMore').hidden = log.children.length >= rounds.length;
  }

  function draw() {
    const choice = filter.value;
    rounds = all.filter(round => choice === 'all' || round.hand === choice);
    const seconds = rounds.reduce((sum, round) => sum + round.seconds, 0);
    const count = rounds.length;
    $('historySummary').textContent = count + (count === 1 ? ' completed round' : ' completed rounds')
      + (seconds ? ' · ' + duration(seconds) + ' active' : '');
    $('historyManage').hidden = !all.length;
    $('historyEmpty').hidden = !!count;
    $('historyEmpty').textContent = all.length ? 'No rounds for this hand yet.'
      : 'Finish a lesson, rhythm round or self-rated pass to see your progress here.';
    log.replaceChildren();
    showAssistance();
    showMore();

    const { latest, best, independent } = measureHistory(score, rounds);
    const notes = score.notes.filter(n => choice === 'all' || choice === 'both' || choice === n.hand);
    const available = new Set(notes.map(n => n.measure));
    const tried = [...available].filter(i => latest.has(i)).length;
    $('historyCoverage').textContent = tried + ' of ' + available.size + ' tried';
    $('historyRated').hidden = ![...latest.values()].some(entry => !entry.bar);
    $('historySilent').hidden = available.size === score.measures.length;

    function select(i) {
      const prev = map.children[selected];
      if (prev) { prev.tabIndex = -1; prev.setAttribute('aria-pressed', 'false'); }
      selected = i;
      const current = map.children[i];
      if (current) { current.tabIndex = 0; current.setAttribute('aria-pressed', 'true'); }
      const entry = latest.get(i);
      const hand = choice === 'all' ? entry?.round.hand ?? 'both' : choice;
      const detail = $('historyDetail');
      if (i === -1) {
        detail.textContent = 'No new notes for this hand. Choose another hand.';
        start.hidden = true;
        return;
      }
      const title = 'Measure ' + score.measures[i].number;
      detail.replaceChildren(html('strong', {}, title + ' · ' + hands[hand]));
      const line = text => detail.append(html('span', {}, text));
      if (entry) {
        const { round, bar } = entry;
        const source = bar ? assistanceNames[round.assistance] ?? modes[round.mode] : 'Your rating for ' + range(score, round).toLowerCase();
        line('Last · ' + source + ' · ' + result(round, bar));
        if (best.has(i)) line('Best clean rhythm · ' + best.get(i) + ' BPM');
        if (independent.has(i)) line('Best independent · ' + independent.get(i) + ' BPM');
      } else line('No practice recorded here yet.');
      start.hidden = false;
      const attempt = createPractice(score, { from: i, to: i, hand });
      start.disabled = !attempt.total || attempt.outOfRange;
      if (!attempt.total) line('No new notes for this hand. Try another hand.');
      else if (attempt.outOfRange) line('Some notes are outside the 88 piano keys. Try another hand.');
      start.setAttribute('aria-label', 'Practice ' + title.toLowerCase() + ' · ' + hands[hand]);
      start.onclick = () => { dialog.close(); practice(i, hand, entry?.round.bpm); };
    }

    map.replaceChildren(...score.measures.map(({ index, number }) => {
      const entry = latest.get(index);
      const disabled = !available.has(index);
      const state = disabled ? 'silent' : !entry ? 'new' : !entry.bar ? 'rated'
        : entry.bar.correct === entry.bar.total && !entry.bar.wrong ? 'clean' : 'review';
      const button = html('button', { disabled, tabIndex: -1, onclick: () => select(index) }, number);
      button.dataset.measure = String(index);
      button.dataset.state = state;
      button.dataset.mark = marks[state];
      button.setAttribute('aria-label', 'Measure ' + number + ' · ' + labels[state]);
      button.setAttribute('aria-pressed', 'false');
      return button;
    }));
    const focus = rounds[0]?.hardest ?? rounds[0]?.from;
    select(available.has(selected) ? selected : available.has(focus) ? focus : notes[0]?.measure ?? -1);
    const button = map.children[selected];
    map.scrollTop = button ? button.offsetTop - (map.clientHeight - button.offsetHeight) / 2 : 0;

    // Keep the entire map one tab stop, including on long scores.
    map.onkeydown = event => {
      const columns = getComputedStyle(map).gridTemplateColumns.split(' ').length;
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns, Home: 1, End: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      let index = event.key === 'Home' ? 0 : event.key === 'End' ? score.measures.length - 1 : selected + step;
      while (map.children[index]?.disabled) index += step;
      if (map.children[index]) { select(index); map.children[index].focus(); }
    };
  }

  filter.onchange = draw;
  $('historyMore').onclick = showMore;
  $('historyExport').onclick = () => {
    const { id, title } = score.song;
    const data = { format: 'piano-practice/history', version: 1, piece: { id, title }, attempts: all };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const link = html('a', { href: url, download: 'piano-practice-history.json' });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  $('historyClear').onclick = () => {
    $('historyDeleteDetails').textContent = (accountId ? 'Remove all rounds from your account on every device for “' : 'Remove all rounds for “') + score.song.title
      + '”, including every hand? Your music and corrections will stay intact. This cannot be undone.';
    $('historyError').hidden = true;
    confirm.showModal();
  };
  confirm.oncancel = event => { if ($('historyConfirm').disabled) event.preventDefault(); };
  confirm.addEventListener('click', event => {
    if ($('historyConfirm').disabled) { event.preventDefault(); event.stopPropagation(); }
  }, true);
  $('historyConfirm').onclick = async () => {
    $('historyConfirm').disabled = $('historyCancel').disabled = true;
    try {
      await clear();
      confirm.close();
      all = [];
      filter.value = 'all';
      draw();
      dialog.scrollTop = 0;
      filter.focus({ preventScroll: true });
    } catch (error) {
      $('historyError').textContent = error instanceof Error ? error.message : 'Could not clear practice history.';
      $('historyError').hidden = false;
    } finally { $('historyConfirm').disabled = $('historyCancel').disabled = false; }
  };

  /** @param {Score} piece @param {Attempt[]} attempts @param {string} location */
  function open(piece, attempts, location) {
    score = piece;
    all = attempts;
    selected = -1;
    filter.value = 'all';
    $('historyPiece').textContent = score.song.title;
    $('historyLocation').textContent = location;
    dialog.showModal();
    draw();
    dialog.scrollTop = 0;
  }
  return { open };
}
