import { macBeta, macMicPermission, macMicUnavailable } from './studio-mode.js';
import { getGuitar, setGuitar } from './guitar-store.js';
import { $, html } from './ui/dom.js';
import { icon } from './ui/guitar-board.js';
import { drawLane } from './ui/strum-lane.js';
import { lessons } from './music/guitar.js';
import { transitionTip } from './music/guitar-changes.js';
import { progressions, patterns, drill } from './music/strum-drills.js';
import { createStrumRound } from './engine/strum-round.js';
import { guitarPreview } from './engine/guitar.js';
import { createTransport } from './engine/transport.js';
import { createSampler } from './audio/sampler.js';
import { createMicrophone } from './input/microphone.js';
import { maxStrumDelay } from './input/guitar-chords.js';
import { assignment, setupAssignment, summarizeRun } from './ui/guitar-training.js';
import { pairFor } from './engine/guitar-progress.js';
import { setupReplay } from './ui/strum-replay.js';
import { createSongPicker } from './ui/guitar-songs.js';
import { calibrationDialog } from './ui/guitar-calibration.js';
import { freePlay } from './ui/guitar-free.js';

const shapes = new Map(lessons.filter(l => l.chord).map(l => [l.chord, l]));
const groups = [...progressions];
const progression = () => groups.find(p => p.id === $('progression').value);
const params = new URLSearchParams(location.search);
const task = assignment(params);
let song;
const pattern = () => patterns.find(p => p.id === $('pattern').value);
const bpm = () => Number($('tempo').value);
const mode = () => $('mode').value;
const micMode = () => mode() === 'mic';
const scored = () => mode() !== 'follow';
const bestKey = () => [micMode() ? 'strum-run:v2' : 'strum-run:v1', progression().id, pattern().id,
  task?.kind === 'daily' ? '2min' : $('loops').value, bpm(), mode()].join('/');
const isPlaying = () => $('run').dataset.state === 'playing';
const isConnecting = () => $('run').dataset.state === 'connecting';
const hints = {
  tap: 'Tap Down and Up or use the arrow keys. Switch to Guitar + mic to play your guitar.',
  mic: 'The mic checks chord, timing and direction. Sweep across the strings clearly. Headphones help.',
  follow: 'Play your guitar with the clicks and arrows. No mic or score.',
};
const failures = {
  denied: macBeta ? macMicPermission : 'Mic access blocked. Allow it in your browser or choose Follow along.',
  unsupported: macBeta ? macMicUnavailable : 'Mic unavailable. Use localhost or HTTPS, or choose Follow along.',
  error: 'The microphone stopped. Reconnect it or choose Follow along.',
};

let plan, lane, frame, reader;
let lastMicFrame = -Infinity;
/** @type {ReturnType<typeof createStrumRound>|null} */
let round = null;

function warn(message) {
  $('alert').textContent = message;
  $('alert').hidden = !message;
}

const guitar = createSampler('../../sound/guitar.json', {
  onStatus(status) {
    document.documentElement.dataset.sound = status;
    for (const b of $('listen').children) b.disabled = status !== 'ready';
    if (status === 'failed') warn('Guitar previews unavailable. You can still practice.');
  },
  onBlocked() {
    stop();
    guitar.disconnect();
    warn('Sound could not start. Tap Start to try again.');
  },
});
const transport = createTransport({
  clock: guitar.now, latency: guitar.latency,
  output: {
    play: (note, when, release) => guitar.play(note.midi, { when, release, velocity: note.velocity }),
    click: guitar.click,
  },
});
transport.setSustain(false);
const elapsed = () => guitar.now() - guitar.latency() - transport.startTime;

const mic = createMicrophone({
  frameSeconds: 0.20,
  onPress() {}, onRelease() {}, onReading() {},
  onFrame(samples, now, rate) {
    if (calibration.active) calibration.frame(samples, now, rate);
    else if (free.visible) free.frame(samples, now, rate);
    else if (isPlaying() && micMode()) {
      lastMicFrame = elapsed();
      reader ??= free.recognizer(rate);
      const hit = reader(samples, now);
      if (hit) strike(hit, lastMicFrame - hit.delay);
    }
    return true;
  },
  onChange({ status }) {
    if (calibration.active) { calibration.status(status); return; }
    if (free.visible) { free.status(status); return; }
    if (status === 'connected' && isConnecting()) begin();
    else if (status !== 'off' && failures[status]) {
      stop();
      warn(failures[status]);
    }
  },
});

const calibration = calibrationDialog({
  mic, failures, shape: shapes.get('Em'),
  prepare() {
    if (free.visible) free.stop();
    transport.pause();
    guitar.hush();
    warn('');
  },
});
const free = freePlay({ mic, shapes, getProfile: () => calibration.profile });
$('calibration').addEventListener('close', () => { if (free.visible) free.display(); });

function hear(chord) {
  if (isPlaying() || isConnecting() || !guitar.unlock()) return;
  lane.tick(plan.bars.indexOf(chord) * 4, true);
  $('cue').textContent = chord + ' · Strings ' + shapes.get(chord).steps[0].string + ' to 1';
  transport.load(guitarPreview(shapes.get(chord).steps));
  transport.setHands({ right: true });
  transport.setMetronome({ enabled: false, countIn: 0 });
  transport.play();
}

function bestScore() {
  if (progression() === song) return 0;
  try { return getGuitar(bestKey()) || 0; }
  catch { return 0; }
}

function settings() {
  const group = progression();
  const exercise = pattern();
  plan = drill(group, exercise, Number($('loops').value), task?.kind === 'daily' ? bpm() / 2 : undefined);
  lane = drawLane(plan);
  $('bpm').value = bpm() + ' BPM';
  $('key').textContent = group === song ? 'Song · ' + group.chords.length + ' bars · Four beats each'
    : group.key ? 'Key of ' + group.key + ' · ' + group.degrees + ' · One bar each' : transitionTip(group.chords[0], group.chords[1]);
  $('teaching').textContent = exercise.cue;
  $('listen').replaceChildren(...[...new Set(group.chords)].map(chord => html('button', {
    disabled: document.documentElement.dataset.sound !== 'ready',
    ariaLabel: 'See and hear ' + shapes.get(chord).title, onclick: () => hear(chord),
  }, icon('hear'), chord)));
  $('motion').replaceChildren(...plan.motion.map(({ count, stroke, contact }) =>
    html('div', { className: contact ? stroke : 'air' }, html('b', {}, count), contact ? icon(stroke) : html('span', {}, '·'))));
  $('motion').setAttribute('aria-label', plan.motion.map(m =>
    (m.count === '&' ? 'and' : m.count) + ' ' + (m.contact ? m.stroke : 'air')).join(', '));
  $('play').querySelector('span').textContent = micMode() ? 'Use mic & start' : 'Start run';
  $('modeHint').textContent = hints[mode()];
  $('calibrate').hidden = !free.visible && !micMode();
  $('scoreWrap').hidden = $('streakWrap').hidden = !scored();
  $('record').textContent = scored() && bestScore() ? 'Best ' + bestScore() : '';
}

function state(value) {
  $('run').dataset.state = value;
  $('setup').hidden = value !== 'ready';
  $('live').hidden = value === 'ready';
  $('coach').hidden = value !== 'playing';
  $('pads').hidden = mode() !== 'tap' || value !== 'playing';
  $('how').disabled = value !== 'ready';
  $('liveHint').textContent = value === 'connecting' ? 'Allow access to your microphone…'
    : micMode() ? 'Mic on · Listening for ↓ and ↑'
    : scored() ? 'Use ↓ and ↑ or tap' : 'Follow along · Unscored';
}

function start() {
  if (isPlaying() || isConnecting() || document.hidden) return;
  warn('');
  if (!guitar.unlock()) return;
  transport.pause();
  if (micMode()) {
    if (!mic.supported) { warn(failures.unsupported); return; }
    state('connecting');
    mic.connect();
  } else begin();
}

function begin() {
  reader = null;
  lastMicFrame = -Infinity;
  round = createStrumRound(plan.steps, bpm(), plan.bars.length, micMode() ? 'mic' : 'tap');
  transport.load(round.score);
  transport.setHands({ left: false, right: false });
  transport.setMetronome({ enabled: true, countIn: 1 });
  state('playing');
  $('stage').focus({ preventScroll: true });
  window.scrollTo(0, 0);
  transport.play();
  tick();
}

function stop() {
  cancelAnimationFrame(frame);
  state('ready');
  round = reader = null;
  transport.pause();
  mic.disconnect();
  settings();
}

function strike(input, time = elapsed()) {
  if (!round || !scored()) return;
  const before = round.points;
  const state = round.strike(input, time);
  if (state) lane.mark(round, state, input, round.points - before);
}

function tick() {
  if (!round) return;
  const seconds = elapsed();
  lane.tick(seconds * bpm() / 60);
  if (scored()) {
    // A paint can run before the first mic poll after a stall. Expire
    // targets from processed input so that poll can still grade its pick.
    // If capture freezes, still close beats the reader can no longer recover.
    const through = micMode() ? Math.max(lastMicFrame - 0.45, seconds - maxStrumDelay) : seconds;
    const missed = round.advance(through);
    if (missed) lane.mark(round, missed);
  }
  if (seconds >= round.score.duration && (!scored() || round.complete)) {
    finish(round);
    return;
  }
  frame = requestAnimationFrame(tick);
}

function coach(result) {
  const outcomes = result.results;
  const hard = plan.switches.find(({ i }) => outcomes[i] !== 'onTime');
  const ups = plan.steps.filter((step, i) => step.stroke === 'up' && outcomes[i] !== 'onTime').length;
  const { extra, wrong, wrongWay, unclear, early, late, missed } = result.stats;
  if (wrongWay) {
    const i = outcomes.indexOf('wrongWay');
    const step = plan.steps[i];
    const where = 'Bar ' + (Math.floor(step.beat / 4) + 1) + ' · ' + step.chord + ' · ';
    return where + (step.stroke === 'up'
      ? 'Start on the thin string and brush up halfway between clicks. Keep the wrist loose.'
      : 'Start on string ' + shapes.get(step.chord).steps[0].string + ' and sweep down toward the thin string on the click.');
  }
  if (unclear) return 'The mic couldn’t separate some string attacks. Try a slightly slower sweep across all the marked strings. Lightly mute the old chord as you switch.';
  if (micMode() && hard) {
    const from = plan.steps[hard.i - 1].chord, to = hard.step.chord;
    return 'Practice ' + from + ' to ' + to + ' slowly. ' + transitionTip(from, to);
  }
  if (micMode() && wrong) return 'Check the bass string on each shape. Lightly damp the old chord before you change, then brush all the target strings.';
  if (extra) return 'Use a smaller swing on the dots. Keep moving without touching the strings.';
  if (ups > 0 && ups >= (wrong + missed + early + late) / 2) return 'Say “one and two and” with the clicks. Play up exactly halfway between clicks on the marked “ands”.';
  if (missed || wrong) return 'Slow down and focus on one bar. The arrow points in the direction your hand should move.';
  if (early || late) return early > late ? 'Wait for the center of each arrow to reach the line.' : 'Look one arrow ahead so your hand is moving before the next click.';
  return 'You hit every stroke on time. Try a new pattern or raise the tempo by 5 BPM.';
}

function finish(result) {
  const { total, onTime, early, late, wrong, wrongWay, unclear, missed, extra } = result.stats;
  const previous = bestScore();
  const next = patterns[patterns.indexOf(pattern()) + 1];
  const accuracy = onTime / (total + extra);
  const improve = scored() && accuracy >= .85;
  const key = bestKey();
  $('resultName').textContent = (progression() === song ? song.title : progression().chords.join(' · ')) + '  /  ' + bpm() + ' BPM';
  $('resultTitle').textContent = scored() ? result.points + ' points' : 'Play-along complete';
  $('summary').textContent = scored()
    ? onTime + ' of ' + total + (micMode() ? ' clean hits' : ' on time') + ' · ' + result.bestStreak + ' best streak' + (result.points > previous && previous ? ' · New best!' : '')
    : plan.bars.length + ' bars · Unscored. Try Guitar + mic for chord, timing and direction feedback.';
  $('breakdown').hidden = !scored();
  const results = result.results;
  const changes = plan.switches;
  const landed = changes.filter(({ i }) => results[i] === 'onTime').length;
  const rows = [
    ['Early', early], ['Late', late], ['Missed', missed],
    ['Wrong way', wrongWay], ['Extra', extra], [micMode() ? 'Switches' : 'Bar starts', landed + '/' + changes.length],
  ];
  if (micMode()) {
    const correct = onTime + early + late;
    const judged = correct + wrongWay;
    rows.unshift(['Direction', judged ? correct + '/' + judged : '—'], ['Unclear', unclear], ['Wrong chord', wrong]);
  }
  $('breakdown').replaceChildren(...rows.map(([label, value]) =>
    html('div', {}, html('strong', {}, String(value)), String(label))));
  $('advice').textContent = scored() ? coach(result) : pattern().cue;
  if (scored() && progression() !== song && result.points > previous) {
    try { setGuitar(key, result.points); }
    catch { $('advice').textContent += ' Best score could not be saved.'; }
  }
  summarizeRun(task, result, plan, mode(), bpm(), pattern().id);
  $('review').hidden = !scored();
  if (scored()) setupReplay(result.replay, bpm(), micMode());
  $('nextDrill').hidden = !!task || !scored() || (improve ? !next && bpm() >= 70 : bpm() <= 40);
  $('nextDrill').textContent = improve && next ? 'Next · ' + next.title : 'Try ' + (bpm() + (improve ? 5 : -5)) + ' BPM';
  $('nextDrill').onclick = () => {
    if (improve && next) $('pattern').value = next.id;
    else $('tempo').value = String(bpm() + (improve ? 5 : -5));
    $('report').close();
    settings();
    $('play').focus();
  };
  stop();
  $('report').showModal();
}

for (const n of [3, 4]) {
  const group = html('optgroup', { label: n + ' chords' });
  for (const p of progressions.filter(p => p.chords.length === n)) {
    group.append(html('option', { value: p.id }, p.chords.join('  →  ')));
  }
  $('progression').append(group);
}
for (const p of patterns) $('pattern').append(html('option', { value: p.id }, p.title));
$('pattern').value = 'lift';
function addGroup(id, chords, title) {
  const group = { id, chords, key: '', degrees: '', title };
  groups.push(group);
  $('progression').append(html('option', { value: id }, title));
  return group;
}
if (task) {
  const pair = pairFor(task.group);
  const group = pair ? addGroup(task.group, pair, pair.join('  ↔  ')) : groups.find(g => g.id === task.group);
  setupAssignment(task, group);
  if (task.kind === 'daily' && ['tap', 'follow'].includes(params.get('mode'))) $('mode').value = params.get('mode');
}
function selectSong({ title, bars }) {
  if (song) {
    groups.pop();
    $('progression').lastElementChild.remove();
  }
  song = addGroup('song', bars, title);
  $('progression').value = song.id;
  $('loops').value = '1';
  settings();
  $('play').focus();
}
for (const id of ['progression', 'pattern', 'tempo', 'mode', 'loops']) $(id).oninput = () => {
  warn('');
  settings();
};
$('how').onclick = () => {
  if (free.visible) free.stop();
  $('guide').showModal();
};
for (const button of document.querySelectorAll('.close, .closeGuide, #edit')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}
$('retry').onclick = () => { $('report').close(); start(); };
$('play').onclick = start;
$('stop').onclick = stop;
for (const stroke of ['up', 'down']) {
  $(stroke).onpointerdown = e => { if (e.button === 0) strike({ stroke }); };
  $(stroke).onclick = e => { if (e.detail === 0) strike({ stroke }); };
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && free.visible && !document.querySelector('dialog[open]')) free.stop();
  if (e.key === 'Escape' && (isPlaying() || isConnecting())) { stop(); return; }
  if (!isPlaying() || mode() !== 'tap' || e.altKey || e.metaKey || e.ctrlKey) return;
  const stroke = { arrowdown: 'down', d: 'down', arrowup: 'up', u: 'up' }[e.key.toLowerCase()];
  if (stroke) {
    e.preventDefault();
    if (!e.repeat) strike({ stroke });
  }
});
function leave() {
  calibration.close();
  if (free.visible) free.stop();
  if (isPlaying() || isConnecting()) stop();
  transport.pause();
  guitar.hush();
}
function practiceMode() {
  const listening = location.hash === '#free';
  if (listening !== free.visible) {
    leave();
    for (const dialog of document.querySelectorAll('dialog')) if (dialog.open) dialog.close();
  }
  $('freePlay').hidden = $('freeGuide').hidden = !listening;
  $('drill').hidden = $('runGuide').hidden = listening;
  $(listening ? 'freeLink' : 'runLink').setAttribute('aria-current', 'page');
  $(listening ? 'runLink' : 'freeLink').removeAttribute('aria-current');
  document.title = (listening ? 'Free play' : 'Strum Run') + ' · Guitar Practice';
  $(listening ? 'freeCalibrate' : 'runHelp').prepend($('calibrate'));
  $('calibrate').hidden = !listening && !micMode();
  if (listening) free.display();
  window.scrollTo(0, 0);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) leave(); });
window.addEventListener('pagehide', leave);
window.addEventListener('hashchange', practiceMode);
settings();
practiceMode();
if (!task) {
  const picker = createSongPicker({ onSelect: selectSong });
  if (location.hash === '#songs') picker.open();
}
