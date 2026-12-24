import { $, html } from './dom.js';
import { createTransport } from '../engine/transport.js';
import { advancePlan, makePlan, nextStage, passage, practiceTempo } from '../engine/adaptive.js';

/** @typedef {import('../history.js').Plan} Plan
 * @typedef {import('../history.js').Attempt} Attempt
 * @typedef {import('../music/song.js').Score} Score
 */

export const stageNames = ['Isolate', 'Connect', 'Full phrase', 'Phrase complete'];
const hands = { both: 'L + R · Both hands', right: 'R · Right hand', left: 'L · Left hand' };

export function rangeName(score, { from, to }) {
  const first = score.measures[from].number;
  return from === to ? 'Measure ' + first : 'Measures ' + first + '–' + score.measures[to].number;
}

/** @param {Plan} plan */
export function nextLabel(score, plan) {
  if (plan.stage === 3) return 'Phrase complete';
  return stageNames[plan.stage] + ' · ' + rangeName(score, passage(plan));
}

/** @param {{audio:Parameters<typeof createTransport>[0], prepare:()=>boolean,
 * prefs:ReturnType<typeof import('../prefs.js').createPrefs>, unmute:()=>void,
 * run:(p:Plan)=>void, record:(a:Omit<Attempt,'id'|'at'>)=>void, cancel:()=>void}} controls */
export function createGuided({ audio, prepare, prefs, unmute, run, record, cancel }) {
  const dialog = $('guidedDialog'), focus = $('guidedFocus'), side = $('guidedHand');
  const listen = $('guidedListen');
  const demo = createTransport({ ...audio, onChange: showListen });
  /** @type {Score} */
  let score;
  /** @type {Plan} */
  let plan;
  let started = 0, launching = false;
  const meter = () => started ? Math.max(0, Math.round((performance.now() - started) / 1000)) : 0;
  document.addEventListener('visibilitychange', () => {
    if (dialog.open) started = document.hidden ? 0 : performance.now();
  });

  function showListen() {
    listen.setAttribute('aria-pressed', String(demo.playing));
    listen.querySelector('use').setAttribute('href', demo.playing ? '#i-stop' : '#i-play');
    listen.querySelector('span').textContent = demo.playing ? 'Stop' : prefs.get().volume ? 'Listen' : 'Unmute';
  }

  listen.onclick = () => {
    if (demo.playing) { demo.pause(); return; }
    if (!prefs.get().volume) unmute();
    if (!prepare()) return;
    const { from, to, hand } = passage(plan);
    const notes = score.notes.filter(n => n.measure >= from && n.measure <= to && (hand === 'both' || n.hand === hand));
    const { sustain, metronome, countIn } = prefs.get();
    demo.load({ ...score, notes, duration: score.measures[to].end });
    demo.setSustain(sustain);
    demo.setMetronome({ enabled: metronome, countIn });
    demo.setRate(plan.bpm / score.bpm);
    demo.seek(score.measures[from].start);
    demo.play();
  };
  function changeFocus(bar, initial) {
    const next = makePlan(score, plan, plan.hand, bar, plan.bpm, plan.mode, initial);
    if (!next) return;
    plan = next;
    render();
  }
  function changeSpeed(delta) {
    plan = { ...plan, bpm: practiceTempo(score, plan.bpm + delta), streak: 0 };
    render();
  }
  focus.onchange = () => changeFocus(Number(focus.value), plan.startHand);
  side.onchange = () => changeFocus(plan.focus, side.value);
  $('guidedDown').onclick = () => changeSpeed(-5);
  $('guidedUp').onclick = () => changeSpeed(5);
  const modes = [...dialog.querySelectorAll('[data-mode]')];
  for (const b of modes) b.onclick = () => {
    if (plan.mode === b.dataset.mode) return;
    plan = { ...plan, mode: b.dataset.mode, streak: 0 };
    render();
  };

  function drawSteps() {
    const shown = [];
    for (let i = 0; i < 3; i = nextStage(score, { ...plan, stage: i })) shown.push(i);
    if (plan.stage !== 3 && !shown.includes(plan.stage)) shown.push(plan.stage);
    $('guidedSteps').replaceChildren(...shown.map((i, index) => {
      const done = plan.stage > i;
      const chip = html('li', { className: done ? 'done' : '' }, html('b', {}, done ? '✓' : String(index + 1)), stageNames[i]);
      if (i === plan.stage) chip.setAttribute('aria-current', 'step');
      return chip;
    }));
  }

  function drawFocus() {
    const { from, to, hand } = passage(plan);
    const active = score.notes.filter(n => n.measure >= plan.from && n.measure <= plan.to &&
      (plan.hand === 'both' || n.hand === plan.hand));
    const available = new Set(active.map(n => n.measure));
    const sides = new Set(active.filter(n => n.measure === plan.focus).map(n => n.hand));
    focus.replaceChildren(...[...available].map(i => new Option(score.measures[i].number, String(i))));
    focus.value = String(plan.focus);
    // Short phrases already show every measure as a directly tappable key.
    focus.parentElement.hidden = plan.to - plan.from < 5;
    const start = Math.max(plan.from, Math.min(plan.focus - 2, plan.to - 4));
    const bars = score.measures.slice(start, Math.min(start + 5, plan.to + 1));
    $('guidedBars').replaceChildren(...bars.map(({ index, number }) => {
      const included = index >= from && index <= to;
      const btn = html('button', { disabled: !available.has(index), className: included ? 'in' : '',
        onclick: () => {
          if (index === plan.focus) return;
          changeFocus(index, plan.startHand);
          $('guidedBars').querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
        } }, html('span', {}, number));
      btn.setAttribute('aria-pressed', String(index === plan.focus));
      btn.setAttribute('aria-label', 'Focus on measure ' + number + (included ? ', in current passage' : ''));
      btn.title = 'Focus on measure ' + number;
      return btn;
    }));
    const options = Object.keys(hands).filter(h => h === 'both' ? sides.size === 2 : h === 'left' ? sides.has('left') : sides.has('right'));
    if (!options.includes(hand)) options.push(hand);
    side.replaceChildren(...options.map(h => new Option(hands[h], h)));
    side.value = hand;
    side.classList.toggle('left', hand === 'left');
    side.disabled = plan.stage >= 2 || options.length === 1;
    $('guidedHandLabel').textContent = plan.stage === 0 ? 'Start with' : 'Playing';
  }

  function render(note = '') {
    demo.pause();
    showListen();
    started = performance.now();
    const target = passage(plan);
    const complete = plan.stage === 3, manual = plan.mode === 'manual';
    const number = score.measures[plan.focus].number;
    drawSteps();
    drawFocus();
    $('guidedRange').textContent = complete ? 'Phrase complete' : rangeName(score, target);
    const first = score.steps.find(s => s.measure === plan.focus);
    const chord = first?.notes.filter(n => target.hand === 'both' || n.hand === target.hand).length > 1;
    $('guidedCue').textContent = [
      chord ? 'Find the first chord slowly. Aim to land its notes together.' : 'Find the first note. Play to the end of this measure without stopping.',
      'Keep a steady pulse through measure ' + number + ' and the transition.',
      'Play through your original passage without stopping.',
      'Next time, play ' + rangeName(score, plan).toLowerCase() + ' without hints.',
    ][plan.stage];
    $('guidedSpeed').textContent = plan.bpm + ' BPM';
    $('guidedDown').disabled = complete || plan.bpm === practiceTempo(score, 0);
    $('guidedUp').disabled = complete || plan.bpm === practiceTempo(score, Infinity);
    for (const b of modes) b.setAttribute('aria-pressed', String(b.dataset.mode === plan.mode));
    $('guidedHelp').textContent = {
      learn: 'Play the lit keys here or on your connected piano. The music waits for you. Tempo controls Listen.',
      rhythm: 'Follow the click after the count-in. Play on screen or on your connected piano. Each step counts.',
      manual: 'Play on your own piano, then rate each pass. No microphone needed.',
    }[plan.mode];
    const next = practiceTempo(score, plan.bpm + 5);
    $('guidedFeedback').textContent = complete ? 'Two clean passes · ' + rangeName(score, plan)
      : (note ? note + ' · ' : '') + plan.streak + ' of 2 clean passes';
    $('guidedRetry').hidden = !manual || complete;
    $('guidedDone').hidden = !complete;
    $('guidedStart').textContent = complete ? (next > plan.bpm ? 'Try ' + next + ' BPM' : 'Repeat phrase')
      : manual ? 'Played cleanly' : plan.mode === 'learn' ? 'Start playing' : 'Set up rhythm';
  }

  function rate(clean) {
    const data = {
      ...passage(plan), mode: /** @type {const} */ ('manual'), bpm: plan.bpm, hints: false,
      total: 1, correct: Number(clean), hardest: clean ? null : plan.focus,
      seconds: Math.min(600, meter()), bars: [],
    };
    const previous = plan;
    plan = advancePlan(score, plan, data);
    record({ ...data, rating: clean ? 'clean' : 'tricky', plan });
    render(!clean ? (plan.bpm < previous.bpm ? 'Slower by 5 BPM' : 'Try once more')
      : plan.stage !== previous.stage ? 'Next stage' : 'Once more');
  }
  $('guidedRetry').onclick = () => rate(false);
  $('guidedStart').onclick = () => {
    if (plan.stage === 3) {
      plan = { ...plan, stage: 2, bpm: practiceTempo(score, plan.bpm + 5), streak: 0 };
      render();
    } else if (plan.mode === 'manual') rate(true);
    else {
      launching = true;
      demo.pause();
      dialog.close();
      run(plan);
    }
  };
  $('guidedDone').onclick = () => dialog.close();
  dialog.onclose = () => {
    if (dialog.open) return;
    demo.pause();
    if (!launching) cancel();
  };
  return {
    /** @param {Score} source @param {Plan} next */
    open(source, next) {
      score = source;
      plan = next;
      launching = false;
      $('guidedPiece').textContent = score.song.title + ' · ' + rangeName(score, plan);
      render();
      dialog.showModal();
      dialog.scrollTop = 0;
    },
    stop() { demo.pause(); },
  };
}
