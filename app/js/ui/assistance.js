// The level is a temporary overlay for a timed round. The reader's note
// names, fingering choices and self-paced hints stay exactly as they were.
import { assistanceNames } from '../engine/assistance.js';
import { $, html } from './dom.js';

const directions = [
  'Play as the falling notes touch the green line. Follow the lit keys.',
  'Read the staff with key lights, note names and your fingering hints.',
  'Use the key lights to check your reading. Names and finger numbers are hidden.',
  'Read the staff on your own. Keep the beat and see your feedback at the end.',
];

/** @param {object} controls
 * @param {() => ReturnType<typeof import('../engine/assistance.js').assistanceFor>} controls.progress
 * @param {(game:boolean) => void} controls.style
 * @param {ReturnType<typeof import('../prefs.js').createPrefs>} controls.prefs */
export function createAssistance({ progress, style, prefs }) {
  const toggle = $('fadeHints');
  let manualGame = false, level = 0;
  const steps = assistanceNames.map((name, i) => {
    const button = html('button', { type: 'button' }, html('b', {}, String(i + 1)), name);
    button.setAttribute('aria-label', 'Level ' + (i + 1) + ' · ' + name);
    button.onclick = () => { level = i; render(); };
    return button;
  });
  $('fadeSteps').append(...steps);

  function render() {
    const on = toggle.checked;
    $('fadeLevels').hidden = !on;
    $('manualStyle').hidden = on;
    style(on ? level === 0 : manualGame);
    if (!on) return;
    const next = progress();
    steps.forEach((button, i) => button.setAttribute('aria-pressed', String(level === i)));
    $('roundInstructions').textContent = directions[level];
    const streak = level === next.level ? next.streak : 0;
    $('fadeStatus').textContent = streak === 2 ? 'Two clean passes at this tempo'
      : streak ? 'One more clean pass at this tempo'
      : 'Play twice cleanly at this tempo to ' + (level === 3 ? 'finish' : 'move up');
  }
  toggle.onchange = () => {
    if (toggle.checked) level = progress().level;
    render();
  };
  return {
    open(run) {
      manualGame = run;
      toggle.checked = prefs.get().fadeHints;
      level = toggle.checked ? progress().level : 0;
    },
    manual(run) { manualGame = run; render(); },
    render,
    start() {
      const on = toggle.checked;
      if (on !== prefs.get().fadeHints) prefs.set({ fadeHints: on });
      if (on) document.body.dataset.assistance = String(level);
      return on ? level : undefined;
    },
    stop() { delete document.body.dataset.assistance; },
    // Wait for the player to choose Continue before changing levels.
    // A retry after an uncertain mic result always uses the same level.
    result(unclear) {
      const summary = $('fadeResult');
      const retry = $('retryRhythm');
      retry.textContent = unclear ? 'Retry with mic' : 'Retry';
      summary.hidden = !toggle.checked || unclear;
      if (summary.hidden) return;
      const next = progress();
      const advance = next.level > level;
      const last = level === 3;
      summary.textContent = assistanceNames[level] + ' · ' + (
        advance ? 'Two clean passes! Next up, ' + assistanceNames[next.level] + '.'
          : next.complete ? 'Two clean performances without hints.'
          : next.streak ? 'One more clean pass to ' + (last ? 'finish.' : 'move up.')
          : 'Aim for two clean passes at the same tempo.');
      if (advance) {
        retry.textContent = 'Continue · ' + assistanceNames[next.level];
        $('slowerRhythm').hidden = true;
      } else if (next.streak === 1) {
        retry.textContent = 'Play again';
        $('slowerRhythm').hidden = true;
      }
      return advance ? next.level : undefined;
    },
    advance(next) { level = next; render(); },
  };
}
