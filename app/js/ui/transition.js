import { transitionPractice } from '../engine/transition.js';
import { $, html, svg } from './dom.js';

const hands = { both: 'Both hands', left: 'L hand', right: 'R hand' };

/** @param {import('../music/song.js').Score} score
 * @param {import('../engine/rhythm.js').MissedStep} step
 * @param {import('../engine/transition.js').Round} round
 * @param {()=>void} returnToRound */
export function createTransition(score, step, round, returnToRound) {
  const drill = transitionPractice(score, step, round);
  const range = $('lessonRange'), options = $('lessonOptions');
  const previous = { title: range.textContent, short: range.dataset.short, numbers: range.dataset.numbers,
    label: options.getAttribute('aria-label') };
  const mode = round.game ? 'Note Run' : 'Rhythm';
  const back = html('button', { className: 'tool', id: 'returnToRound', title: 'Back to ' + mode },
    svg('svg', { class: 'icon', 'aria-hidden': 'true' }, svg('use', { href: '#i-arrow' })),
    html('span', {}, 'Back to ' + mode));
  back.setAttribute('aria-label', back.title);
  back.setAttribute('aria-haspopup', 'dialog');
  back.onclick = () => returnToRound();
  $('rhythmRound').after(back);
  document.body.classList.add('inTransition');
  $('stepCount').setAttribute('aria-live', 'polite');
  $('restart').title = 'Restart this change';
  $('restart').setAttribute('aria-label', $('restart').title);
  $('listen').focus({ preventScroll: true });

  function render(playing, bpm) {
    const { hand, session, streak, goal, retry } = drill;
    const target = score.measures[step.measure].number;
    const label = session.total === 1 ? 'Landing' : 'Change';
    range.textContent = label + ' · Bar ' + target;
    range.dataset.short = label + ' · ' + target;
    range.dataset.numbers = target;
    options.setAttribute('aria-label', label + ' in measure ' + target + '. Change practice settings');
    $('stepCount').textContent = playing ? 'Listen · ' + bpm + ' BPM' : hands[hand] + ' · ' + streak + '/' + goal + ' clean';
    const { beat, measure } = session.current;
    $('stepMeasure').textContent = 'Bar ' + score.measures[measure].number + ' · Beat ' + Number(beat.toFixed(3));
    $('rhythm').textContent = playing ? 'Your turn is next.'
      : retry ? 'Try again slowly.'
      : goal === 1 ? 'One pass, then both hands.'
      : (streak ? 'One more pass' : 'Two passes') + ' to ' + mode + '.';
    $('listen').setAttribute('aria-label', playing ? 'Stop listening' : 'Listen to this change at ' + bpm + ' BPM');
  }

  function close() {
    back.remove();
    document.body.classList.remove('inTransition');
    $('stepCount').removeAttribute('aria-live');
    $('restart').title = 'Restart passage';
    $('restart').setAttribute('aria-label', $('restart').title);
    range.textContent = previous.title;
    range.dataset.short = previous.short;
    range.dataset.numbers = previous.numbers;
    options.setAttribute('aria-label', previous.label);
  }

  return Object.assign(drill, { render, close });
}
