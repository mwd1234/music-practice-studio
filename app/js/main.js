// Wires the parts together. Playback and lessons share a score and an audio clock.

import { attachOnly, macBeta, online, paired } from './studio-mode.js';
import { $, html, svg, clamp } from './ui/dom.js';
import { compileSong, stepAt, measureAt } from './music/song.js';
import { pitchLabel, pitchWords, spellMidi } from './music/pitch.js';
import { createTransport } from './engine/transport.js';
import { createSampler } from './audio/sampler.js';
import { createScoreView } from './ui/score-view.js';
import { createKeyboard } from './ui/keyboard.js';
import { createSheets } from './ui/sheets.js';
import { fitTitle } from './ui/fit-title.js';
import { createFolders } from './ui/folders.js';
import { createBeatControls } from './ui/beat.js';
import { createLearning } from './ui/learn.js';
import { createFifths } from './ui/fifths.js';
import { createListening } from './ui/listening.js';
import { createMidiInput } from './input/midi.js';
import * as library from './library.js';
import { createPrefs } from './prefs.js';

/** @typedef {import('./music/song.js').Score} Score */

const prefs = createPrefs();

/** @type {Score} */
let score;
/** Inclusive, zero-based measures. @type {{from: number, to: number}|null} */
let loop = null;
let bpm = 60;
let step = -1, measure = -1;

// ---- Sound -----------------------------------------------------------------

const piano = createSampler('sound/piano.json', {
  onStatus: status => {
    document.documentElement.dataset.sound = status;
    if (status !== 'loading') $('pianoName').textContent = piano.name;
    if (status === 'failed') warn('The piano recording could not be loaded, so you are hearing a simple tone. Reload to try again.');
  },
  onBlocked() {
    if (document.hidden) return;
    if ($('sheetDialog').open) { sheets.blocked(); return; }
    beats.stop();
    lesson.stopDemo();
    quiet();
    piano.disconnect();
    if ($('tempoDialog').open) { audioResult('Audio did not start. Try Restart audio again.'); return; }
    warn('Audio did not start. Press Play again or choose Restart audio in the BPM menu.');
  },
});

function warn(message) {
  $('warning').textContent = message;
  $('warning').hidden = !message;
}

const audio = {
  clock: piano.now,
  latency: piano.latency,
  output: {
    click: piano.click,
    play: (note, when, release, offset) => piano.play(note.midi, { when, release, offset, velocity: note.velocity, kind: 'score' }),
  },
};
const transport = createTransport({ ...audio, onChange: showPlayState });

/** Sound a step on its own, as when stepping or tapping. @param {number} index */
function preview(index) {
  const { left, right } = prefs.get();
  hearNotes(score.steps[index].notes.filter(note => ({ left, right })[note.hand]));
}

/** @param {Pick<import('./music/song.js').ScoreNote, 'midi'|'velocity'|'start'|'end'>[]} notes */
function hearNotes(notes) {
  if (!piano.unlock()) return;
  const { sustain } = prefs.get();
  piano.hush();
  for (const note of notes) {
    const length = sustain ? 2.4 : Math.min(1.2, (note.end - note.start) / transport.rate);
    mic.preview(length + 0.35);
    piano.play(note.midi, { release: piano.now() + length, velocity: note.velocity, kind: 'preview' });
  }
}

// ---- Views -----------------------------------------------------------------

const fitHeading = fitTitle($('title'), document.querySelector('.headActions'));
const scoreView = createScoreView({
  scroller: $('scroll'), track: $('bars'), signature: $('signature'),
  onPick: tick => { if (!lesson.active) goToStep(nearestStep(tick)); },
  onGrab: () => transport.pause(),
  onBrowsed: tick => {
    if (lesson.active) { updateLesson(); return; }
    if (tick !== null) goToStep(nearestStep(tick), { hear: false, reveal: false });
    refresh();
  },
});

/** Keys the reader is holding, by input. @type {Map<string|number, {midi: number, voice: ReturnType<typeof piano.play>|null}>} */
const held = new Map();
const keyboard = createKeyboard({
  frame: $('keyWindow'), keys: $('keys'), map: $('map'), lower: $('lower'), higher: $('higher'),
  onPress: strike, onRelease: release, allowSlide: () => !lesson.active,
});
const midiInput = createMidiInput({
  onPress: strike, onRelease: release, onChange: state => lesson.showMidi(state),
  onLift: id => lesson.expression.lift(id),
  onPedal: (channel, down) => lesson.expression.pedal(channel, down),
});

const mic = createListening({
  midi: midiInput, strike, release, key: () => score.measures[Math.max(0, measure)].key,
  targets: delay => lesson.micTargets(delay),
  onUncertain: (midis, delay) => lesson.uncertain(midis, delay),
  interrupted: () => lesson.stopDemo(),
});

function strike(id, midi, velocity = 0.8, delay = 0) {
  if (!score || document.hidden || document.querySelector('dialog[open]') || lesson.listening) return;
  const acoustic = String(id).startsWith('mic:');
  if (acoustic && !lesson.active) return;
  const monitor = !acoustic && (!String(id).startsWith('midi:') || $('monitor').checked);
  if (held.has(id)) release(id);
  if (monitor && mic.connected) mic.localKeys(true);
  const voice = monitor && piano.unlock() ? piano.play(midi, { velocity, kind: 'key' }) : null;
  held.set(id, { midi, voice });
  showHeld();
  lesson.press(midi, delay, id, velocity);
}
function release(id) {
  const key = held.get(id);
  if (!key) return;
  if (typeof id === 'number') lesson.expression.lift(id);
  const ring = String(id).startsWith('midi:') ? 0 : lesson.active ? 0.25 : prefs.get().sustain ? 3 : 0;
  if (key.voice && mic.connected) mic.preview(ring + 0.35);
  key.voice?.releaseAt(piano.now() + ring);
  held.delete(id);
  if (!String(id).startsWith('mic:') && mic.connected && !held.size) mic.localKeys(false);
  showHeld();
}

function quiet() {
  if (waiting) { waiting = null; showPlayState(); }
  transport.pause();
  midiInput.silence();
  held.clear();
  mic.localKeys(false);
  keyboard.hold(new Set());
  clearTimeout(lingering);
  if (score) nameHeld(new Set());
  piano.hush();
}

const lesson = createLearning({
  repertoire: practicePieces,
  notice: warn,
  player() {
    const intro = catalogue.find(entry => entry.beginner);
    return {
      score, loop, measure: measureAt(score, transport.position()), rate: transport.rate, sustain: prefs.get().sustain,
      beginner: intro && { title: intro.title, open: () => openEntry(intro) },
    };
  },
  prepare() { quiet(); return piano.unlock(); },
  tempo: value => setTempo(value, false),
  unmute: () => setVolume(audible),
  update: updateLesson, preview: hearNotes, audio, midi: midiInput, mic, prefs,
  setFingering(map) { scoreView.setFingering(map); updateLesson(); },
});

createFifths({
  mic,
  current: () => ({ score, measure: Math.max(0, measure) }),
  practice: lesson.studyBar,
  hear: midis => hearNotes(midis.map(midi => ({ midi, velocity: 0.68, start: 0, end: 0.8 }))),
});

const beats = createBeatControls({
  prefs, transport, audio, setTempo, setLevel: piano.setClickVolume,
  player: () => ({ score, measure: lesson.range?.from ?? measureAt(score, transport.position()) }),
  prepare() { quiet(); return piano.unlock(); },
});

function updateLesson() {
  mic.demonstration(lesson.listening, lesson.ringing);
  scoreView.setLoop(lesson.range ?? loop);
  // Hide an old hint immediately, even if rotation delays the next paint.
  if (!lesson.showKeys) keyboard.light(new Map(), new Map());
  if (!lesson.playing) {
    const position = lesson.position ?? transport.position();
    scoreView.reveal(score.tickAt(position));
    keyboard.follow(measureAt(score, position), !lesson.active);
  }
  keepAwake(lesson.active);
  refresh();
}

let lingering = /** @type {any} */ (0);
function showHeld() {
  const keys = new Set([...held.values()].map(k => k.midi));
  keyboard.hold(keys);
  clearTimeout(lingering);
  if (lesson.active) return;
  // A quick tap is over before its name can be read, so leave the name up for a moment.
  if (keys.size || transport.playing) nameHeld(keys);
  else lingering = setTimeout(nameHeld, 1500, keys);
}

/** Name the keys being held, and point out the same notes in the score. @param {Set<number>} keys */
function nameHeld(keys) {
  scoreView.setMatch(keys.size ? [...keys].at(-1) : null);
  const names = [...keys].sort((a, b) => a - b).map(midi => (midi === 60 ? 'Middle C' : pitchLabel(spellMidi(midi, score.measures[Math.max(0, measure)].key))));
  chip('readOwn', names);
  $('readLeft').parentElement.classList.toggle('playing', keys.size > 0);
}

function chip(id, names) {
  const text = names.join(' ');
  const element = $(id);
  element.hidden = !text;
  if (element.textContent !== text) element.textContent = text;
}

// ---- Drawing ---------------------------------------------------------------

let frame = 0;
/** Draw once, and keep drawing while anything is moving. */
function refresh() { if (!frame) frame = requestAnimationFrame(paint); }

function paint(now) {
  frame = 0;
  if (!score) return;
  const position = lesson.position ?? transport.position();
  const playing = transport.playing || lesson.playing;
  const nowStep = stepAt(score, position);
  const nowMeasure = measureAt(score, Math.min(position, score.duration - 1e-3));

  // A key lifts just before its next strike, so repeated notes are seen as repeats.
  const gap = playing ? 0.07 * transport.rate : 0;
  const notes = new Set();
  /** @type {Map<number, 'left'|'right'|'both'>} */
  const keys = new Map();
  const pitches = new Map();
  const numbers = new Map();
  const names = { left: [], right: [] };
  for (const note of lesson.notes ?? score.notes) {
    if (!lesson.timing && note.start > position + 1e-6) break;
    if (lesson.playing && !lesson.includes(note)) continue;
    const end = note.end - Math.min(gap, (note.end - note.start) * 0.25);
    if (!lesson.timing && position >= end - 1e-6 && !(transport.ended && note.end >= score.duration - 1e-6)) continue;
    notes.add(note.id);
    if (!pitches.has(note.midi)) pitches.set(note.midi, note.pitch);
    if (lesson.fingers?.has(note.id)) numbers.set(note.midi, lesson.fingers.get(note.id));
    keys.set(note.midi, keys.has(note.midi) && keys.get(note.midi) !== note.hand ? 'both' : note.hand);
    names[note.hand].push(note);
  }
  const moving = scoreView.update({ tick: score.tickAt(position), measure: nowMeasure, notes, follow: playing, now });
  if (playing || nowMeasure !== measure) keyboard.follow(nowMeasure);
  if (lesson.playing) setText('stepMeasure', `Measure ${score.measures[nowMeasure].number}`);
  keyboard.light(lesson.showKeys ? keys : new Map(), pitches, numbers);
  if (lesson.active && !lesson.listening && lesson.showKeys) keyboard.reveal([...keys.keys()]);
  if (lesson.timing) lesson.draw();
  const beat = lesson.active ? lesson.beat : transport.beat;
  beats.draw(beat, lesson.timing, `Measure ${score.measures[nowMeasure].number}`, lesson.notes?.[0]);

  if (nowStep !== step || nowMeasure !== measure) {
    step = nowStep;
    measure = nowMeasure;
    showPlace();
  }
  // Between notes, keep the last names up rather than flicker.
  if (notes.size) for (const hand of /** @type {const} */ (['left', 'right'])) chip(hand === 'left' ? 'readLeft' : 'readRight', names[hand].sort((a, b) => a.midi - b.midi).map(n => pitchLabel(n.pitch)));
  showTime(position);
  if (playing || moving) refresh();
}

function showPlace() {
  const { number } = score.measures[measure];
  $('measureNum').textContent = number;
  $('measure').setAttribute('aria-label', `Measure ${number} of ${score.measures.length}, jump to measure`);
  $('prev').disabled = step === 0 && !loop;
  $('next').disabled = step === score.steps.length - 1 && !loop;
}

function showTime(position) {
  const seek = $('seek');
  seek.value = position;
  fill(seek);
  setText('elapsed', clockText(position / transport.rate));
  const now = score.steps[step];
  seek.setAttribute('aria-valuetext', `Measure ${score.measures[measure].number}, beat ${Math.floor(now?.beat ?? 1)}`);
}
const setText = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };
const clockText = seconds => `${Math.floor(Math.round(seconds) / 60)}:${String(Math.round(seconds) % 60).padStart(2, '0')}`;
const fill = input => input.style.setProperty('--p', `${(input.value - input.min) / (input.max - input.min) * 100}%`);
const setIcon = (button, name) => button.querySelector('use').setAttribute('href', `#i-${name}`);
const label = (button, text) => { button.title = text; button.setAttribute('aria-label', text); };

function showPlayState() {
  const button = $('play');
  setIcon(button, transport.playing ? 'pause' : 'play');
  button.classList.toggle('waiting', !!waiting);
  label(button, waiting ? 'Loading the piano' : transport.playing ? 'Pause' : transport.ended ? 'Play again' : 'Play');
  if (!transport.playing) savePlace();
  keepAwake(transport.playing || lesson.active);
  refresh();
}

/** Stop the screen dimming while music plays and hands are on the piano. */
let wakeLock = /** @type {Promise<WakeLockSentinel>|null} */ (null);
async function keepAwake(on) {
  if (!navigator.wakeLock) return;
  if (!on || document.hidden) {
    const pending = wakeLock;
    wakeLock = null;
    try { await (await pending)?.release(); } catch { /* Already released or denied. */ }
  } else if (!wakeLock) {
    const pending = wakeLock = navigator.wakeLock.request('screen');
    const clear = () => { if (wakeLock === pending) wakeLock = null; };
    try { (await pending).addEventListener('release', clear, { once: true }); }
    catch { clear(); }
  }
}

// ---- Moving around ---------------------------------------------------------

function nearestStep(tick) {
  const after = score.steps.findIndex(s => s.tick >= tick);
  if (after === -1) return score.steps.length - 1;
  if (after === 0) return 0;
  const x = score.steps[after], y = score.steps[after - 1];
  return x.tick - tick < tick - y.tick ? after : after - 1;
}

/** @param {number} index @param {{hear?: boolean, reveal?: boolean, instant?: boolean}} [options] */
function goToStep(index, { hear = true, reveal = true, instant = false } = {}) {
  transport.pause();
  const target = score.steps[clamp(index, 0, score.steps.length - 1)];
  transport.seek(target.start);
  // The transport saves the new place synchronously. Keep the seek control
  // and its accessible description current even before the next paint.
  step = target.index;
  measure = target.measure;
  showPlace();
  showTime(target.start);
  if (reveal) scoreView.reveal(target.tick, { instant });
  keyboard.follow(target.measure, true);
  if (hear) {
    preview(target.index);
    announce(target);
  }
}

function announce(target) {
  const say = hand => {
    const names = target.notes.filter(n => n.hand === hand).map(n => pitchWords(n.pitch));
    return names.length ? ` ${hand === 'left' ? 'Left' : 'Right'} hand ${names.join(', ')}.` : '';
  };
  $('announcer').textContent = `Measure ${score.measures[target.measure].number}, beat ${Number(target.beat.toFixed(2))}.${say('left')}${say('right')}`;
}

/** @param {1|-1} direction @param {boolean} [byMeasure] */
function move(direction, byMeasure = false) {
  const position = transport.position();
  const current = stepAt(score, position);
  const partWay = position - score.steps[current].start > 0.12;
  let index;
  if (byMeasure) {
    const wanted = measureAt(score, position) + direction;
    index = direction > 0 ? score.steps.findIndex(s => s.measure >= wanted) : score.steps.findIndex(s => s.measure >= Math.max(0, wanted));
    if (index === -1) index = score.steps.length - 1;
  } else {
    index = direction < 0 && partWay ? current : current + direction;
  }
  if (loop) {
    const first = score.steps.findIndex(s => s.measure >= loop.from), last = score.steps.findLastIndex(s => s.measure <= loop.to);
    if (current >= first && current <= last) {
      if (index > last) index = first;
      else if (index < first) index = byMeasure ? score.steps.findIndex(s => s.measure >= loop.to) : last;
    }
  }
  goToStep(index);
}

/** @type {Promise<unknown> | null} */
let waiting = null;
function togglePlay() {
  if (transport.playing) { transport.pause(); return; }
  if (waiting) { waiting = null; showPlayState(); return; }
  return startPlayback();
}

async function startPlayback(options = {}) {
  if (!piano.unlock()) return;
  warn('');
  piano.hush();
  if (document.documentElement.dataset.sound === 'loading') {
    // Better to start a moment late than to change instrument after the first bar.
    // A cancelled play must not consume a later selection's wait.
    const load = Promise.race([piano.loaded, new Promise(resolve => setTimeout(resolve, 5000))]);
    waiting = load;
    showPlayState();
    await load;
    if (waiting !== load) return;
    waiting = null;
  }
  transport.play(options);
}

$('play').onclick = togglePlay;
$('prev').onclick = () => move(-1);
$('next').onclick = () => move(1);

let scrub = /** @type {{resume: boolean, step: number, time: number}|null} */ (null);
function startScrub() {
  if (scrub) return;
  scrub = { resume: transport.playing, step: -1, time: 0 };
  transport.pause();
  piano.unlock();
}
function endScrub() {
  if (!scrub) return;
  const { resume } = scrub;
  scrub = null;
  if (resume) transport.play({ countIn: 0 });
}
$('seek').addEventListener('pointerdown', startScrub);
$('seek').addEventListener('input', () => {
  startScrub();
  const position = Number($('seek').value);
  transport.seek(position);
  scoreView.reveal(score.tickAt(position), { instant: true });
  const at = stepAt(score, position), now = performance.now();
  if (at !== scrub.step && now - scrub.time > 85) { preview(at); scrub.step = at; scrub.time = now; }
});
for (const type of ['change', 'pointerup', 'pointercancel']) $('seek').addEventListener(type, endScrub);
$('seek').addEventListener('keydown', event => {
  const direction = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
  if (!direction) return;
  event.preventDefault();
  event.stopPropagation();
  move(/** @type {1|-1} */ (direction), event.shiftKey);
});

// ---- Loop ------------------------------------------------------------------

/** @param {{from: number, to: number}|null} next */
function setLoop(next) {
  loop = next;
  const from = next && score.measures[next.from], to = next && score.measures[next.to];
  transport.setLoop(next && { start: from.start, end: to.end });
  scoreView.setLoop(next);
  const text = next ? `Loop ${from.number}${next.from === next.to ? '' : `–${to.number}`}` : 'Loop';
  $('loop').setAttribute('aria-pressed', String(Boolean(next)));
  $('loopText').textContent = text;
  label($('loop'), next ? `${text}, change or turn off` : 'Loop measures');
  for (const id of ['bracket', 'loopStart', 'loopEnd']) $(id).hidden = !next;
  if (next) {
    const a = from.start / score.duration, b = to.end / score.duration;
    $('bracket').style.setProperty('--from', String(a));
    $('bracket').style.setProperty('--to', String(b));
    for (const [id, at, value, words] of /** @type {const} */ ([['loopStart', a, next.from, from.number], ['loopEnd', b, next.to, to.number]])) {
      $(id).style.setProperty('--at', String(at));
      $(id).setAttribute('aria-valuemin', '1');
      $(id).setAttribute('aria-valuemax', String(score.measures.length));
      $(id).setAttribute('aria-valuenow', String(value + 1));
      $(id).setAttribute('aria-valuetext', `Measure ${words}`);
    }
  }
  prefs.setSong(score.song.id, { loop: next });
  if (step >= 0) showPlace();
  refresh();
}

/** Set a loop and go to its start unless already inside it. @param {number} from @param {number} to */
function loopOver(from, to) {
  const here = measureAt(score, transport.position());
  setLoop({ from, to });
  if (transport.playing) return;
  if (here < from || here > to) goToStep(score.steps.findIndex(s => s.measure >= from), { hear: false });
  scoreView.reveal(score.tickAt(transport.position()), { frame: true });
}

$('loop').onclick = () => {
  const here = measureAt(score, transport.position());
  $('from').value = String(loop?.from ?? here);
  $('to').value = String(loop?.to ?? here);
  $('endLoop').hidden = !loop;
  $('loopDialog').showModal();
};
$('from').onchange = () => { if (Number($('from').value) > Number($('to').value)) $('to').value = $('from').value; };
$('to').onchange = () => { if (Number($('to').value) < Number($('from').value)) $('from').value = $('to').value; };
$('setLoop').onclick = () => { $('loopDialog').close(); loopOver(Number($('from').value), Number($('to').value)); };
$('endLoop').onclick = () => { $('loopDialog').close(); setLoop(null); };

for (const [id, end] of /** @type {const} */ ([['loopStart', 'from'], ['loopEnd', 'to']])) {
  const handle = $(id);
  const adjust = value => {
    const next = { ...loop, [end]: clamp(value, end === 'to' ? loop.from : 0, end === 'from' ? loop.to : score.measures.length - 1) };
    if (next.from !== loop.from || next.to !== loop.to) setLoop(next);
  };
  handle.addEventListener('pointerdown', event => { event.preventDefault(); handle.focus(); handle.setPointerCapture(event.pointerId); });
  handle.addEventListener('pointermove', event => {
    if (!handle.hasPointerCapture(event.pointerId)) return;
    const { left, width } = handle.parentElement.getBoundingClientRect();
    const seconds = clamp((event.clientX - left) / width, 0, 1) * score.duration;
    const m = score.measures[measureAt(score, Math.min(seconds, score.duration - 1e-3))];
    const past = seconds > (m.start + m.end) / 2;
    adjust(end === 'from' ? m.index + (past ? 1 : 0) : m.index - (past ? 0 : 1));
  });
  handle.addEventListener('keydown', event => {
    const change = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
    if (!change) return;
    event.preventDefault();
    event.stopPropagation();
    adjust(loop[end] + change);
  });
}

// ---- Speed and volume ------------------------------------------------------

const slowest = () => Math.max(10, Math.round(score.bpm * 0.35)), fastest = () => Math.round(score.bpm * 2);
function setTempo(value, remember = !lesson.temporaryTempo) {
  bpm = clamp(Math.round(value), slowest(), fastest());
  transport.setRate(bpm / score.bpm);
  beats.syncSpeed();
  $('bpm').textContent = $('tempoValue').textContent = String(bpm);
  $('lessonTempo').querySelector('span').textContent = `${bpm} BPM`;
  $('tempoPercent').textContent = `${Math.round(bpm / score.bpm * 100)}% of the written speed`;
  Object.assign($('speed'), { min: slowest(), max: fastest(), value: bpm });
  fill($('speed'));
  $('duration').textContent = clockText(score.duration / transport.rate);
  $('slower').disabled = $('downBpm').disabled = bpm <= slowest();
  $('faster').disabled = $('upBpm').disabled = bpm >= fastest();
  for (const button of $('speeds').children) button.classList.toggle('chosen', Math.round(score.bpm * Number(button.dataset.share)) === bpm);
  $('tempo').setAttribute('aria-label', `${bpm} beats per minute, change speed, metronome and volume`);
  if (remember) prefs.setSong(score.song.id, { bpm });
  refresh();
}
for (const share of [0.5, 0.75, 1]) {
  const button = html('button', { textContent: `${share * 100}%`, onclick: () => setTempo(score.bpm * share) });
  button.dataset.share = String(share);
  $('speeds').append(button);
}
$('tempo').onclick = $('lessonTempo').onclick = () => {
  lesson.stopDemo();
  if (lesson.active) quiet();
  $('tempoDialog').showModal();
};
$('slower').onclick = () => setTempo(bpm - 5);
$('faster').onclick = () => setTempo(bpm + 5);
$('downBpm').onclick = () => setTempo(bpm - 1);
$('upBpm').onclick = () => setTempo(bpm + 1);
$('speed').oninput = () => setTempo(Number($('speed').value));

let audible = prefs.get().volume || 76;
const muteButtons = /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('.mute'));
const volumeSliders = /** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll('.volumeSlider'));
function setVolume(value) {
  if (value > 0) audible = value;
  piano.setVolume(value / 100);
  for (const slider of volumeSliders) { slider.value = String(value); fill(slider); }
  for (const button of muteButtons) { setIcon(button, value ? 'speaker' : 'mute'); label(button, value ? 'Mute' : 'Unmute'); }
  setIcon($('tempo'), value ? 'tempo' : 'mute');
  $('tempo').classList.toggle('muted', !value);
  setIcon($('lessonTempo'), value ? 'tempo' : 'mute');
  $('lessonTempo').classList.toggle('muted', !value);
  label($('lessonTempo'), value ? 'Tempo, metronome and volume' : 'Muted. Change speed and volume');
  prefs.set({ volume: value });
}
for (const button of muteButtons) button.onclick = () => setVolume(prefs.get().volume ? 0 : audible);
for (const slider of volumeSliders) slider.oninput = () => setVolume(Number(slider.value));

function audioResult(message = '') {
  $('audioResult').textContent = message;
  $('audioResult').hidden = !message;
}
$('tempoDialog').addEventListener('close', () => audioResult());
$('restartSound').onclick = async () => {
  beats.stop();
  quiet();
  piano.disconnect();
  if (!prefs.get().volume) { audioResult('The piano is muted. Unmute it above to hear middle C.'); return; }
  if (!piano.unlock()) return;
  warn('');
  hearNotes([{ midi: 60, velocity: 0.72, start: 0, end: 1 }]);
  audioResult('Checking middle C…');
  const signal = await piano.checkOutput();
  if (signal === null || !$('tempoDialog').open) return;
  if (macBeta) {
    audioResult(signal ? 'Middle C played. Still silent? Check the output in System Settings → Sound.'
      : 'No piano signal detected. Try Restart audio again or reopen Studio.');
    return;
  }
  audioResult(signal ? 'Middle C reached the browser. Still silent? Check the tab’s speaker icon and your sound output.'
    : 'No piano signal detected. Try Restart audio again or reload this tab.');
};

// ---- Switches --------------------------------------------------------------

function setNames(on) {
  document.body.classList.toggle('hideNames', !on);
  $('names').setAttribute('aria-checked', String(on));
  prefs.set({ names: on });
}
function setSustain(on) {
  $('sustain').setAttribute('aria-checked', String(on));
  transport.setSustain(on);
  prefs.set({ sustain: on });
  if (!on) { piano.hush('key'); piano.hush('preview'); }
}
/** @param {'left'|'right'} hand */
function setHand(hand, on) {
  const other = hand === 'left' ? 'right' : 'left';
  // Silencing the only hand left means the reader wants the other one.
  const next = { left: prefs.get().left, right: prefs.get().right, [hand]: on };
  if (!next.left && !next.right) next[other] = true;
  if (score) prefs.setSong(score.song.id, { hands: next });
  applyHands(next);
}

function applyHands(next) {
  transport.setHands(next);
  prefs.set(next);
  $('handLeft').setAttribute('aria-pressed', String(next.left));
  $('handRight').setAttribute('aria-pressed', String(next.right));
  document.body.classList.toggle('leftOff', !next.left);
  document.body.classList.toggle('rightOff', !next.right);
}
$('names').onclick = () => setNames(!prefs.get().names);
$('sustain').onclick = () => setSustain(!prefs.get().sustain);
$('handLeft').onclick = () => setHand('left', !prefs.get().left);
$('handRight').onclick = () => setHand('right', !prefs.get().right);

// ---- Pieces ----------------------------------------------------------------

/** @type {{id: string, title: string, subtitle?: string, composer?: string, beginner?: boolean, file?: string, filename?: string, sheet?: "pdf"|"image", playable?: boolean, warnings?: string[], song?: import('./music/song.js').Song}[]} */
let catalogue = [];
let storageError = null;
const folders = createFolders(listSongs);

/** @param {import('./music/song.js').Song} song */
function openSong(song) {
  const next = compileSong(song);
  lesson.leave(false);
  quiet();
  // Read before loading, because loading saves the new (zero) position.
  const saved = prefs.song(song.id, { measures: next.measures.length, duration: next.duration });
  // Keep a solo part with its own piece. A bass-only opening can otherwise
  // sound silent for many measures after practicing a right-hand passage.
  const { left, right } = prefs.get();
  const legacy = !score && prefs.get().song === song.id && (left || right);
  applyHands(saved.hands ?? (legacy ? { left, right } : { left: true, right: true }));
  score = next;
  lesson.load(song.id);
  loop = null;
  step = measure = -1;
  $('learn').disabled = false;
  $('startToday').disabled = false;
  transport.load(score);

  const { title, subtitle = '', composer = '' } = song;
  $('title').textContent = title;
  fitHeading();
  $('subtitle').textContent = subtitle;
  $('composer').textContent = composer;
  $('about').textContent = song.about ?? '';
  document.title = `${title} · Piano Practice`;
  $('measureCount').textContent = `/ ${score.measures.length}`;
  $('seek').max = score.duration;

  const numbers = score.measures.map(m => m.number);
  $('grid').replaceChildren(...numbers.map((number, i) => {
    const button = html('button', { textContent: number, onclick: () => { $('jumpDialog').close(); goToStep(score.steps.findIndex(s => s.measure >= i)); } });
    button.setAttribute('aria-label', `Measure ${number}`);
    return button;
  }));
  for (const id of ['from', 'to']) $(id).replaceChildren(...numbers.map((number, i) => new Option(number, String(i))));
  $('sections').replaceChildren(...(song.sections ?? []).map(({ name, from, to }) => html('button', {
    onclick: () => { $('loopDialog').close(); loopOver(from - 1, to - 1); },
  }, name, html('small', {}, `${from}–${to}`))));

  scoreView.load(score);
  keyboard.load(score);
  piano.prepare(score.notes.map(n => n.midi));

  setTempo(saved.bpm ?? score.bpm);
  setLoop(saved.loop ?? null);
  if (saved.position) {
    transport.seek(saved.position);
    scoreView.reveal(score.tickAt(saved.position), { instant: true });
    keyboard.follow(measureAt(score, saved.position), true);
  }
  refresh();
}

function savePlace() {
  if (score) prefs.setSong(score.song.id, { position: transport.ended ? 0 : transport.position() });
}

// Distinguish a failed read from a score we fetched but couldn't parse.
class PieceUnavailable extends Error {}
/** @returns {never} */
function unavailable(error) {
  throw new PieceUnavailable(error instanceof Error ? error.message : String(error), { cause: error });
}

/** @param {typeof catalogue[number]} entry */
async function loadEntry(entry) {
  if (!entry.song && entry.filename) {
    const { importFile } = await import('./music/import.js').catch(unavailable);
    const { file, music } = await library.read(entry.id).catch(unavailable);
    const { song, warnings } = music ?? await importFile(file);
    entry.song = { ...song, id: entry.id };
    entry.warnings = warnings;
  } else if (!entry.song) {
    const response = await fetch(entry.file);
    if (!response.ok) throw new Error(`${entry.title} could not be loaded.`);
    entry.song = await response.json();
  }
  return entry.song;
}

/** @param {typeof catalogue[number]} entry */
async function openEntry(entry, { remember = true } = {}) {
  await loadEntry(entry);
  savePlace();
  openSong(entry.song);
  if (remember && (entry.file || entry.filename)) prefs.set({ song: entry.id });
  warn(entry.warnings?.join(' ') ?? '');
}

// Don't switch the player while comparing practice histories. Resolve the
// notation only for pieces that have a record or are explicitly selected.
async function practicePieces() {
  await refreshLibrary();
  return catalogue.filter(e => !e.sheet || e.playable).map(entry => ({
    id: entry.id, title: entry.title,
    async inspect() {
      if (score.song.id === entry.id) return score;
      return compileSong(await loadEntry(entry));
    },
    async choose() {
      if (score.song.id !== entry.id) await openEntry(entry);
    },
  }));
}

/** @param {typeof catalogue[number]} entry */
function confirmRemoval(entry) {
  $('removeDetails').textContent = library.synced
    ? 'Remove “' + entry.title + '” and its practice history from your account on every device? Guest copies stay in this browser.'
    : paired
    ? `Remove “${entry.title}” and its practice history from your laptop’s library for all devices? Your original file will stay on your device.`
    : macBeta
    ? `Remove “${entry.title}” and its practice history from the Mac beta library? Your original file will stay on your Mac.`
    : library.shared()
    ? `Remove “${entry.title}” and its practice history for every browser on this computer? Your original file will stay on your device.`
    : `Remove “${entry.title}” and its practice settings from this browser? Your original file will stay on your device.`;
  $('remove').onclick = async () => {
    $('remove').disabled = true;
    try {
      await library.remove(entry.id);
      lesson.forget(entry.id);
      catalogue = catalogue.filter(e => e.id !== entry.id);
      if (entry.id === score?.song.id) await openEntry(catalogue.find(other => other.file));
      if (prefs.get().song === entry.id) prefs.set({ song: catalogue.find(other => other.file).id });
      prefs.forget(entry.id);
      listSongs();
    } catch (error) { fileError(error); }
    finally { $('remove').disabled = false; $('removeDialog').close(); }
  };
  $('removeDialog').showModal();
}

let continuePlaying = false;
async function choosePiece(entry, playFromStart = false, editedBar = 0) {
  // The browser restores focus to Pieces when its dialog closes. Put it on
  // Play instead so Space operates the music after making a selection.
  const resume = playFromStart || continuePlaying;
  if (resume && !document.hidden) piano.unlock();
  await openEntry(entry);
  $('libraryDialog').close();
  $('play').focus({ preventScroll: true });
  if (playFromStart) {
    // A replacement scan can begin on a different hand, or entirely outside
    // the previous practice loop. Start the new performance on its first note.
    if (loop) setLoop(null);
    if (!prefs.get().left) setHand('left', true);
    if (!prefs.get().right) setHand('right', true);
    const first = score.steps.findIndex(s => s.measure >= editedBar);
    goToStep(Math.max(0, first), { hear: false, instant: true });
  }
  // Selection is complete. Loading the piano belongs to the player and
  // must not keep Pieces locked if the player opens it again.
  if (resume && !document.hidden) {
    startPlayback(playFromStart ? { countIn: 0 } : {}).catch(() => warn('Could not start playback. Press Play to try again.'));
  }
}

async function registerSheet(item, music) {
  const entry = { ...item, ...music };
  const warning = !catalogue.some(e => e.id === item.id) && await folders.fileNew(item.id);
  if (warning) {
    if (music) entry.warnings = [...music.warnings, warning];
    else fileError(new Error(warning));
  }
  catalogue = [entry, ...catalogue.filter(other => other.id !== item.id)];
  storageError = null;
  listSongs();
  return entry;
}

const sheets = createSheets({
  audio, prepare() { quiet(); return piano.unlock(); },
  muted: () => prefs.get().volume === 0,
  unmute: () => setVolume(audible),
  async practice(item, music, bar) {
    try {
      const entry = await registerSheet(item, music);
      continuePlaying = false;
      await openEntry(entry);
      $('libraryDialog').close();
      lesson.fromSheet(bar, () => {
        $('library').click();
        viewSheet(item, bar);
      });
    } catch (error) { fileError(error); }
  },
  async saved(item, music, editedBar) {
    const entry = await registerSheet(item, music);
    if (music) {
      try { await choosePiece(entry, !!prefs.get().volume, editedBar); } catch (error) { fileError(error); }
    } else {
      $('libraryDialog').scrollTop = 0;
      $('songs').querySelector('.song')?.focus({ preventScroll: true });
    }
  },
});

// An open takes precedence over background checks. Track each wait separately
// so finishing one check cannot clear another's status.
/** @type {Set<{note: HTMLElement, text: string, list?: HTMLElement}>} */
const waits = new Set();
/** @param {HTMLElement} note @param {string} text @param {HTMLElement} [list] */
function slowNote(note, text, list) {
  const wait = { note, text, list };
  function update() {
    const active = [...waits].filter(item => item.note === note);
    const current = active.find(item => item.list) ?? active[0];
    const message = current?.text ?? '';
    if (note.textContent !== message) note.textContent = message;
    note.hidden = !current;
  }
  const timer = setTimeout(() => {
    waits.add(wait);
    list?.setAttribute('aria-busy', 'true');
    update();
  }, 500);
  return () => {
    clearTimeout(timer);
    if (!waits.delete(wait)) return;
    list?.removeAttribute('aria-busy');
    update();
  };
}

// Block conflicting taps, key presses and drops immediately. Delay only the
// message so fast local reads do not flash a loading state.
async function openFromLibrary(title, action) {
  const songs = $('songs');
  if (songs.inert) return;
  songs.inert = $('addSheet').disabled = $('file').disabled = true;
  fileError(null);
  const settle = slowNote($('libraryStatus'), `Opening “${title}”…`, songs);
  try { await action(); }
  catch (error) { fileError(error); }
  finally {
    settle();
    songs.inert = $('addSheet').disabled = $('file').disabled = false;
  }
}

/** @param {File|import('./library.js').LibraryEntry} source @param {number} [bar] */
function viewSheet(source, bar) {
  return openFromLibrary(source instanceof File ? source.name : source.title, async () => {
    if (source instanceof File) await sheets.open(source);
    else {
      const { file, music, entry } = await library.read(source.id);
      await sheets.open(file, entry ?? source, music, bar);
    }
  });
}

function listSongs() {
  $('songs').replaceChildren(...folders.filter(catalogue).map(entry => {
    const reference = entry.sheet && !entry.playable;
    const detail = entry.sheet ? [entry.sheet === 'pdf' ? 'PDF' : 'Photo', reference ? (attachOnly ? 'Reading only' : 'Scan to play') : 'Playable']
      : [entry.composer, entry.subtitle, entry.filename || (!entry.file ? 'This session' : '')];
    const button = html('button', {
      className: `song${entry.id === score?.song.id ? ' chosen' : ''}`,
      onclick: () => reference ? viewSheet(/** @type {import('./library.js').LibraryEntry} */ (entry))
        : openFromLibrary(entry.title, () => choosePiece(entry)),
    }, html('strong', {}, entry.title), html('span', {}, detail.filter(Boolean).join(' · ')));
    if (entry.id === score?.song.id) button.setAttribute('aria-current', 'true');
    if (!entry.filename && !entry.file) return button;
    const folder = folders.name(entry.id);
    if (folder) button.append(html('span', { className: 'filedIn' }, svg('svg', { class: 'icon' }, svg('use', { href: '#i-folder' })), folder));
    const row = html('div', { className: entry.filename ? 'pieceRow savedSong' : 'pieceRow' }, button);
    if (entry.sheet && entry.playable) {
      const sheet = html('button', { className: 'originalSheet', onclick: () => viewSheet(/** @type {import('./library.js').LibraryEntry} */ (entry)) }, 'Sheet');
      sheet.setAttribute('aria-label', `Original sheet for ${entry.title}`);
      row.append(sheet);
    }
    row.append(folders.moveButton(entry));
    if (!entry.filename) return row;
    const remove = html('button', { className: 'removeSong', title: 'Remove piece', onclick: () => confirmRemoval(entry) },
      svg('svg', { class: 'icon' }, svg('use', { href: '#i-trash' })));
    remove.setAttribute('aria-label', `Remove ${entry.title}`);
    row.append(remove);
    return row;
  }));
}
// A background refresh owns only the catalogue notice. Keep a failed open,
// import or removal visible until the next action or a fresh visit to Pieces.
let actionError = null;
function fileError(error) {
  actionError = error;
  showLibraryError(error);
}

function showLibraryError(error) {
  $('fileError').textContent = error ? error.message : '';
  $('fileError').hidden = !error;
  if (error) $('libraryDialog').scrollTop = 0;
}

// Pick up new pieces and edits made in other browsers. Keep bundled and
// session-only pieces, and leave any currently open music undisturbed.
async function refreshLibrary() {
  const previous = catalogue;
  let complete = false;
  try {
    const entries = await library.list();
    if (catalogue !== previous) return false;
    catalogue = [...catalogue.filter(item => !item.filename), ...entries];
    storageError = library.warning();
    // An incomplete migration can hide a piece. A folder failure cannot.
    complete = !storageError;
    await folders.refresh();
  } catch (error) { storageError = error; }
  if (paired) {
    $('saveLocation').textContent = 'Save files to your laptop’s library';
    $('libraryLocation').textContent = 'Saved music and practice history are shared with your laptop. Display settings stay in this browser. Keep your originals.';
  } else if (library.synced) {
    $('saveLocation').textContent = 'Save files I open to my account';
    $('libraryLocation').textContent = 'Saved music and practice history sync to your private account. Unsaved files stay in this tab. Keep your originals.';
  } else if (library.shared()) {
    $('saveLocation').textContent = macBeta ? 'Save files to the Mac beta library' : 'Save files to this computer’s library';
    $('libraryLocation').textContent = macBeta
      ? 'The Mac beta keeps its own library. Use Backup & restore in Studio to move your music and practice history. Keep your originals.'
      : 'Saved pieces are shared across browsers on this computer. Practice settings stay in this browser. Keep your originals.';
  }
  return complete;
}

$('library').onclick = () => {
  actionError = null;
  continuePlaying = transport.playing || !!waiting;
  lesson.stopDemo();
  mic.disconnect();
  quiet();
  // A tap can arrive before the first catalogue request finishes over Wi-Fi.
  // Keep the dialog open and populate it when startup finishes.
  if (!$('libraryLoading').hidden) {
    $('libraryDialog').showModal();
    return;
  }
  showLibraryError(storageError);
  listSongs();
  $('libraryDialog').showModal();
  if (library.shared() || storageError) updateOpenLibrary();
};
// Account initialization can outlast the first paint on a tablet. Accept
// taps as soon as the handler is wired, even while the catalogue loads.
$('library').disabled = false;
async function updateOpenLibrary() {
  const settle = slowNote($('libraryStatus'), 'Checking for changes…');
  try { await refreshLibrary(); } finally { settle(); }
  if (!$('libraryDialog').open || $('sheetDialog').open || $('removeDialog').open || $('folderDialog').open) return;
  if (!actionError) showLibraryError(storageError);
  listSongs();
}
$('addSheet').onclick = () => $('sheetFile').click();
$('sheetFile').onchange = () => {
  const [file] = $('sheetFile').files;
  $('sheetFile').value = '';
  if (file) viewSheet(file);
};
$('libraryDialog').ondragover = event => {
  event.preventDefault();
  $('addSheet').classList.add('drop');
};
$('libraryDialog').ondragleave = () => $('addSheet').classList.remove('drop');
$('libraryDialog').ondrop = event => {
  event.preventDefault();
  $('addSheet').classList.remove('drop');
  const [file] = event.dataTransfer.files;
  if (file) ready.then(() => { if ($('libraryDialog').open) viewSheet(file); });
};
$('file').onchange = async () => {
  const [file] = $('file').files;
  $('file').value = '';
  if (!file) return;
  if (/\.(pdf|jpe?g|png)$/i.test(file.name) || /^(application\/pdf|image\/)/.test(file.type)) {
    await viewSheet(file);
    return;
  }
  const keep = $('keepFile').checked;
  await openFromLibrary(file.name, async () => {
    const { importFile } = await import('./music/import.js');
    const { song, warnings } = await importFile(file);
    compileSong(song);
    song.id = library.newId();
    let filename;
    if (keep) {
      try {
        ({ filename } = await library.add(song, file));
        const warning = await folders.fileNew(song.id);
        if (warning) warnings.push(warning);
        storageError = null;
      } catch (error) {
        warnings.push(`Opened for this session only. ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (!filename) song.id = 'session:' + song.id;
    const entry = { id: song.id, title: song.title, composer: song.composer, song, filename, warnings };
    catalogue.push(entry);
    await choosePiece(entry);
  });
};

// ---- Dialogs, keys, lifecycle ----------------------------------------------

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelectorAll('.close').forEach(b => b.addEventListener('click', () => dialog.close()));
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
  });
}
$('help').onclick = () => { lesson.stopDemo(); quiet(); $('helpDialog').showModal(); };
$('measure').onclick = () => {
  $('editMeasure').hidden = !catalogue.some(entry => entry.id === score.song.id && entry.sheet && entry.playable);
  $('editNumber').value = score.measures[measure].number;
  $('editNumber').setCustomValidity('');
  [...$('grid').children].forEach((button, i) => button.classList.toggle('chosen', i === measure));
  $('jumpDialog').showModal();
  $('grid').children[measure].focus();
};
$('editNumber').oninput = () => $('editNumber').setCustomValidity('');
$('editMeasure').onsubmit = event => {
  event.preventDefault();
  const bar = score.measures.findIndex(m => m.number === $('editNumber').value.trim());
  if (bar < 0) {
    $('editNumber').setCustomValidity('Enter a measure number shown below.');
    $('editNumber').reportValidity();
    return;
  }
  const entry = catalogue.find(item => item.id === score.song.id && item.sheet && item.playable);
  if (!entry) return;
  $('jumpDialog').close();
  $('library').click();
  viewSheet(/** @type {import('./library.js').LibraryEntry} */ (entry), bar);
};

document.addEventListener('keydown', event => {
  const target = /** @type {HTMLElement} */ (event.target);
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || document.querySelector('dialog[open]')) return;
  if (!score) return;
  if (event.key === 'Escape') {
    if (lesson.playing) lesson.stopDemo();
    else if (lesson.active) lesson.leave();
    else quiet();
    return;
  }
  if (event.code === 'Space') {
    if (target.closest('button:focus-visible') && target.id !== 'play') return;
    event.preventDefault();
    if (!event.repeat) lesson.active ? lesson.listen() : togglePlay();
    return;
  }
  if (lesson.active || target.matches('input, select')) return;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); move(event.key === 'ArrowLeft' ? -1 : 1, event.shiftKey); }
  else if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); goToStep(event.key === 'Home' ? 0 : score.steps.length - 1); }
  else if (event.key.toLowerCase() === 'm' && !event.repeat) beats.toggle();
  else if (event.key.toLowerCase() === 'l' && !event.repeat) { if (loop) setLoop(null); else loopOver(measure, measure); }
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    if (library.shared() && $('libraryDialog').open && !$('sheetDialog').open) updateOpenLibrary();
    keepAwake(lesson.active);
    refresh();
    return;
  }
  beats.stop();
  sheets.stop();
  lesson.stopDemo();
  quiet();
  piano.disconnect();
  keepAwake(false);
});
window.addEventListener('pagehide', savePlace);

let size = '';
new ResizeObserver(() => {
  const next = [$('scroll').clientHeight, $('scroll').parentElement.clientWidth, $('keyWindow').clientWidth].join();
  if (next === size) return;
  size = next;
  scoreView.resize();
  keyboard.resize();
  if (score && !lesson.playing && !transport.playing) {
    scoreView.reveal(score.tickAt(lesson.position ?? transport.position()), { instant: true });
  }
  refresh();
}).observe($('scroll').parentElement);

// A first-lesson link opens the controls once, when its piece appears. The
// player chooses when to start practicing or grant microphone access.
function firstLesson() {
  if (!score || location.hash !== '#learn') return;
  history.replaceState(history.state, '', location.pathname + location.search);
  if (!document.querySelector('dialog[open]')) lesson.openSetup();
}

async function start() {
  const { volume, names, sustain, song } = prefs.get();
  setVolume(volume);
  setNames(names);
  setSustain(sustain);
  try {
    const response = await fetch('songs/index.json');
    if (!response.ok) throw new Error(`songs/index.json: ${response.status}`);
    catalogue = await response.json();
    // A bundled piece never waits for saved pieces. Even if that score
    // fails to load, leave the player's own library available.
    const listing = refreshLibrary();
    if (!song.startsWith('local:')) {
      try {
        await openEntry(catalogue.find(e => e.id === song) ?? catalogue[0]);
        firstLesson();
      } finally { await listing; }
      return;
    }

    // A failed list or read says nothing about whether the piece still
    // exists. Only remember the fallback for a missing or invalid score.
    const settle = slowNote($('opening'), 'Opening your saved piece…');
    try {
      const complete = await listing;
      const selected = catalogue.find(e => e.id === song);
      if (!selected) {
        await openEntry(catalogue[0], { remember: complete });
        if (!complete && storageError) warn(`Could not reopen your saved piece. ${storageError.message}`);
        return;
      }
      try { await openEntry(selected); }
      catch (error) {
        await openEntry(catalogue[0], { remember: !(error instanceof PieceUnavailable) });
        warn(`Could not reopen ${selected.title}. ${error instanceof Error ? error.message : String(error)}`);
      }
    } finally { settle(); }
  } catch (error) {
    console.error(error);
    warn(online ? 'Could not load the music. Check your internet connection and reload the page.'
      : 'The music could not be loaded. Start the app with “npm start” and reload.');
  }
}
const ready = start().finally(() => {
  $('libraryLoading').hidden = true;
  $('newFolder').hidden = $('libraryBody').hidden = false;
  if ($('libraryDialog').open) {
    showLibraryError(storageError);
    listSongs();
  } else firstLesson();
});
