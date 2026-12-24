import { $, html } from './dom.js';

const names = {
  onTime: 'Clean hit', missed: 'Missed beat', early: 'Early', late: 'Late',
  wrong: 'Wrong chord', wrongWay: 'Wrong direction', unclear: 'Direction unclear', extra: 'Extra stroke',
};
const arrow = stroke => stroke === 'down' ? '↓' : stroke === 'up' ? '↑' : '?';
const describe = (chord, stroke) => [chord, stroke ? arrow(stroke) + (stroke === 'up' ? ' Up' : ' Down') : 'Unclear'].filter(Boolean).join(' ');

export function setupReplay(events, bpm, mic) {
  const dialog = $('replay');
  const scrub = $('scrub');
  const problems = events.flatMap((event, index) => event.result === 'onTime' ? [] : [index]);
  let at = 0, timer;
  $('review').textContent = problems.length ? 'Review mistakes (' + problems.length + ')' : 'Replay clean run';
  $('nextMiss').hidden = problems.length < 2;
  $('inputLabel').textContent = mic ? 'Mic heard' : 'You tapped';
  scrub.max = events.length - 1;

  function pause() {
    clearTimeout(timer);
    timer = null;
    $('animate').textContent = 'Play';
  }

  function show(index) {
    at = index;
    scrub.value = at;
    const { beat, chord, stroke, heard, played, result, offset } = events[at];
    const bar = Math.floor(beat / 4);
    $('replayTitle').textContent = 'Bar ' + (bar + 1) + ' · Beat ' + (Math.floor(beat) % 4 + 1) + (beat % 1 ? ' &' : '');
    $('replayCount').textContent = 'Stroke ' + (at + 1) + ' / ' + events.length;
    $('expected').textContent = result === 'extra' ? 'No strike' : describe(chord, stroke);
    $('observed').textContent = result === 'missed' ? '—' : describe(mic ? heard || '?' : '', played);
    $('judgment').textContent = names[result] + (!offset ? '' : ' · ' + Math.abs(offset) + ' ms ' + (offset < 0 ? 'early' : 'late'));
    $('previousBeat').disabled = at === 0;
    $('nextBeat').disabled = at === events.length - 1;
    const start = Math.max(0, at - 3);
    $('beatReview').replaceChildren(...events.slice(start, start + 8).map((event, i) => {
      const n = start + i;
      return html('button', {
        className: (event.result === 'onTime' ? 'good' : 'bad') + (n === at ? ' selected' : ''),
        ariaLabel: 'Stroke ' + (n + 1) + ', ' + names[event.result],
        onclick: () => seek(n),
      }, event.result === 'extra' ? '+' : arrow(event.stroke));
    }));
  }
  function seek(index) { pause(); show(index); }
  function play(index) {
    show(index);
    if (!events[index + 1]) { pause(); return; }
    $('animate').textContent = 'Pause';
    const delay = (events[index + 1].beat - events[index].beat) * 60000 / bpm;
    timer = setTimeout(() => play(index + 1), Math.max(150, delay));
  }
  dialog.onclose = pause;
  scrub.oninput = () => seek(Number(scrub.value));
  $('previousBeat').onclick = () => seek(at - 1);
  $('nextBeat').onclick = () => seek(at + 1);
  $('nextMiss').onclick = () => seek(problems.find(i => i > at) ?? problems[0]);
  $('animate').onclick = () => timer ? pause() : play(at === events.length - 1 ? 0 : at);
  $('review').onclick = () => {
    seek(problems[0] ?? 0);
    dialog.showModal();
  };
}
