import { $, html, svg, clamp } from './dom.js';
import { lessons, STRING_COUNT, stringName } from '../music/guitar.js';
import { partner, transitionTip } from '../music/guitar-changes.js';
import { changeTargets, timedChanges } from '../engine/guitar-time.js';
import { switches } from '../engine/guitar-progress.js';
import { historyData, recordRun } from '../guitar-history.js';

const shapes = lessons.filter(l => l.chord);
const bySymbol = symbol => shapes.find(l => l.chord === symbol);

// Traditional chord boxes, low E at left. The diagrams and strum matcher
// share the same steps, so the fingering stays consistent with the lesson.
export function diagram(lesson) {
  const box = svg('svg', { viewBox: '0 0 184 151', role: 'img' });
  const description = [lesson.title];
  for (let fret = 0; fret <= 3; fret++) {
    const y = 28 + fret * 32;
    box.append(svg('path', { d: 'M17 ' + y + 'h150', 'stroke-width': fret ? 1 : 4 }));
  }
  for (let i = 0; i < STRING_COUNT; i++) {
    const string = STRING_COUNT - i;
    const step = lesson.steps.find(s => s.string === string);
    const x = 17 + 30 * i;
    box.append(svg('path', { d: 'M' + x + ' 28v96', 'stroke-width': 0.7 + string * .23 }));
    box.append(svg('text', { x, y: 144 }, string === 1 ? 'e' : stringName(string)));
    if (step?.fret) {
      const y = 12 + 32 * step.fret;
      box.append(svg('circle', { cx: x, cy: y, r: 12 }),
        svg('text', { x, y: y + 5, class: 'finger' }, String(step.finger)));
      description.push('string ' + string + ' fret ' + step.fret + ' finger ' + step.finger);
    } else {
      box.append(svg('text', { x, y: 18, class: 'open' }, step ? '○' : '×'));
      description.push('string ' + string + (step ? ' open' : ' skipped'));
    }
  }
  box.setAttribute('aria-label', description.join(', '));
  return box;
}

export function createChanges({ reference, start, stop }) {
  const controls = [$('firstChord'), $('secondChord')];
  const cards = [$('firstShape'), $('secondShape')];
  const hold = () => Number($('hold').value);
  const bpm = () => Number($('changeSpeed').value);
  const pair = [bySymbol('Em'), bySymbol('E')];
  let targets = changeTargets(pair, hold());
  let beats = [];
  let running = false, listening = false, last = -Infinity;
  const name = () => pair.map(l => l.chord).join(' ↔ ');

  controls.forEach((select, i) => {
    for (const { chord, title } of shapes) select.append(html('option', { value: chord, title }, chord));
    select.onchange = () => {
      const chosen = bySymbol(select.value);
      if (chosen === pair[1 - i]) pair[1 - i] = pair[i];
      pair[i] = chosen;
      setup();
    };
    cards[i].querySelector('.listen').onclick = () => reference(pair[i].steps);
  });
  $('changeSpeed').oninput = () => { $('changeBpm').value = bpm() + ' BPM'; };
  $('hold').onchange = () => setup();
  $('startChanges').onclick = () => running ? stop() : start();

  function preview() {
    targets = changeTargets(pair, hold());
    beats = targets.map(({ chord }, i) => html('b', { ariaLabel: 'Beat ' + (i + 1) + ', ' + chord }, chord));
    const bars = targets.length / 4;
    $('changeBars').replaceChildren(...Array.from({ length: bars }, (_, i) =>
      html('div', { className: 'barGroup' }, ...beats.slice(i * 4, i * 4 + 4))));
  }

  function setup(first) {
    if (first) {
      pair[0] = bySymbol(first);
      pair[1] = bySymbol(partner(first));
    }
    $('intro').textContent = transitionTip(pair[0].chord, pair[1].chord);
    cards.forEach((card, i) => {
      const lesson = pair[i];
      controls[i].value = lesson.chord;
      card.querySelector('.diagram').replaceChildren(diagram(lesson));
      card.querySelector('.listen').ariaLabel = 'Hear ' + lesson.title;
      card.querySelector('p').textContent = 'Strings ' + lesson.steps[0].string + ' to 1';
    });
    $('changeBpm').value = bpm() + ' BPM';
    $('changeCue').textContent = 'Strum down on every click';
    $('changeNext').textContent = 'Switch every ' + (hold() === 1 ? 'beat' : hold() + ' beats');
    preview();
  }

  function status(connected, connecting = false) {
    if (running) return;
    $('startChanges').disabled = connecting;
    $('changeStatus').textContent = connecting ? 'Waiting for mic access…' : connected
      ? 'Mic on · Four clicks to get ready, then 16 strums.'
      : 'Play along or use the mic for feedback.';
  }

  function soundReady(ready) {
    for (const card of cards) card.querySelector('.listen').disabled = !ready;
  }

  function setRunning(active) {
    running = active;
    $('changePractice').dataset.running = String(active);
    $('changeControls').hidden = active;
    $('changeMeter').hidden = !active;
    $('startChanges').querySelector('span').textContent = active ? 'Stop' : 'Start count-in';
    controls.forEach((select, i) => {
      select.disabled = active;
      cards[i].querySelector('.listen').hidden = active;
      cards[i].classList.remove('active');
    });
  }

  function begin(connected) {
    const timed = timedChanges(pair, bpm(), hold());
    listening = connected;
    last = -Infinity;
    preview();
    setRunning(true);
    $('changeStatus').textContent = connected ? 'Let the chord ring after each strum.' : 'Play along · Mic off';
    $('startChanges').focus({ preventScroll: true });
    $('changePractice').scrollIntoView({ block: 'nearest' });
    return timed;
  }

  function reset(connected) {
    setRunning(false);
    setup();
    status(connected);
  }

  // Follow the audio clock, independently of recognition latency. The result
  // of the previous stroke may arrive after the next shape becomes active.
  function tick(position) {
    const beat = Math.floor(position + 1e-6);
    $('changeMeter').firstElementChild.style.transform = 'scaleX(' + clamp(position - beat, 0, 1) + ')';
    if (beat === last || beat >= targets.length) return;
    last = beat;
    const active = targets[Math.max(beat, 0)];
    cards.forEach((card, i) => card.classList.toggle('active', pair[i] === active));
    beats.forEach((cell, i) => {
      cell.classList.toggle('current', i === beat);
      cell.classList.toggle('past', i < beat);
    });
    if (beat < 0) {
      $('changeCue').textContent = 'Count in · ' + clamp(5 + beat, 1, 4) + ' of 4';
      $('changeNext').textContent = 'Start on ' + active.chord;
      return;
    }
    $('changeCue').textContent = 'Strum ' + active.chord;
    const next = beat + hold() - beat % hold();
    const distance = next - beat;
    $('changeNext').textContent = next >= targets.length ? (beat === targets.length - 1 ? 'Last strum' : 'Stay on ' + active.chord)
      : 'Next ' + targets[next].chord + (distance === 1 ? ' · next beat' : ' in ' + distance + ' beats');
  }

  function mark(timed, state, heard) {
    timed.results.forEach((result, i) => { beats[i].dataset.state = result; });
    const text = {
      missed: 'Missed a beat · Keep going', early: 'Early · Wait for the click',
      late: 'Late · Move your fingers sooner', onTime: 'On time!',
      wrong: (heard ? 'Heard ' + heard : 'Unclear strum') + ' · Aim for ' + targets[timed.index]?.chord,
    };
    $('changeStatus').textContent = text[state];
  }

  function finish(timed) {
    const { onTime, total, missed, early, late, wrong } = timed.stats;
    const changes = switches(targets, timed.results, 'clean');
    const clean = changes.filter(change => change.hit).length;
    recordRun(historyData(), { mode: listening ? 'mic' : 'follow', bpm: bpm(), seconds: timed.score.duration,
      pattern: 'basic', clean: timed.results.filter(r => r === 'clean').length, total, changes });
    const advance = listening && clean === changes.length && onTime === total && !wrong;
    const faster = advance && hold() === 1 && bpm() < 100;
    const fewer = advance && hold() > 1;
    $('changeName').textContent = name() + ' · ' + bpm() + ' BPM';
    $('changeTitle').textContent = listening ? clean + ' of ' + changes.length + ' changes landed cleanly' : 'Play-along complete';
    $('changeStats').textContent = listening
      ? onTime + ' of ' + total + ' strums on time · ' + early + ' early · ' + late + ' late · ' + missed + ' missed · ' + wrong + ' wrong'
      : 'Four bars finished with the mic off. Use the mic to score each strum and the first beat of each new shape.';
    $('changeAdvice').textContent = !listening ? 'Did your picking hand keep moving through each change? Slow down if you had to pause.'
      : fewer ? 'Every beat landed. Try changing ' + (hold() === 4 ? 'every two beats.' : 'on every beat.')
      : faster ? 'Every switch landed. Try the same two shapes 5 BPM faster.'
      : advance ? 'You switched cleanly on every beat. Choose another pair of chords to practice.'
      : !clean || wrong ? 'Rehearse the switch without strumming first. ' + transitionTip(pair[0].chord, pair[1].chord)
      : 'Keep your picking hand moving. Start forming the next shape as soon as you finish the last downstroke.';
    $('changeAgain').textContent = fewer ? 'Try ' + (hold() === 4 ? '2 strums' : '1 strum') + ' per chord'
      : faster ? 'Try ' + (bpm() + 5) + ' BPM' : 'Try again';
    $('changeAgain').onclick = () => {
      $('changeResult').close();
      if (fewer) $('hold').value = String(hold() / 2);
      if (faster) $('changeSpeed').value = String(bpm() + 5);
      setup();
      start();
    };
    $('changeResult').showModal();
  }

  return { setup, begin, reset, tick, mark, finish, status, soundReady, get scored() { return listening; } };
}
