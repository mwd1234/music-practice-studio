import { getGuitar, setGuitar } from './guitar-store.js';
import { $, html, clamp } from './ui/dom.js';
import { icon, pitchName, createBoard } from './ui/guitar-board.js';
import { guitarInput } from './ui/guitar-input.js';
import { createChanges } from './ui/guitar-changes.js';
import { lessons } from './music/guitar.js';
import { partner } from './music/guitar-changes.js';
import { createRound, guitarPreview } from './engine/guitar.js';
import { timedRound, STRUM_BEATS } from './engine/guitar-time.js';
import { createSampler } from './audio/sampler.js';
import { createTransport } from './engine/transport.js';
import { markPracticeDay } from './guitar-history.js';

const best = new Map();
const strummed = new Set();
const completed = id => best.has(id) || strummed.has(id);
const completedCount = () => lessons.filter(l => completed(l.id)).length;
let current = 0;
function loadCompleted() {
  const saved = getGuitar('course');
  for (const { id, chord } of lessons) {
    if (chord && Array.isArray(saved?.strummed) && saved.strummed.includes(id)) strummed.add(id);
    const value = saved?.best?.[id];
    if (Number.isInteger(value) && value >= 0 && value <= 100) best.set(id, value);
  }
  return saved;
}
try {
  const saved = loadCompleted();
  current = Math.max(0, lessons.findIndex(l => l.id === saved?.lesson));
} catch { $('storage').hidden = false; }

function save() {
  try {
    setGuitar('course', {
      lesson: lessons[current].id, best: Object.fromEntries(best), strummed: [...strummed],
    });
    loadCompleted(); // Another tab may have finished other lessons.
  } catch { $('storage').hidden = false; }
}

function course() {
  const total = completedCount();
  $('total').textContent = total + ' of ' + lessons.length + ' lessons';
  $('compactTotal').textContent = total + '/' + lessons.length;
  $('progress').max = lessons.length;
  $('progress').value = total;
  $('percent').textContent = Math.round(total / lessons.length * 100) + '%';
  const list = $('lessons');
  list.replaceChildren();
  lessons.forEach(({ chapter, id, title }, i) => {
    if (chapter !== lessons[i - 1]?.chapter) list.append(html('h3', { className: 'eyebrow' }, chapter));
    const done = completed(id);
    const button = html('button', {
      className: done ? 'done' : '',
      ariaLabel: 'Lesson ' + (i + 1) + ', ' + title + (done ? ', completed' : ''),
      onclick: () => {
        if ($('drawer').open) $('drawer').close();
        if (switching) {
          history.replaceState(null, '', location.pathname + location.search);
          leaveChanges();
        }
        if (current !== i) select(i);
        $('title').focus({ preventScroll: true });
        window.scrollTo(0, 0);
      },
    }, html('span', {}, done ? icon('check') : String(i + 1)), title);
    if (i === current && !switching) {
      button.setAttribute('aria-current', 'step');
      button.append(icon('wave'));
    }
    list.append(button);
  });
  // Keep the selected lesson in view without scrolling the fretboard away.
  const active = list.querySelector('[aria-current]');
  if (active) list.scrollTop = active.offsetTop - (list.clientHeight - active.offsetHeight) / 2;
}

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.prepend(html('button', {
    className: 'close', ariaLabel: 'Close', onclick: () => dialog.close(),
  }, icon('close')));
  dialog.addEventListener('close', () => {
    if (dialog === $('drawer')) $('rail').append($('course'));
    if (dialog === $('result') && (timed || round.complete)) resume();
  });
}
for (const button of document.querySelectorAll('.dismiss')) button.addEventListener('click', () => button.closest('dialog').close());
$('menu').onclick = () => {
  $('drawer').append($('course'));
  $('drawer').showModal();
};
for (const button of document.querySelectorAll('.tips')) button.addEventListener('click', () => $('guide').showModal());
$('tabHelp').onclick = () => $('tabGuide').showModal();

/** @type {ReturnType<typeof createRound>} */
let round;
/** @type {ReturnType<typeof timedRound>|null} */
let timed;
/** @type {ReturnType<ReturnType<typeof createBoard>['load']>} */
let draw;
let frame;
let lastBeat = -1;
let strumming = false;
let preferPicking = false;
let switching = false;
const input = guitarInput({
  onStrike: strike,
  onChange(status) {
    if (!round || $('result').open) return;
    if (timed && status !== 'connected') resume();
    if (switching) {
      changes.status(status === 'connected', status === 'connecting');
      return;
    }
    if (timed) return;
    if (lessons[current].chord && status !== 'connecting') {
      const useStrums = status === 'connected' && !preferPicking && !round.index;
      if (strumming !== useStrums) { changeMode(useStrums); return; }
    }
    $('pace').disabled = strumming && status !== 'connected';
    ready(status === 'connected');
  },
});

const changes = createChanges({ reference, start: startTime, stop: resume });
const guitar = createSampler('../sound/guitar.json', {
  onStatus(status) {
    document.documentElement.dataset.sound = status;
    $('hear').disabled = status !== 'ready';
    changes.soundReady(status === 'ready');
    if (status === 'failed') warning('Guitar recordings couldn’t load. You can still play the exercise.');
  },
  onBlocked() {
    if (timed) resume();
    guitar.disconnect();
    warning('Sound couldn’t start. Tap again to retry.');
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

function warning(text) {
  $('warning').textContent = text;
  $('warning').hidden = !text;
}

// The transport owns all note starts, including the short spread of a strum.
function reference(positions) {
  if (document.documentElement.dataset.sound !== 'ready' || !guitar.unlock()) return;
  warning('');
  const preview = guitarPreview(positions);
  input.suppress(preview.duration + 0.6 + guitar.latency());
  transport.load(preview);
  transport.setHands({ right: true });
  transport.setMetronome({ enabled: false, countIn: 0 });
  transport.play();
}

$('hear').onclick = () => {
  const { steps } = lessons[current];
  reference(strumming ? steps : [steps[round.index]]);
};

const board = createBoard(step => {
  if (!timed && (!input.connected || strumming)) reference([step]);
  if (!strumming) strike(step);
});

$('strumMode').onclick = () => {
  preferPicking = false;
  if (!strumming) changeMode(true);
};
$('pickMode').onclick = () => {
  preferPicking = true;
  if (strumming) changeMode(false);
};

function changeMode(enabled) {
  const lesson = lessons[current];
  strumming = enabled;
  input.setStrumming(enabled);
  $('pickMode').setAttribute('aria-pressed', String(!enabled));
  $('strumMode').setAttribute('aria-pressed', String(enabled));
  const label = enabled ? 'Hear ' + lesson.chord + ' on guitar' : 'Hear note on guitar';
  $('hear').title = $('hear').ariaLabel = label;
  $('intro').textContent = enabled ? lesson.strum : lesson.intro;
  $('beatCue').textContent = enabled
    ? 'Count four clicks, then strum the chord once per click for four beats.'
    : lesson.steps.some(s => s.move) ? 'Count four clicks, then land one note per click. Let the string ring through each move.'
    : 'Count four clicks, then play one note per click as the bar fills.';
  round = createRound(lesson.steps, enabled ? lesson.chord : undefined);
  resume();
}

function lessonHeading() {
  const lesson = lessons[current];
  $('chapter').textContent = 'Lesson ' + String(current + 1).padStart(2, '0') + '  /  ' + lesson.chapter;
  $('title').textContent = lesson.title;
  $('guideTitle').textContent = lesson.title;
  $('tips').replaceChildren(...lesson.tips.map(tip => html('li', {}, tip)));
  if (lesson.chord) $('pairLink').querySelector('span').textContent =
    'Practice changing between ' + lesson.chord + ' and ' + partner(lesson.chord);
  course();
}

function select(index) {
  current = index;
  const lesson = lessons[index];
  if (location.hash && location.hash !== '#changes') history.replaceState(null, '', '#' + lesson.id);
  save();
  lessonHeading();
  changeMode(!!lesson.chord && input.connected && !preferPicking);
}

function enterChanges() {
  if (switching) return;
  if (timed) resume();
  transport.pause();
  switching = true;
  input.setStrumming(true);
  $('practice').hidden = true;
  $('changePractice').hidden = false;
  $('changeLink').setAttribute('aria-current', 'page');
  $('chapter').textContent = 'Guitar 101  /  Rhythm';
  $('title').textContent = $('guideTitle').textContent = 'Chord changes';
  $('tips').replaceChildren(...[
    'Choose two chords. The thick E is on the left of each box. A circle means open and a cross means skip that string. Finger 1 is your index finger.',
    'Switch silently a few times. Keep any shared fingers planted. Use the speakers to hear each shape on its own.',
    'Count four clicks, then strum down on each beat. After the last stroke on one shape, move your fingers as your picking hand comes back up.',
    'Use headphones with the mic. Aim to land the first strum after every switch on time. Then try two strums per chord, then one.',
  ].map(tip => html('li', {}, tip)));
  course();
  changes.setup();
  changes.status(input.connected, input.connecting);
  $('title').focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function leaveChanges() {
  if (!switching) return;
  if ($('changeResult').open) $('changeResult').close();
  if (timed) resume();
  transport.pause();
  switching = false;
  $('practice').hidden = false;
  $('changePractice').hidden = true;
  $('changeLink').removeAttribute('aria-current');
  lessonHeading();
  const lesson = lessons[current];
  if (lesson.chord && !round.index && strumming !== (input.connected && !preferPicking)) {
    changeMode(input.connected && !preferPicking);
    return;
  }
  $('intro').textContent = strumming ? lesson.strum : lesson.intro;
  input.setStrumming(strumming);
  resume();
}

$('changeLink').onclick = () => { if ($('drawer').open) $('drawer').close(); };
$('pairLink').onclick = () => changes.setup(lessons[current].chord);
const linkedLesson = () => lessons.findIndex(lesson => '#' + lesson.id === location.hash);
window.addEventListener('hashchange', () => {
  if (location.hash === '#changes') return enterChanges();
  leaveChanges();
  const index = linkedLesson();
  if (index >= 0 && index !== current) select(index);
});

function feedback(text, state = '') {
  $('feedback').textContent = text;
  $('feedback').className = state;
}

function ready(listening) {
  if (strumming) {
    feedback(listening ? 'Strum once and let the strings ring.' : 'Use mic to check a strum, or tap the speaker to hear the chord.');
    return;
  }
  if (lessons[current].steps.some(s => s.move)) {
    feedback(listening ? 'Play through each move. The mic checks pitch only.' : 'Tap each landing or use your mic to check pitch.');
    return;
  }
  feedback(listening ? 'Pluck one string, then quiet it before the next.' : 'Tap the glowing note or use your mic to play.');
}

function showClock(active) {
  const lesson = lessons[current];
  for (const id of ['menu', 'tuner', 'tabHelp', 'restart', 'hear']) $(id).hidden = active;
  $('mic').hidden = active && !input.connected;
  $('course').inert = active;
  for (const button of document.querySelectorAll('.tips')) button.toggleAttribute('disabled', active);
  if (switching) return;
  $('pairLink').hidden = active || !lesson.chord;
  draw = board.load(lesson, strumming ? (active ? STRUM_BEATS : 1) : 0);
  $('chordModes').hidden = !lesson.chord || active;
  $('streak').hidden = strumming && !active;
  $('ticks').parentElement.hidden = strumming && !active;
  $('pace').disabled = strumming && !input.connected;
  $('timing').hidden = !active;
  $('pace').querySelector('span').textContent = active ? 'Stop' : 'Play in time';
}

function resume() {
  cancelAnimationFrame(frame);
  transport.pause();
  timed = null;
  showClock(false);
  if (switching) { changes.reset(input.connected); return; }
  if (round.complete) round = createRound(lessons[current].steps, strumming ? lessons[current].chord : undefined);
  draw(round);
  ready(input.connected);
}

function strike(input, delay = 0) {
  if (document.querySelector('dialog[open]')) return;
  if (timed) {
    const state = timed.strike(input, elapsed() - delay);
    if (state) updateTime(state, input.chord);
    return;
  }
  if (switching) return;
  const result = round.strike(input);
  if (result === 'ignored') return;
  draw(round);
  if (round.complete) {
    finish();
  } else if (strumming) {
    const { chord, steps } = lessons[current];
    const heard = input.chord ? 'Heard ' + input.chord + '.' : 'Couldn’t hear the full chord.';
    feedback(heard + ' Try ' + chord + ' from string ' + steps[0].string + '.', 'wrong');
  } else if (result === 'wrong') {
    const played = 'midi' in input ? 'Heard ' + pitchName(input.midi) :
      'String ' + input.string + (input.fret ? ', fret ' + input.fret : ', open');
    const target = lessons[current].steps[round.index];
    feedback(played + '. Try string ' + target.string + (target.fret ? ', fret ' + target.fret : ' open') + '.', 'wrong');
  } else {
    const next = lessons[current].steps[round.index];
    feedback(next.move ? 'Keep it ringing. Leave the pick still.' :
      round.streak ? 'Got it! Follow the next note.' : 'That’s it. Keep going!', 'good');
  }
}

$('restart').onclick = () => changeMode(strumming);
$('speed').oninput = () => { $('bpm').value = $('speed').value; };
$('pace').onclick = () => {
  if (timed) resume();
  else $('tempo').showModal();
};
$('begin').onclick = startTime;
function startTime() {
  $('tempo').close();
  if (!guitar.unlock()) return;
  warning('');
  timed = switching ? changes.begin(input.connected) : timedRound(lessons[current], Number($('speed').value), strumming);
  transport.load(timed.score);
  transport.setHands({ left: false, right: false });
  transport.setMetronome({ enabled: true, countIn: 1 });
  lastBeat = -1;
  showClock(true);
  if (!switching) {
    $('pace').focus({ preventScroll: true });
    $('board').scrollIntoView({ block: 'nearest' });
    draw(timed);
  }
  transport.play();
  tick();
}

const elapsed = () => guitar.now() - guitar.latency() - transport.startTime;
function tick() {
  if (!timed || timed.complete) return;
  const time = elapsed(), beats = time * timed.score.bpm / 60;
  if (switching) {
    changes.tick(beats);
    if (!changes.scored) {
      if (time >= timed.score.duration) finish();
      else frame = requestAnimationFrame(tick);
      return;
    }
  } else {
    const beat = Math.floor(beats);
    if (beat !== lastBeat) {
      lastBeat = beat;
      if (beat < 0) feedback('Count in · ' + clamp(5 + beat, 1, 4) + ' of 4');
      if (beat === 0) feedback(strumming ? 'Strum once per click' : 'Play now · One note per click');
    }
    $('pulse').style.transform = 'scaleX(' + (beats - beat) + ')';
  }
  // Backdate strums to the first pick attack before expiring the beat.
  const grace = switching || strumming ? 0.45 : 0.15;
  const missed = timed.advance(time - (input.connected ? grace : 0));
  if (missed) updateTime(missed);
  if (timed && !timed.complete) frame = requestAnimationFrame(tick);
}

function updateTime(state, heard = null) {
  if (switching) {
    changes.mark(timed, state, heard);
    if (timed.complete) finish();
    return;
  }
  draw(timed);
  if (timed.complete) { finish(); return; }
  const label = { missed: 'Missed · Keep going', wrong: strumming ? 'Check the chord' : 'Wrong note', early: 'Early', late: 'Late', onTime: 'On time!' };
  feedback(label[state], state === 'onTime' ? 'good' : 'wrong');
}

function finish() {
  if (switching) {
    const result = timed;
    resume();
    changes.finish(result);
    return;
  }
  if (!markPracticeDay()) $('storage').hidden = false;
  cancelAnimationFrame(frame);
  transport.pause();
  const { title, id, takeaway, chord } = lessons[current];
  $('resultName').textContent = title + (timed ? ' · ' + timed.score.bpm + ' BPM' : '');
  if (timed) {
    const { onTime, missed, early, late, wrong } = timed.stats;
    $('resultTitle').textContent = 'Rhythm results';
    $('stats').textContent = onTime + ' of ' + timed.stats.total + ' on time · ' + early + ' early · ' + late + ' late · ' +
      missed + ' missed · ' + wrong + ' wrong';
    $('review').textContent = missed || wrong || early || late ? 'Try a slower tempo or review the notes at your own pace.' : takeaway;
    $('next').replaceChildren('Back to practice', icon('next'));
  } else {
    if (strumming) strummed.add(id);
    else best.set(id, Math.max(best.get(id) || 0, round.accuracy));
    save();
    course();
    const done = completedCount() === lessons.length;
    $('resultTitle').textContent = done ? 'Guitar 101 complete' : 'Lesson complete';
    if (strumming) {
      const attempts = round.mistakes ? 'after ' + (round.mistakes + 1) + ' tries' : 'on your first try';
      $('stats').textContent = 'Heard ' + chord + ' ' + attempts + '.';
    } else {
      $('stats').textContent = round.accuracy + '% first try · ' + round.bestStreak + ' best streak · ' + best.get(id) + '% best score';
    }
    $('review').textContent = takeaway;
    const next = following();
    $('next').replaceChildren(next < 0 ? 'Practice chord changes' : 'Next · ' + lessons[next].title, icon('next'));
  }
  $('result').showModal();
}
function following() {
  return current < lessons.length - 1 ? current + 1 : lessons.findIndex(lesson => !completed(lesson.id));
}
$('next').onclick = () => {
  $('result').close();
  if (timed) { resume(); return; }
  const next = following();
  if (next < 0) { resume(); location.hash = 'changes'; }
  else { select(next); window.scrollTo(0, 0); }
};
$('retry').onclick = () => {
  $('result').close();
  if (timed) { resume(); $('tempo').showModal(); }
  else changeMode(strumming);
};
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && timed && !$('result').open) resume();
});
function leave() {
  if (timed && !$('result').open) resume();
  transport.pause();
  guitar.hush();
}
document.addEventListener('visibilitychange', () => { if (document.hidden) leave(); });
window.addEventListener('pagehide', leave);
const linked = linkedLesson();
select(linked < 0 ? current : linked);
if (location.hash === '#changes') enterChanges();
