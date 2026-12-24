import { macBeta } from '../studio-mode.js';
import { $, html } from './dom.js';
import { historyData, recordRun, saveHistory, today } from '../guitar-history.js';
import {
  challenges, focusFor, level, localDay, nextSpeed, starsFor, switches, unlocked,
} from '../engine/guitar-progress.js';

export function assignment(params) {
  const data = historyData();
  if (params.has('focus')) {
    const task = focusFor(data, params.get('focus'));
    return { ...task, kind: 'focus', title: 'Adaptive practice', mic: true, loops: 2,
      cue: 'Land three clean changes to move up 5 BPM.' };
  }
  if (params.has('daily')) {
    const index = Number(params.get('daily')) - 1;
    const plan = today(data);
    if (!Number.isInteger(index) || !plan.tasks[index]) return;
    const saved = saveHistory(data);
    return { ...plan.tasks[index], index, day: plan.day, kind: 'daily', loops: 1, mic: false,
      title: 'Daily ' + (index + 1) + '/5 · ' + plan.tasks[index].title,
      cue: saved ? 'Two minutes. Finish the run to check off this block.' : macBeta ? 'Two minutes. Storage is unavailable.' : 'Two minutes. Browser storage is unavailable.' };
  }
  const index = challenges.findIndex(c => c.id === params.get('challenge'));
  if (index >= 0 && unlocked(data.stars, index)) {
    const task = challenges[index];
    return { ...task, index, kind: 'career', loops: 1,
      title: 'Challenge ' + (index + 1) + ' · ' + task.title, cue: task.cue + ' Aim for 70% clean hits.' };
  }
}

export function setupAssignment(task, group) {
  if (!task) return;
  $('mission').hidden = false;
  $('missionTitle').textContent = task.title;
  $('edit').textContent = 'Back to drill';
  if (task.kind === 'career') $('toHub').href = '../coach/#career';
  $('missionCue').textContent = task.cue + (task.mic ? ' Guitar + mic required.' : '');
  $('progression').value = group.id;
  $('pattern').value = task.pattern;
  $('tempo').value = String(task.bpm);
  $('loops').value = String(task.loops);
  for (const id of ['progression', 'pattern', 'tempo', 'loops', 'songs']) $(id).disabled = true;
  $('mode').disabled = !!task.mic;
  if (task.kind === 'career') $('mode').querySelector('option[value=follow]').disabled = true;
  if (task.kind === 'daily') {
    $('loops').selectedOptions[0].textContent = '2 min';
    $('loopLabel').textContent = 'Time';
  }
}

export function summarizeRun(task, result, plan, mode, bpm, pattern) {
  const data = historyData();
  const { onTime, total, extra } = result.stats;
  const changes = switches(plan.steps, result.results);
  const clean = changes.filter(c => c.hit).length;
  const action = $('continue');
  const message = $('reward');
  action.hidden = true;
  message.textContent = '';
  function offer(label, href) {
    action.hidden = false;
    action.href = href;
    action.textContent = label;
  }
  if (task?.kind === 'focus' && mode === 'mic') {
    const speed = data.speeds[task.key] = nextSpeed(bpm, changes);
    message.textContent = clean + ' of 3 clean changes. ' + (clean === 3
      ? bpm === 70 ? 'Top speed reached!' : 'Speed unlocked!'
      : 'Aim for the first click of each shape.');
    offer('Practice at ' + speed + ' BPM', '?focus=' + task.group);
  } else if (task?.kind === 'career' && mode !== 'follow' && (!task.mic || mode === 'mic')) {
    const before = level(data.stars);
    const earned = starsFor(onTime / (total + extra));
    const next = challenges[task.index + 1];
    data.stars[task.id] = Math.max(earned, data.stars[task.id] || 0);
    message.textContent = earned ? '★'.repeat(earned) + '  ' + task.title + ' complete.' +
      (level(data.stars) > before ? ' Level ' + level(data.stars) + ' reached!' : '') : 'Reach 70% clean hits to earn your first star.';
    if (earned && next) offer('Next · ' + next.title, '?challenge=' + next.id);
    else if (earned) offer('See career stars', '../coach/#career');
  } else if (task?.kind === 'daily') {
    const daily = today(data);
    if (task.day === localDay() && daily.tasks[task.index].group === task.group) {
      if (!daily.done.includes(task.index)) daily.done.push(task.index);
      const next = daily.tasks.findIndex((_, i) => !daily.done.includes(i));
      message.textContent = next < 0 ? 'Workout complete · 10 minutes today!' : daily.done.length * 2 + ' of 10 minutes complete.';
      if (next < 0) offer('View progress', '../coach/#progress');
      else offer('Next · ' + daily.tasks[next].title, '?daily=' + (next + 1) + '&mode=' + mode);
    } else message.textContent = 'A new day has started. Open today’s workout for the next block.';
  }

  const saved = recordRun(data, { mode, bpm, seconds: result.score.duration, pattern,
    clean: onTime, total: total + extra, changes });
  if (!task && mode === 'mic' && clean < changes.length) {
    const { group, bpm } = focusFor(data);
    offer('Drill ' + group.replace('-', ' → ') + ' at ' + bpm + ' BPM', '?focus=' + group);
  }
  if (!saved) {
    action.hidden = true;
    message.replaceChildren(html('b', {}, macBeta ? 'Studio could not save this progress.' : 'Progress could not be saved in this browser.'));
  }
}
