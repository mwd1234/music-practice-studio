import { getGuitar } from './guitar-store.js';
import { $, html } from './ui/dom.js';
import { diagram } from './ui/guitar-changes.js';
import { icon } from './ui/guitar-board.js';
import { lessons } from './music/guitar.js';
import { patterns, progressions } from './music/strum-drills.js';
import { historyData, today } from './guitar-history.js';
import {
  challenges, focusFor, level, localDay, metrics, pairFor, rankedPairs, starCount, streak, unlocked,
} from './engine/guitar-progress.js';

const heading = text => html('h2', {}, text);
const label = text => html('small', {}, text);
const patternName = id => patterns.find(p => p.id === id).title;
const symbols = group => pairFor(group) || progressions.find(p => p.id === group).chords;
const challengeLink = task => '../strum/?challenge=' + task.id;
const dailyLink = i => '../strum/?daily=' + (i + 1);
const focusLink = group => '../strum/?focus=' + group;

function feature(category, title, detail, call, href) {
  $('eyebrow').textContent = category;
  $('headline').textContent = title;
  $('detail').textContent = detail;
  $('begin').href = href;
  $('begin').replaceChildren(icon('play'), call);
}

function row(index, title, subtitle, href, done = false, suffix = '') {
  const className = 'row' + (href ? done ? ' done' : '' : ' locked');
  const number = html('span', { className: 'number' }, done ? icon('check') : href ? String(index + 1).padStart(2, '0') : icon('lock'));
  const text = html('div', {}, html('b', {}, title), html('p', {}, subtitle));
  const last = suffix ? html('span', { className: 'suffix' }, suffix) : icon('next');
  return href ? html('a', { className, href }, number, text, last)
    : html('div', { className }, number, text, html('span', {}, 'Locked'));
}

function focusCard(data) {
  const { group, bpm } = focusFor(data);
  const pair = pairFor(group);
  const weakest = rankedPairs(data.pairs)[0];
  const caption = !weakest ? 'First switch' : weakest.clean === weakest.total ? 'Keep it clean' : 'Weakest switch';
  const info = weakest ? weakest.clean + ' of ' + weakest.total + ' clean' : 'Guitar + mic';
  const diagrams = pair.map(chord => html('div', {}, html('b', {}, chord), diagram(lessons.find(l => l.chord === chord))));
  return html('aside', { className: 'focus' },
    label('Adaptive practice'), heading(caption),
    html('div', { className: 'shapes' }, diagrams[0], icon('next'), diagrams[1]),
    html('b', {}, info + ' · ' + bpm + ' BPM'),
    html('p', {}, 'Switch on the first click of each bar. Land all three changes to build speed.'),
    html('a', { className: 'action', href: focusLink(group) }, icon('play'), 'Drill ' + pair.join(' → ')));
}

function dailyPage(data) {
  const { done, tasks } = today(data);
  const next = tasks.findIndex((_, i) => !done.includes(i));
  const date = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  feature('Daily practice  /  ' + date, next < 0 ? 'Workout complete' : 'Your 10‑minute workout',
    next < 0 ? 'All five blocks finished. Take your new skills into a challenge.'
      : done.length * 2 + ' of 10 minutes  ·  ' + tasks[next].title,
    next < 0 ? 'See career' : done.length ? 'Resume workout' : 'Start workout',
    next < 0 ? '#career' : dailyLink(next));
  const list = html('section', { className: 'list' }, heading('Today’s plan'));
  tasks.forEach((task, i) => {
    const item = row(i, task.title, symbols(task.group).join(' · ') + '   /   ' + patternName(task.pattern) +
      '   /   ' + task.bpm + ' BPM', dailyLink(i), done.includes(i), '2 min');
    if (next === i) item.classList.add('next');
    list.append(item);
  });
  $('content').replaceChildren(list, focusCard(data));
}

function careerPage(data) {
  const stars = data.stars;
  const next = challenges.find(c => !stars[c.id]);
  const target = next || challenges.find(c => stars[c.id] < 3) || challenges.at(-1);
  feature('Career  /  Level ' + level(stars) + '  ·  ' + starCount(stars) + ' of ' + challenges.length * 3 + ' stars',
    next ? next.title : 'All challenges cleared', next ? next.cue : 'Revisit any challenge to improve your best score.',
    next ? 'Start challenge' : 'Play again', challengeLink(target));
  const list = html('section', { className: 'list' }, heading('Strum challenges'),
    html('p', {}, 'Earn one star to unlock the next challenge. Clean hits earn stars at 70%, 85% and 95%. Every three stars add a level.'));
  challenges.forEach((task, i) => {
    const count = stars[task.id] || 0;
    const item = row(i, task.title, symbols(task.group).join(' · ') + '  /  ' + task.bpm + ' BPM  /  ' +
      (task.mic ? 'Mic' : 'Mic or taps'), unlocked(stars, i) ? challengeLink(task) : '', !!count,
      '★'.repeat(count) + '☆'.repeat(3 - count));
    if (task === next) item.classList.add('next');
    list.append(item);
  });
  let course;
  try { course = getGuitar('course'); } catch { /* Start at lesson one. */ }
  const complete = lessons.map(l => Number.isInteger(course?.best?.[l.id]) || course?.strummed?.includes?.(l.id));
  const first = complete.findIndex(done => !done);
  const path = html('aside', { className: 'course' }, label('Guitar 101'),
    heading(complete.filter(Boolean).length + ' of ' + lessons.length + ' lessons'),
    html('p', {}, 'Finish a self-paced lesson to open the next one here. Jump ahead anytime in Guitar 101.'));
  for (const chapter of new Set(lessons.map(l => l.chapter))) {
    const section = html('details', { open: lessons[first]?.chapter === chapter }, html('summary', {}, chapter));
    lessons.forEach(({ id, title, chapter: name }, i) => {
      if (name !== chapter) return;
      const available = first < 0 || i <= first || complete[i];
      const text = String(i + 1).padStart(2, '0') + '  ' + title;
      section.append(available ? html('a', { href: '../#' + id }, text, icon(complete[i] ? 'check' : 'next'))
        : html('span', {}, text, icon('lock')));
    });
    path.append(section);
  }
  $('content').replaceChildren(list, path);
}

function progressPage(data) {
  const { runs } = data;
  const mic = metrics(runs.filter(r => r.mode === 'mic'));
  const tap = metrics(runs.filter(r => r.mode === 'tap'));
  const percent = value => value === null ? '—' : value + '%';
  const count = (n, name) => n + ' ' + name + (n === 1 ? '' : 's');
  feature('Progress  /  Level ' + level(data.stars), 'Your playing',
    runs.length ? [count(mic.count, 'guitar run'), count(tap.count, 'tap run'), count(starCount(data.stars), 'career star')].join('  ·  ')
      : 'Finish a scored Strum Run or chord change drill to see your stats.', 'Start a run', '../strum/');
  const stats = html('section', { className: 'list' }, heading('Guitar + mic'));
  const metric = (value, text) => html('div', {}, html('b', {}, value), html('p', {}, text));
  stats.append(html('div', { className: 'metrics' }, metric(percent(mic.accuracy), 'Clean hits'),
    metric(mic.rate ?? '—', 'Clean changes/min'), metric(mic.best ? mic.best + ' BPM' : '—', 'Best tempo')),
    html('p', {}, 'Best tempo needs 85% clean hits. Stats cover your last 100 scored runs.'),
    html('p', {}, 'Keys or taps · ' + percent(tap.accuracy) + ' on time · ' + (tap.best ? tap.best + ' BPM best' : 'No best tempo yet')));
  const now = new Date();
  const week = html('div', { className: 'week' });
  for (let i = -6; i <= 0; i++) {
    const day = localDay(now, i);
    const practiced = data.days.includes(day);
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    week.append(html('div', { className: practiced ? 'active' : '', ariaLabel: day + (practiced ? ' practiced' : ' no practice') },
      label(date.toLocaleDateString(undefined, { weekday: 'short' })), html('b', {}, practiced ? icon('check') : String(date.getDate()))));
  }
  stats.append(heading('Last seven days'), week);
  const pairs = rankedPairs(data.pairs);
  if (pairs.length) {
    stats.append(heading('Switch accuracy'), html('p', {}, 'Last eight attempts in each direction. Select a switch to drill it.'));
    for (const { id, clean, total } of pairs) {
      stats.append(html('a', { className: 'accuracy', href: focusLink(id) }, pairFor(id).join(' → '),
        html('progress', { value: clean, max: total, ariaLabel: 'Clean changes' }), clean + '/' + total, icon('next')));
    }
  }
  $('content').replaceChildren(stats, focusCard(data));
}

function render() {
  const page = location.hash === '#progress' ? 'progress' : location.hash === '#career' ? 'career' : 'today';
  const data = historyData();
  $('streak').textContent = streak(data.days) + '-day streak';
  for (const a of document.querySelectorAll('header nav a')) {
    if (a.getAttribute('href') === '#' + page) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  ({ progress: progressPage, career: careerPage, today: dailyPage })[page](data);
}

window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
window.addEventListener('pageshow', render);
window.addEventListener('storage', render);
document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
render();
