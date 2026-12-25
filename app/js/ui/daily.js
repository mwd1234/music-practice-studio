import { $, html } from './dom.js';
import { accountId } from '../account.js';
import { accountKey } from '../account-key.js';
import { passage } from '../engine/adaptive.js';
import { dailyPlan, reviewTask } from '../engine/daily.js';
import { calendarDay, retention } from '../engine/retention.js';
import { rangeName } from './guided.js';

const durationKey = accountKey('piano-practice:daily-minutes', accountId);
const names = { recall: 'Memory check', warm: 'Warm up', clean: 'Find every key', link: 'Link the measures',
  both: 'Use both hands', phrase: 'Play the phrase', time: 'Keep the beat' };
const hands = { right: 'R · Right', left: 'L · Left', both: 'L + R' };
const calendar = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' });

/** @param {import('../engine/daily.js').Activity} task */
function cue({ goal, target, count, plan }) {
  const repeats = target - count === 1 ? 'once' : 'twice';
  return {
    recall: 'Try once from the staff before listening. Key hints are off. Turn them on if you need a reminder.',
    warm: 'Listen once, then play through at your pace. Take as long as you need to find each key.',
    clean: 'Play this passage ' + repeats + ' without a wrong key. Slow down before a tricky change.',
    link: 'Play through ' + repeats + '. Look ahead to the first note of each new measure.',
    both: 'Play through once with both hands. You can build each chord one key at a time.',
    phrase: 'Play the longer phrase once. Keep a steady pulse as you cross each bar line.',
    time: 'Count along at ' + plan.bpm + ' BPM. Land at least one step on time ' +
      (target - count === 1 ? 'in a rhythm round.' : 'in each of two rhythm rounds.'),
  }[goal];
}

/** @param {{player:()=>{score:import('../music/song.js').Score},
 * journal:ReturnType<typeof import('../practice-log.js').createPracticeLog>,
 * run:(plan:import('../history.js').Plan)=>void}} controls */
export function createDaily({ player, journal, run }) {
  const dialog = $('dailyDialog'), launch = $('dailyStart');
  const lengths = [...$('dailyLength').children];
  let minutes = 15, advice = '';
  /** @type {import('../engine/daily.js').Activity} */
  let activity;
  try {
    const stored = Number(localStorage.getItem(durationKey));
    if (lengths.some(b => +b.value === stored)) minutes = stored;
  } catch { /* Time choices still work in private browsing. */ }

  function current(score = player().score) {
    return dailyPlan(score, journal.recent(score.song.id), minutes);
  }
  function summary({ completed, tasks } = current()) {
    return !completed ? '' : completed === tasks.length ? '✓' : completed + '/' + tasks.length;
  }

  function start(next) {
    if (!next) {
      render();
      if (!dialog.open) dialog.showModal();
      return;
    }
    dialog.close();
    $('rhythmResult').close();
    activity = next;
    run(next.plan);
  }

  function render() {
    const { score } = player(), id = score.song.id;
    const date = new Date();
    const day = current(), { tasks, reason, focus, completed } = day;
    const elapsed = Math.round(day.seconds / 60);
    $('dailyDate').textContent = calendar.format(date) + (elapsed ? ' · ~' + elapsed + ' min played' : '');
    $('dailyPiece').textContent = score.song.title;
    $('dailyCount').textContent = summary(day);
    for (const b of lengths) b.setAttribute('aria-pressed', String(+b.value === minutes));
    $('dailyNotice').hidden = !journal.limited(id);
    $('dailyNotice').textContent = journal.location(id);

    const bar = score.measures[focus]?.number;
    const next = tasks.find(t => t.count < t.target);
    $('dailyWhy').textContent = tasks.length ? {
      coach: day.insight?.title + ' · Focus on measure ' + bar + '.',
      start: 'Get to know the opening notes in measure ' + bar + '.',
      resume: 'Pick up your guided practice at measure ' + bar + '.',
      review: 'Measure ' + bar + ' needed extra tries. Give it another pass today.',
      new: 'Take on a new part of this piece at measure ' + bar + '.',
      revisit: 'It’s been a while since measure ' + bar + '. Bring it back today.',
    }[reason] : 'No playable measures in the piano’s range. Choose another piece.';
    $('dailyInsight').hidden = !day.insight;
    $('dailyInsight').textContent = day.insight ? day.insight.evidence + '. ' + day.insight.tip : '';
    $('dailyProgress').parentElement.hidden = !tasks.length;
    $('dailyProgress').textContent = completed + ' of ' + tasks.length + ' complete';
    $('dailySteps').replaceChildren(...tasks.map((t, index) => {
      const { hand } = passage(t.plan);
      const done = t.count === t.target;
      const marker = html('b', {}, done ? '✓' : String(index + 1));
      marker.setAttribute('aria-label', done ? 'Complete' : 'Step ' + (index + 1));
      const info = html('span', { className: 'dailyStep' },
        html('strong', {}, names[t.goal] + (t.target > 1 && !done ? ' · ' + t.count + '/' + t.target : '')),
        html('span', {}, rangeName(score, passage(t.plan)), ' · ', html('em', { className: hand }, hands[hand])));
      const row = html('li', { className: done ? 'done' : '' }, marker, info, html('small', {}, t.minutes + ' min'));
      if (t === next) row.setAttribute('aria-current', 'step');
      return row;
    }));
    $('dailyCue').hidden = !tasks.length;
    $('dailyCue').textContent = next ? cue(next) : 'Plan complete. Come back tomorrow for a fresh set based on today’s playing.';
    launch.textContent = next ? (next.count ? 'Continue' : 'Start') + ' · ' + names[next.goal]
      : $('learnDialog').open ? 'Back to Learn' : $('resultDialog').open || $('rhythmResult').open ? 'Back to results' : 'Done';
    launch.onclick = () => {
      if (date.toDateString() !== new Date().toDateString()) { render(); return; }
      dialog.close();
      if (!next) return;
      start(next);
    };
  }
  for (const b of lengths) b.onclick = () => {
    minutes = +b.value;
    try { localStorage.setItem(durationKey, String(minutes)); } catch { /* This tab only. */ }
    render();
  };

  async function open(event) {
    const { score } = player(), button = event.currentTarget;
    button.disabled = true;
    try {
      await journal.refresh(score.song.id);
      if (!button.closest('dialog').open || player().score !== score) return;
      render();
      dialog.showModal();
      dialog.scrollTop = 0;
    } finally { button.disabled = false; }
  }
  $('dailyLesson').onclick = $('dailyRhythm').onclick = open;
  $('dailyNext').onclick = () => start(current().tasks.find(t => t.count < t.target));

  return {
    open, summary,
    get started() { return current().tasks.some(t => t.count > 0); },
    hasReview(score) { return current(score).tasks.some(t => t.goal === 'recall' && !t.count); },
    /** @param {import('../engine/retention.js').Review} [review] */
    startNext(review) {
      const next = review ? reviewTask(player().score, review)
        : current().tasks.find(t => t.count < t.target);
      start(next);
    },
    get active() { return !!activity; },
    get recall() { return activity?.goal === 'recall'; },
    get step() { return activity ? names[activity.goal] : ''; },
    nextLabel() { return advice; },
    recorded(mode) {
      if (mode === 'manual') return;
      const button = $(mode === 'rhythm' ? 'dailyRhythm' : 'dailyLesson');
      button.hidden = !activity;
      $('dailyNext').hidden = true;
      if (!activity) return;
      const { completed, tasks } = current();
      const next = tasks.find(t => t.count < t.target);
      if (mode === 'learn' && next) {
        const target = rangeName(player().score, passage(next.plan));
        $('dailyNext').textContent = 'Next · ' + names[next.goal] + ' · ' + target;
        $('dailyNext').hidden = false;
      }
      button.textContent = completed === tasks.length ? '✓ Daily plan complete'
        : 'Daily plan · ' + completed + ' of ' + tasks.length + ' complete →';
      if (activity.goal === 'recall' && mode === 'learn') {
        const { score } = player();
        const rounds = journal.recent(score.song.id);
        const check = retention(score, rounds).scheduled.find(item =>
          item.measure === activity.plan.focus && item.hand === activity.plan.startHand);
        const days = check ? check.due - calendarDay() : 0;
        const later = days > 1 ? 'in ' + days + ' days' : 'tomorrow';
        advice = (rounds[0]?.hardest !== null ? 'Give this spot another try with hints.'
          : rounds[0]?.hints ? 'You finished with help.' : 'You played it from the score.') +
          (check ? ' Next check ' + later + '.' : '');
        return;
      }
      if (!next) {
        advice = 'You finished today’s plan. Tomorrow’s practice will build on these rounds.';
        return;
      }
      const { score } = player();
      const latest = journal.recent(score.song.id)[0];
      const range = rangeName(score, passage(next.plan)).replace(/^M/, 'm');
      const hand = next.plan.startHand;
      const times = next.target - next.count === 1 ? 'once' : 'twice';
      advice = {
        recall: 'Try ' + range + ' without hints before warming up.',
        warm: 'Warm up with your ' + hand + ' hand in ' + range + '.',
        clean: 'Play ' + range + ' ' + times + ' without a wrong key. You can go as slowly as you like.',
        link: 'Connect ' + range + ' with your ' + hand + ' hand. Look ahead to each change.',
        both: 'Use both hands through ' + range + '. Add chord notes one key at a time if needed.',
        phrase: 'Play all of ' + range + ' with a steady pulse.',
        time: latest?.run?.single ? 'Choose all the notes to count a rhythm round toward your daily plan.'
          : 'Keep the beat in ' + range + '. Aim for one step on time in each rhythm round.',
      }[next.goal];
    },
    leave() { activity = undefined; },
  };
}
