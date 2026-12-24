import { $, html, clamp, reducedMotion } from './dom.js';
import { icon } from './guitar-board.js';
import { diagram } from './guitar-changes.js';
import { lessons } from '../music/guitar.js';
import { transitionTip } from '../music/guitar-changes.js';

const chords = new Map(lessons.filter(l => l.chord).map(l => [l.chord, l]));
const strokeName = { down: 'Down', up: 'Up' };

/** @param {ReturnType<typeof import('../music/strum-drills.js').drill>} plan */
export function drawLane(plan) {
  const { bars, slots, steps } = plan;
  const rail = $('rail');
  const dots = [...$('beatDots').children];
  let lastSlot = -Infinity, lastBar = -1, lastResult = 0;
  let stationary = reducedMotion.matches;
  const cards = slots.map(({ beat, count, contact, chord, stroke }, index) => {
    const cell = html('div', { className: 'slot ' + stroke + (contact ? '' : ' air') });
    cell.style.left = index * 100 + '%';
    if (beat % 4 === 0) cell.append(html('strong', {}, chord));
    cell.append(html('span', {}, contact ? icon(stroke) : '·'), html('small', {}, count));
    return cell;
  });
  const targets = cards.filter((_, i) => slots[i].contact);
  rail.replaceChildren(...cards);
  const route = plan.chords.slice(0, 4).map(chord => html('b', {}, chord));
  $('route').replaceChildren(...route);
  $('score').textContent = $('combo').textContent = '0';
  $('hit').textContent = '';
  $('hit').className = '';
  $('distance').firstElementChild.style.transform = 'scaleX(0)';
  $('burst').className = '';

  function diagrams(bar) {
    const here = bars[bar], next = bars[bar + 1];
    $('now').textContent = here;
    $('currentBox').replaceChildren(diagram(chords.get(here)));
    $('upNext').textContent = next || '';
    $('nextShape').hidden = !next;
    if (next) $('nextBox').replaceChildren(diagram(chords.get(next)));
    route.forEach((el, i) => {
      if (plan.chords.length > route.length) {
        el.hidden = !bars[bar + i];
        el.textContent = bars[bar + i] || '';
        el.classList.toggle('here', i === 0);
      } else el.classList.toggle('here', i === bar % route.length);
    });
    $('switchTip').textContent = next === here ? 'Keep the same shape for the next bar.'
      : next ? transitionTip(here, next) : 'Last bar. Keep your hand swinging all the way through beat four.';
    $('barCount').textContent = 'Bar ' + (bar + 1) + ' / ' + bars.length;
  }

  // The rail is exactly one half beat wide. Percent translations follow its
  // responsive width even if the device rotates between two input events.
  function tick(beat, ready = false) {
    const slot = Math.floor(2 * beat + 1e-6);
    const bar = clamp(Math.floor(slot / 8), 0, bars.length - 1);
    if (stationary !== reducedMotion.matches) {
      stationary = reducedMotion.matches;
      cards[lastSlot]?.classList.remove('due');
      lastSlot = -Infinity;
    }
    const scroll = stationary ? bar * 8 : 2 * beat;
    rail.style.transform = 'translate3d(' + (-scroll * 100) + '%,0,0)';
    $('distance').firstElementChild.style.transform = 'scaleX(' + clamp(beat / (bars.length * 4), 0, 1) + ')';
    if (slot === lastSlot) return;
    if (bar !== lastBar) {
      diagrams(bar);
      lastBar = bar;
    }
    if (cards[lastSlot]) cards[lastSlot].classList.remove('due');
    lastSlot = slot;
    const index = Math.floor(slot / 2);
    const dot = Math.max(index, -4);
    dots.forEach((d, i) => d.classList.toggle('lit', !ready && i === (dot + 4) % 4));
    let cue;
    if (ready) cue = stationary ? 'Follow the highlight' : 'Meet the arrows at the line';
    else if (slot < 0) cue = 'Count in · ' + (5 + dot) + ' of 4';
    else if (slot >= slots.length) cue = 'Let it ring';
    else {
      const move = slots[slot];
      cards[slot].classList.add('due');
      cue = (move.contact ? strokeName[move.stroke] : 'Air ' + move.stroke) + ' · ' + move.chord;
    }
    $('cue').textContent = cue;
  }

  function mark(round, state, input = null, earned = 0) {
    const results = round.results;
    while (lastResult < results.length) {
      targets[lastResult].dataset.result = results[lastResult];
      lastResult++;
    }
    const target = steps[round.index - 1];
    const mic = input && 'chord' in input;
    const arrow = input?.stroke === 'down' ? '↓' : '↑';
    if (mic) {
      const motion = input.stroke ? arrow + ' ' + strokeName[input.stroke] : 'Direction unclear';
      $('liveHint').textContent = input.chord ? 'Mic heard ' + input.chord + ' · ' + motion : 'Mic on · Chord unclear';
    }
    const prefix = mic && input.stroke ? arrow + ' ' + input.chord + ' · ' : '';
    const label = {
      onTime: prefix + '+100  On time!', early: prefix + '+40  Early', late: prefix + '+40  Late',
      wrong: (input?.chord ? 'Heard ' + input.chord + ' · ' : '') + 'Try ' + target?.chord,
      wrongWay: (mic ? 'Heard ' + strokeName[input.stroke] + ' · ' : '') + 'Try ' + strokeName[target?.stroke],
      unclear: '+' + earned + ' · Direction unclear',
      missed: 'Missed · Keep going', extra: 'Extra stroke',
    };
    $('score').textContent = round.points;
    $('combo').textContent = round.streak;
    const type = state === 'onTime' ? 'clean' : ['early', 'late', 'unclear'].includes(state) ? 'closeHit' : 'off';
    $('hit').textContent = label[state];
    for (const el of [$('hit'), $('burst')]) {
      el.className = type;
      // Restart a repeated hit effect without forcing layout on every frame.
      for (const effect of el.getAnimations()) effect.currentTime = 0;
    }
  }
  tick(0, true);
  return { tick, mark };
}
