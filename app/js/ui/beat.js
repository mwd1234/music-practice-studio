// The metronome and score share one clock. The UI only reads the audible beat.
import { $, html } from './dom.js';
import { pulseAt } from '../engine/beats.js';
import { createTransport } from '../engine/transport.js';

/**
 * @param {object} controls
 * @param {ReturnType<typeof import('../prefs.js').createPrefs>} controls.prefs
 * @param {ReturnType<typeof createTransport>} controls.transport
 * @param {Parameters<typeof createTransport>[0]} controls.audio
 * @param {() => {score: import('../music/song.js').Score, measure: number}} controls.player
 * @param {() => boolean} controls.prepare
 * @param {(value: number) => void} controls.setLevel
 * @param {(value: number) => void} controls.setTempo
 */
export function createBeatControls({ prefs, transport, audio, player, prepare, setLevel, setTempo }) {
  const test = createTransport(audio);
  const settings = $('tempoDialog');
  const strip = $('beatStrip');
  const pulses = $('pulses');

  function apply() {
    const { metronome, countIn, clickVolume } = prefs.get();
    transport.setMetronome({ enabled: metronome, countIn });
    $('metronome').setAttribute('aria-checked', String(metronome));
    $('clickToggle').setAttribute('aria-pressed', String(metronome));
    for (const [i, button] of [...$('countIn').children].entries()) {
      button.setAttribute('aria-pressed', String(i === countIn));
    }
    document.body.classList.toggle('metronome', metronome);
    $('clickVolume').value = String(clickVolume);
    $('clickVolume').style.setProperty('--p', clickVolume + '%');
    setLevel(clickVolume / 100);
  }
  const toggle = () => { prefs.set({ metronome: !prefs.get().metronome }); apply(); };
  $('metronome').onclick = $('clickToggle').onclick = toggle;
  [...$('countIn').children].forEach((button, countIn) => {
    button.onclick = () => { prefs.set({ countIn }); apply(); };
  });
  $('clickVolume').oninput = () => { prefs.set({ clickVolume: Number($('clickVolume').value) }); apply(); };
  apply();

  // Hear the selected tempo in isolation, using the meter where practice starts.
  function previewMeasure() {
    const { score, measure } = player();
    const bar = score.measures[measure];
    // A pickup may start between clicks. Use the first full bar to preview the pulse.
    return pulseAt(score, bar.start)?.pickup && score.measures[1] ? score.measures[1] : bar;
  }
  function showTest() {
    $('testClick').setAttribute('aria-pressed', String(test.playing));
    $('testClick').querySelector('use').setAttribute('href', test.playing ? '#i-stop' : '#i-play');
    $('testClick').querySelector('span').textContent = test.playing ? 'Stop beat' : 'Hear beat';
  }
  function stop() { test.pause(); showTest(); }
  $('testClick').onclick = () => {
    if (test.playing) { stop(); return; }
    if (!prepare()) return;
    const { score } = player();
    const { start, end } = previewMeasure();
    test.load({ ...score, notes: [] });
    test.setLoop({ start, end });
    test.setRate(transport.rate);
    test.setMetronome({ enabled: true });
    test.seek(start);
    test.play();
    showTest();
  };

  // Average the last few intervals. A pause starts a fresh estimate.
  let taps = [];
  $('tapTempo').onclick = () => {
    const time = performance.now();
    if (time - taps.at(-1) > 2500) taps = [];
    taps.push(time);
    if (taps.length > 6) taps.shift();
    if (taps.length > 1 && time > taps[0]) {
      const { score } = player();
      const pulse = pulseAt(score, previewMeasure().start);
      const interval = (time - taps[0]) / (taps.length - 1) / 1000;
      if (pulse) setTempo(score.bpm * (pulse.end - pulse.start) / interval);
    }
    $('tapTempo').textContent = taps.length === 1 ? 'Tap again' : 'Tap tempo';
  };
  settings.addEventListener('close', () => {
    stop();
    taps = [];
    $('tapTempo').textContent = 'Tap tempo';
  });

  // Show the next attack in the same units as the audible click. In compound
  // meter a note can come a third or two thirds of the way through a pulse.
  function nextCue(note, beat) {
    if (!note) return 'Keep time';
    if (note.measure > beat.measure + 1) return 'Rest';
    if (note.measure > beat.measure) return 'Next bar';
    const target = pulseAt(player().score, note.start);
    if (!target) return 'Play';
    const part = (note.start - target.start) / (target.end - target.start);
    if (part < 0.001) return `Play on ${target.number}`;
    if (Math.abs(part - 1 / 3) < 0.001) return `Beat ${target.number} + ⅓`;
    if (Math.abs(part - 2 / 3) < 0.001) return `Beat ${target.number} + ⅔`;
    if (Math.abs(part - 0.5) < 0.001) return `On ${target.number} &`;
    return 'Watch line';
  }

  let previous = '';
  /** @param {typeof transport.beat} beat @param {boolean} timing @param {string} place
   * @param {import('../music/song.js').ScoreNote} [note] */
  function draw(beat, timing, place, note) {
    const counting = !!beat?.counting;
    const visible = counting || timing;
    const flash = beat && prefs.get().metronome && beat.progress < 0.24;
    document.body.classList.toggle('pulse', !!flash);
    if (strip.hidden === visible) strip.hidden = !visible;
    if (!visible) { previous = ''; return; }
    if (!beat) {
      previous = '';
      $('beatStatus').textContent = 'Finish';
      pulses.replaceChildren();
      return;
    }
    const key = [counting, beat.bar, beat.number, beat.total, place, note?.id].join('/');
    if (previous === key) return;
    previous = key;
    strip.classList.toggle('counting', counting);
    $('beatStatus').textContent = counting ? 'Count-in' : nextCue(note, beat);
    $('beatPlace').textContent = counting && beat.bars > 1 ? `Bar ${beat.bar} of ${beat.bars}` : place;
    // Keep large or unusual meters readable on small screens.
    if (beat.total > 6) pulses.replaceChildren(html('strong', {}, `Beat ${beat.number} of ${beat.total}`));
    else {
      if (pulses.childElementCount !== beat.total || pulses.firstElementChild?.tagName !== 'SPAN') {
        pulses.replaceChildren(...Array.from({ length: beat.total }, (_, i) => html('span', {}, String(i + 1))));
      }
      for (const [i, node] of [...pulses.children].entries()) node.classList.toggle('current', i + 1 === beat.number);
    }
  }
  return { toggle, draw, stop, syncSpeed: () => test.setRate(transport.rate) };
}
