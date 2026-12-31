// Self-paced practice and one-pass demonstrations. The player's transport stays
// paused at its original position, with its loop, speed and hand settings intact.
import { macBeta } from '../studio-mode.js';
import { $, html } from './dom.js';
import { createCoach } from './coach.js';
import { createTransition } from './transition.js';
import { assistanceFor } from '../engine/assistance.js';
import { createGuided, nextLabel, rangeName, stageNames } from './guided.js';
import { createHistory } from './history.js';
import { createDaily } from './daily.js';
import { createToday } from './today.js';
import { createFingering } from './fingering.js';
import { createPracticeLog } from '../practice-log.js';
import { advancePlan, around, focusFor, makePlan, passage, practiceTempo, resumePlan } from '../engine/adaptive.js';
import { createPractice } from '../engine/practice.js';
import { createTransport, TAIL } from '../engine/transport.js';
import { pitchLabel, spellMidi, MIDDLE_C } from '../music/pitch.js';
import { TPQ } from '../music/song.js';

/** @typedef {{from: number, to: number}} Range */
/** @typedef {import('../engine/practice.js').PracticeHand} Hand */
/** @typedef {import('../music/song.js').Score} Score */
/** @typedef {import('../history.js').Plan} Plan */
/** @typedef {import('../history.js').Attempt} Attempt */

const fingers = ['', 'thumb', 'index finger', 'middle finger', 'ring finger', 'little finger'];
const handName = { both: 'All notes', left: 'Left hand', right: 'Right hand' };

/** @param {import('../music/song.js').ScoreNote[]} notes */
function instruction(notes, reveal) {
  const hands = new Set(notes.map(n => n.hand));
  if (hands.size > 1) {
    if (notes.every(n => n.midi === notes[0].midi)) return 'Both hands share this key. Press it once.';
    if (notes.length === 2 && notes[0].finger && notes[0].finger === notes[1].finger) {
      return notes[0].finger === 1 ? 'Play both thumbs together.' : `Play both ${fingers[notes[0].finger]}s together.`;
    }
    return 'Use both hands. One key at a time is fine.';
  }
  const { hand, finger, midi } = notes[0];
  if (notes.length > 1) return `Play the chord with your ${hand} hand.`;
  if (midi === MIDDLE_C && reveal) return `Find middle C with your ${hand} ${fingers[finger] || 'hand'}.`;
  if (finger) return `Use your ${hand} ${fingers[finger]} (${finger}).`;
  if (reveal && Math.abs(midi - MIDDLE_C) === 12) return `One octave ${midi < MIDDLE_C ? 'below' : 'above'} middle C.`;
  return `Play with your ${hand} hand.`;
}

function correction(played, distance, attempts) {
  const direction = distance > 0 ? 'right' : 'left';
  const count = Math.abs(distance);
  if (count === 12) return `${played} · Try one octave ${direction}.`;
  if (count === 1) return `${played} · Try the next key ${direction}.`;
  if (attempts > 1) return `${count} keys ${direction}, counting black keys too.`;
  return `${played} is too ${distance > 0 ? 'low' : 'high'}. Move ${direction}.`;
}

/** @param {import('../music/song.js').ScoreNote[]} notes @param {import('../music/song.js').ScoreMeasure} measure */
function rhythm(notes, measure) {
  const { tick, endTick } = notes[0];
  if (endTick > measure.tick + measure.ticks || notes.some(n => n.endTick !== endTick)) return 'Listen for the rhythm.';
  const beats = (endTick - tick) / (TPQ * 4 / measure.time[1]);
  if (beats === 0.5) return 'Hold for half a beat.';
  if (beats === 1.5) return 'Hold for 1½ beats.';
  if (Number.isInteger(beats)) return `Hold for ${beats} ${beats === 1 ? 'beat' : 'beats'}.`;
  return 'Listen for the rhythm.';
}

/**
 * @param {object} controls
 * @param {()=>Promise<{id:string,title:string,inspect:()=>Promise<Score>,choose:()=>Promise<void>}[]>} controls.repertoire
 * @param {(message:string)=>void} controls.notice
 * @param {() => {score: Score, measure: number, loop: Range|null, rate: number, sustain: boolean, beginner?: {title: string, open: () => Promise<void>}}} controls.player
 * @param {() => boolean} controls.prepare
 * @param {(bpm:number)=>void} controls.tempo
 * @param {()=>void} controls.unmute
 * @param {() => void} controls.update
 * @param {(notes: import('../music/song.js').ScoreNote[]) => void} controls.preview
 * @param {Pick<Parameters<typeof createTransport>[0], 'clock'|'latency'|'output'>} controls.audio
 * @param {ReturnType<typeof import('../input/midi.js').createMidiInput>} controls.midi
 * @param {ReturnType<typeof import('./listening.js').createListening>} controls.mic
 * @param {(map:Map<number,number>|null)=>void} controls.setFingering
 * @param {ReturnType<typeof import('../prefs.js').createPrefs>} controls.prefs
 */
export function createLearning({ player, prepare, tempo, unmute, update, preview, audio, midi, mic, prefs, setFingering, repertoire, notice }) {
  /** @type {ReturnType<typeof createPractice>|null} */
  let session = null;
  /** @type {Range} */
  let range;
  /** @type {Hand} */
  let hand = 'both';
  /** @type {Hand} */
  let choice;
  /** @type {Range[]} */
  let options;
  let hints = true;
  /** @type {{previous:boolean, helped:boolean}|null} */
  let recall = null;
  /** @type {ReturnType<typeof createTransition>|null} */
  let drill = null;
  /** @type {()=>void} */
  let restorePassage;
  let lastPosition = 0;
  const journal = createPracticeLog();
  const fullRounds = id => journal.recent(id).filter(attempt => !attempt.run?.single);
  const daily = createDaily({ player, journal, run: next => runPlan(next, true) });
  createToday({ player, repertoire, prepare, notice, journal, daily, drill(insight) {
    const { score } = player();
    const next = makePlan(score, insight, insight.hand, insight.focus, insight.bpm, insight.mode, insight.hand);
    if (!next) { error('The passage has changed. Choose another measure.'); return; }
    runPlan({ ...next, stage: 2 });
    if (insight.mode === 'learn') $('cue').textContent = insight.tip;
  } });
  const fingersUI = createFingering({ player, prefs, change(map) {
    setFingering(map);
    if (session) render();
  } });
  $('openDaily').onclick = daily.open;
  $('openFingering').onclick = () => fingersUI.open(options[$('passage').selectedIndex], choice, session?.current?.tick);
  $('editFingers').onclick = () => {
    if (recall) recall.helped = true;
    stopDemo();
    fingersUI.open(range, hand, session.current.tick);
  };
  /** @type {Plan|null} */
  let plan = null;
  /** @type {()=>void} */
  let backToSheet;
  let originalTempo = 0;
  let activeMs = 0, lastPress = 0;
  const currentTempo = () => Math.round(player().score.bpm * player().rate);
  const demo = createTransport({ ...audio, onChange() {
    if (demo.ended) { render(); update(); }
  } });
  const dialog = $('learnDialog');
  const result = $('resultDialog');
  const coach = createCoach({
    audio, prepare, update, prefs,
    mic: () => mic.connected,
    passage() {
      const { score, rate } = player();
      return { score, rate, range, hand, label: `${rangeName(score, range)} · ${handName[hand]}` };
    },
    restore: render,
    review: (measure, bpm) => reviewProblem(measure, bpm),
    transition: practiceChange,
    progress: bpm => assistanceFor(journal.recent(player().score.song.id), { ...range, hand, total: session.total, bpm }),
    complete(stats, bars, bpm, seconds, run, assistance, skills) {
      if (run) {
        const best = journal.recent(player().score.song.id).reduce((max, a) => (
          a.run?.single === run.single && a.bpm === bpm && a.hand === hand && a.from === range.from && a.to === range.to
            && a.total === stats.total ? Math.max(max, a.run.points) : max
        ), 0);
        if (best) $('runSummary').textContent += run.points > best ? ' · New best!' : ' · Best ' + best.toLocaleString() + ' pts';
      }
      const next = record({ ...range, hand, mode: 'rhythm', total: stats.total, correct: stats.onTime,
        bpm, seconds, hardest: stats.hardest, bars, hints: assistance === undefined ? hints : assistance < 3, run, assistance, skills });
      const button = $('guidedRhythm');
      button.hidden = !next || daily.active;
      if (daily.active) {
        $('advice').textContent = daily.nextLabel();
        return;
      }
      if (!next) return;
      $('slowerRhythm').hidden = true;
      if (next.stage === 3) {
        $('advice').textContent = 'Two clean rhythm passes through your phrase. Try a faster tempo or finish here.';
      }
      button.textContent = action(next);
      button.onclick = () => {
        $('rhythmResult').close();
        runPlan(repeatOrAdvance(next));
      };
    },
    target: timedTarget,
  });

  function timedTarget(notes) {
    const level = coach.assistance;
    showTarget(level === 3 ? [] : notes, level === undefined ? hints : level < 2);
  }

  // Temporarily swap just the matcher and the visible range. The original
  // lesson, timed settings, guided plan and daily task stay in place.
  function practiceChange(step, settings) {
    const saved = { session, range, hand, activeMs, bpm: currentTempo() };
    restorePassage = () => {
      stopDemo();
      drill.close();
      drill = null;
      restorePassage = undefined;
      ({ session, range, hand, activeMs } = saved);
      tempo(saved.bpm);
      setMode(true);
      render();
      update();
    };
    drill = createTransition(player().score, step, { ...range, hand, ...settings }, returnToRound);
    tempo(player().score.bpm * drill.demo.rate);
    startDrillPass();
  }

  function startDrillPass() {
    ({ session, range, hand } = drill);
    lastPress = 0;
    setMode(true);
    render();
    update();
  }

  function returnToRound(completed = false) {
    restorePassage();
    coach.resume(completed);
  }

  function returnToPage() {
    const callback = backToSheet;
    backToSheet = undefined;
    callback?.();
  }

  /** @param {Omit<Attempt,'at'|'id'>} data */
  function record(data) {
    const { score } = player();
    const next = data.plan ?? (plan && !data.run?.single ? advancePlan(score, plan, data) : undefined);
    // A plain Retry repeats this passage even when the recommendation changes.
    // Carry the first success forward, never a streak from before a mistake.
    if (plan && !data.plan && next) {
      plan = { ...plan, mode: data.mode, bpm: data.bpm, streak: next.streak };
    }
    journal.record(score.song.id, { ...data, plan: daily.active && !data.plan ? undefined : next });
    daily.recorded(data.mode);
    prefs.setSong(score.song.id, { round: undefined });
    return next;
  }
  const guide = createGuided({
    prepare, prefs, audio, unmute, run: runPlan, record,
    cancel() {
      if (dialog.open) showSuggestions();
      else if (!session) returnToPage();
    },
  });
  const history = createHistory({
    practice(bar, selected, bpm) {
      const { score } = player();
      const speed = bpm ?? currentTempo();
      showPlan(makePlan(score, around(score, bar), selected, bar, speed)
        ?? makePlan(score, { from: bar, to: bar }, selected, bar, speed));
    },
    async clear() {
      const { id } = player().score.song;
      await journal.clear(id);
      prefs.setSong(id, { round: undefined });
      showSuggestions();
    },
  });
  $('openHistory').onclick = async () => {
    const { score } = player(), id = score.song.id;
    $('openHistory').disabled = true;
    try {
      await journal.refresh(id);
      if (player().score === score && dialog.open) {
        showSuggestions();
        history.open(score, journal.recent(id), journal.location(id));
      }
    } finally { $('openHistory').disabled = false; }
  };
  $('guided').onclick = () => {
    const { score } = player(), selected = options[$('passage').selectedIndex];
    const focus = focusFor(fullRounds(score.song.id), selected, choice);
    showPlan(makePlan(score, selected, choice, focus, currentTempo()));
  };
  /** @param {Plan|null} next */
  function showPlan(next) {
    if (!next) {
      if (backToSheet) returnToPage();
      else error('Choose a passage with playable notes.');
      return;
    }
    stopDemo();
    guide.open(player().score, next);
  }
  /** @param {Plan} next */
  function runPlan(next, forToday = false) {
    if (!forToday) daily.leave();
    if (next.mode === 'manual') { showPlan(next); return; }
    const target = passage(next);
    begin(target, target.hand, next, forToday && daily.recall);
    if (next.mode === 'rhythm') coach.open();
  }
  function reviewProblem(focus, bpm) {
    const { score } = player();
    const next = makePlan(score, plan ?? range, plan?.hand ?? hand, focus, bpm, 'learn', hand);
    if (next) runPlan(next);
  }
  /** @param {Plan} next @returns {Plan} */
  function repeatOrAdvance(next) {
    if (next.stage !== 3) return next;
    return { ...next, stage: 2, bpm: practiceTempo(player().score, next.bpm + 5) };
  }
  /** @param {Plan} next */
  function action(next) {
    if (next.stage === 3) {
      const faster = repeatOrAdvance(next).bpm;
      return faster > next.bpm ? 'Try ' + faster + ' BPM' : 'Repeat phrase';
    }
    if (next.streak) return 'One more clean pass';
    return nextLabel(player().score, next) + (next.mode === 'rhythm' ? ' · ' + next.bpm + ' BPM' : '');
  }

  function error(message = '') {
    $('lessonError').textContent = message;
    $('lessonError').hidden = !message;
  }

  function configure() {
    const { score } = player();
    const { from, to } = options[$('passage').selectedIndex];
    const notes = score.notes.filter(n => n.measure >= from && n.measure <= to);
    if (choice !== 'both' && !notes.some(n => n.hand === choice)) choice = 'both';
    for (const button of $('practiceHands').children) {
      const value = button.dataset.hand;
      button.disabled = value !== 'both' && !notes.some(n => n.hand === value);
      button.setAttribute('aria-pressed', String(choice === value));
    }
    const attempt = createPractice(score, { from, to, hand: choice });
    $('openFingering').disabled = $('playRun').disabled = $('guided').disabled = $('startLesson').disabled = !attempt.total || attempt.outOfRange;
    $('startLesson').textContent = session && range.from === from && range.to === to && hand === choice ? 'Resume learning' : 'Start learning';
    if (!attempt.total) error('There are no new notes here. Choose another passage.');
    else if (attempt.outOfRange) error('Some notes are outside the 88 piano keys. Choose another hand or passage.');
    else error();
  }

  function showSuggestions() {
    const { score, beginner } = player(), id = score.song.id;
    const rounds = fullRounds(id);
    $('dailyCount').textContent = daily.summary();
    const resume = session ? (daily.active ? null : plan) : resumePlan(score, rounds);
    const latest = rounds[0];
    const previous = latest ? (latest.mode === 'learn' && latest.to < score.measures.length
      ? { ...latest, firstTry: latest.correct } : undefined)
      : prefs.song(id, { measures: score.measures.length, duration: score.duration }).round;
    const suggested = !session && previous && recommendation(score, previous);
    const button = $('recommend');
    const progress = button.querySelector('small'), title = button.querySelector('strong');
    button.hidden = !suggested && !resume;
    $('beginner').hidden = !beginner || !!session || !button.hidden;
    if (resume && (session || latest?.plan || latest?.mode === 'rhythm')) {
      progress.textContent = (session || latest?.plan ? 'Resume' : 'Suggested review') +
        ' · ' + resume.streak + ' of 2 clean passes · ' + resume.bpm + ' BPM';
      title.textContent = nextLabel(score, resume);
      button.onclick = () => showPlan(resume);
    } else if (suggested) {
      const { target, action } = suggested;
      progress.textContent = `Last round · ${previous.firstTry}/${previous.total} first try`;
      const side = previous.hand === 'both' ? '' : ` · ${handName[previous.hand]}`;
      title.textContent = `${action} · ${rangeName(score, target)}${side}`;
      button.onclick = () => {
        if (previous.hardest === null) begin(target, previous.hand);
        else {
          const retry = makePlan(score, previous, previous.hand, previous.hardest, latest?.bpm ?? currentTempo(), 'learn', previous.hand);
          if (retry) runPlan(retry);
        }
      };
    }
    const where = journal.location(id);
    const notice = $('historyNotice');
    notice.hidden = !journal.limited(id);
    notice.textContent = id.startsWith('session:') ? (macBeta ? 'Practice for this unsaved piece lasts for this session.' : 'Practice for this unsaved piece stays in this tab.') : where;
  }

  function setup(event) {
    // Keep a short drill intact when adjusting mic or MIDI settings.
    if (event?.currentTarget === $('lessonOptions')) restorePassage?.();
    stopDemo();
    // A link to the practice room has no user gesture to unlock audio.
    if (event) prepare();
    if (mic.connected) mic.refreshCalibration();
    $('learnTitle').textContent = drill ? 'Practice inputs' : 'Practice room';
    if (drill) {
      showMidi(midi.state);
      $('startLesson').disabled = false;
      $('startLesson').textContent = 'Resume change';
      dialog.showModal();
      return;
    }
    const { score, loop, measure, beginner } = player();
    choice = session ? hand : 'both';
    options = [];
    $('passage').replaceChildren();
    const add = (passage, name = '') => {
      const label = rangeName(score, passage);
      $('passage').append(new Option(name ? `${label} · ${name}` : label, String(options.length)));
      options.push(passage);
    };
    if (session) add(range, 'Current');
    if (loop) add(loop, 'Current loop');
    add({ from: measure, to: Math.min(measure + 3, score.measures.length - 1) });
    if (measure + 1 < score.measures.length) add({ from: measure, to: measure });
    for (const section of score.song.sections ?? []) add({ from: section.from - 1, to: section.to - 1 }, section.name);
    add({ from: 0, to: score.measures.length - 1 }, 'Whole piece');
    $('passageTitle').textContent = score.song.title;
    showSuggestions();
    journal.refresh(score.song.id).then(() => {
      if (dialog.open && score === player().score) showSuggestions();
    });
    if (beginner) $('beginner').querySelector('strong').textContent = `Start with ${beginner.title}`;
    $('beginner').onclick = async () => {
      $('beginner').disabled = true;
      try {
        await beginner.open();
        const { score } = player();
        const first = score.song.sections?.[0];
        if (dialog.open) begin(first ? { from: first.from - 1, to: first.to - 1 } : { from: 0, to: score.measures.length - 1 }, 'both');
      } catch (e) { error(e instanceof Error ? e.message : String(e)); }
      finally { $('beginner').disabled = false; }
    };
    configure();
    showMidi(midi.state);
    dialog.showModal();
  }

  $('passage').onchange = configure;
  for (const button of $('practiceHands').children) button.onclick = () => { choice = button.dataset.hand; configure(); };
  function startSelection() {
    if (drill) { dialog.close(); return; }
    const next = options[$('passage').selectedIndex];
    if (session && hand === choice && next.from === range.from && next.to === range.to) dialog.close();
    else begin(next, choice);
  }
  $('startLesson').onclick = startSelection;
  $('playRun').onclick = () => {
    startSelection();
    coach.open(true);
  };
  $('lessonOptions').onclick = $('inputSettings').onclick = $('micLive').onclick = setup;
  $('learn').onclick = event => session ? leave() : setup(event);
  dialog.onclose = () => {
    if (!dialog.open && !session) { midi.disconnect(); mic.disconnect(); }
  };

  function showMidi({ status, name }) {
    const on = ['connecting', 'waiting', 'connected'].includes(status);
    $('midiStatus').textContent = {
      off: '', unsupported: '',
      connecting: 'Connecting…', waiting: 'Plug in a keyboard to begin.', connected: name,
      denied: 'Access denied. Check site permissions.', error: 'Connection failed. Reconnect your keyboard.',
    }[status];
    $('connectMidi').disabled = !midi.supported;
    $('connectMidi').setAttribute('aria-pressed', String(on));
    $('connectMidi').querySelector('span').textContent = !midi.supported ? 'MIDI unavailable' : on ? 'Stop MIDI' : 'Use MIDI';
    $('monitorRow').hidden = !on;
    $('inputSettings').textContent = status === 'connected' ? 'MIDI connected' : status === 'waiting' ? 'Waiting for MIDI' : 'Inputs';
  }
  $('connectMidi').onclick = () => {
    if (['waiting', 'connected', 'connecting'].includes(midi.state.status)) midi.disconnect();
    else { mic.disconnect(); midi.connect(); }
  };

  function setMode(active) {
    document.body.classList.toggle('learning', active);
    document.body.classList.toggle('practiceLeft', active && hand === 'left');
    document.body.classList.toggle('practiceRight', active && hand === 'right');
    $('learn').querySelector('span').textContent = active ? 'Exit' : 'Learn';
    $('learn').setAttribute('aria-label', active ? 'Exit practice' : 'Learn');
    $('learn').querySelector('use').setAttribute('href', active ? '#i-close' : '#i-book');
    $('learn').setAttribute('aria-haspopup', active ? 'false' : 'dialog');
  }

  function endRecall() {
    if (!recall) return;
    hints = recall.previous;
    recall = null;
    document.body.classList.remove('recalling');
    $('guide').setAttribute('aria-checked', String(hints));
    fingersUI.setHints(hints);
  }

  /** @param {Range} next @param {Hand} selected @param {Plan} [guided] */
  function begin(next, selected, guided, testMemory = false) {
    const { score } = player();
    const practice = createPractice(score, { ...next, hand: selected });
    if (!practice.total || practice.outOfRange) return;
    stopDemo();
    prepare();
    endRecall();
    if (testMemory) {
      recall = { previous: hints, helped: false };
      hints = false;
      document.body.classList.add('recalling');
      $('guide').setAttribute('aria-checked', 'false');
    }
    if (!guided || (daily.recall && !testMemory)) daily.leave();
    if (guided && !plan) originalTempo = currentTempo();
    if (plan && !guided) tempo(originalTempo);
    plan = guided ?? null;
    if (plan) tempo(plan.bpm);
    range = { from: next.from, to: next.to };
    hand = selected;
    session = practice;
    activeMs = 0;
    lastPress = performance.now();
    dialog.close();
    result.close();
    setMode(true);
    $('lessonRange').textContent = rangeName(score, range);
    const label = rangeName(score, range);
    $('lessonRange').dataset.short = label.replace(/^Measure/, 'Bar');
    $('lessonRange').dataset.numbers = label.replace(/^Measures? /, '');
    $('lessonOptions').setAttribute('aria-label', `${rangeName(score, range)}, ${handName[hand]}. Change practice settings`);
    fingersUI.start(score, hints);
    render();
    update();
  }

  function leave(restorePage = true) {
    if (!restorePage) backToSheet = undefined;
    if (!session) return;
    restorePassage?.();
    coach.stop();
    demo.pause();
    session = null;
    endRecall();
    daily.leave();
    fingersUI.stop();
    mic.disconnect();
    if (plan) tempo(originalTempo);
    plan = null;
    midi.disconnect();
    prepare();
    setMode(false);
    update();
    if (restorePage) returnToPage();
  }

  function showTarget(notes, reveal) {
    $('target').replaceChildren();
    for (const side of ['left', 'right']) {
      const group = notes.filter(n => n.hand === side);
      if (!group.length || demo.playing) continue;
      const names = reveal ? group.map(n => pitchLabel(n.pitch)).join(' ') : '';
      const chip = html('span', { className: 'chip ' + side }, html('b', {}, side === 'left' ? 'L' : 'R'), names);
      chip.setAttribute('aria-label', `${handName[side]} ${names}`);
      $('target').append(chip);
    }
  }

  function render(message = '') {
    if (coach.active) { timedTarget(coach.notes); return; }
    if (!session || session.done) return;
    const { score } = player();
    const notes = session.remaining;
    lastPosition = session.current.start;
    const reveal = !demo.playing && (hints || session.mistakes >= 2);
    showTarget(notes, reveal);
    $('cue').textContent = demo.playing ? 'Listen to the rhythm. Your turn is next.' : message ||
      (recall && !reveal ? 'Read the staff. Turn on hints if needed.' : instruction(fingersUI.withFingers(notes), reveal));
    $('stepCount').textContent = demo.playing ? 'Listening' : `Step ${session.completed + 1} of ${session.total}`;
    const { measure, beat } = session.current;
    const onBeat = Number.isInteger(beat) ? ` · Beat ${beat}` : '';
    $('stepMeasure').textContent = `Measure ${score.measures[measure].number}${onBeat}`;
    const stage = daily.active ? daily.step + ' · ' : plan ? stageNames[plan.stage] + ' · ' + plan.streak + '/2 · ' : '';
    $('rhythm').textContent = stage + (demo.playing ? 'Listen for the rhythm.' : rhythm(notes, score.measures[measure]));
    $('progress').max = session.total;
    $('progress').value = session.completed;
    $('listen').querySelector('use').setAttribute('href', demo.playing ? '#i-pause' : '#i-play');
    $('listen').querySelector('span').textContent = demo.playing ? 'Stop' : 'Listen';
    $('listen').setAttribute('aria-label', demo.playing ? 'Stop listening' : 'Listen to this passage');
    $('hear').disabled = demo.playing;
    $('hear').querySelector('span').textContent = missingKeys().length > 1 ? 'Hear chord' : 'Hear note';
    drill?.render(demo.playing, currentTempo());
  }

  /** @param {Score} score @param {import('../prefs.js').Round} round */
  function recommendation(score, round) {
    const { hardest, hand } = round;
    let target = { from: round.from, to: round.to };
    let action = 'Repeat';
    if (hardest !== null) {
      target = { from: hardest, to: hardest };
      action = 'Review';
    } else {
      const note = score.notes.find(n => n.measure > round.to && (hand === 'both' || n.hand === hand));
      if (note) {
        const from = note.measure;
        const section = score.song.sections?.find(s => s.from === from + 1);
        const to = section ? section.to - 1 : Math.min(score.measures.length - 1, from + round.to - round.from);
        target = { from, to };
        action = 'Next';
      }
    }
    const practice = createPractice(score, { ...target, hand });
    return practice.total && !practice.outOfRange ? { target, action } : null;
  }

  function finish() {
    const { score } = player();
    const { firstTry, total, hardest } = session;
    const round = { from: range.from, to: range.to, hand, firstTry, total, hardest };
    const nextPlan = record({ ...range, hand, mode: 'learn', total, correct: firstTry, hardest,
      seconds: Math.round(activeMs / 1000), bars: session.bars, skills: session.skills,
      review: recall ? true : undefined, hints: recall ? recall.helped : hints, bpm: currentTempo() });
    endRecall();
    $('progress').value = total;
    $('accuracy').textContent = `${firstTry} of ${total} steps right on the first try`;
    $('resultRange').textContent = `${rangeName(score, range)} · ${handName[hand]}`;
    const next = recommendation(score, round);
    const advance = next && (next.target.from !== range.from || next.target.to !== range.to);
    $('suggestion').textContent = hardest !== null
      ? `Measure ${score.measures[hardest].number} needed the most tries. Listen once, then play it slowly.`
      : hints ? 'You found every key. Try again with key hints off to practice reading the score.' : 'You read every step correctly. Listen again and match the rhythm on your piano.';
    if (nextPlan) {
      $('suggestion').textContent = nextPlan.stage === 3
        ? 'Two clean passes through your phrase. Try it with the beat to check your timing.'
        : hardest !== null ? 'Take a moment with measure ' + score.measures[hardest].number + '. Your original passage is still saved.'
        : nextPlan.streak ? 'One clean pass. Repeat it once to move on.' : 'Two clean passes. Now put it back into the phrase.';
    }
    $('continueLesson').textContent = nextPlan?.stage === 3 ? 'Check rhythm at ' + nextPlan.bpm + ' BPM'
      : nextPlan ? action(nextPlan) : advance ? `${next.action} · ${rangeName(score, next.target)}` : 'Try without hints';
    if (daily.active) $('suggestion').textContent = daily.nextLabel();
    $('continueLesson').hidden = daily.active || (!nextPlan && !advance && (!hints || hardest !== null));
    $('withoutHints').hidden = daily.recall || !hints || hardest !== null || (!nextPlan && !advance);
    $('withoutHints').onclick = () => { setHints(false); begin(range, hand, plan); };
    $('continueLesson').onclick = () => {
      if (nextPlan) {
        if (nextPlan.stage === 3) {
          const timed = { ...nextPlan, stage: 2, mode: /** @type {const} */ ('rhythm') };
          runPlan(timed);
        } else runPlan(nextPlan);
        return;
      }
      if (hardest !== null) { reviewProblem(hardest, currentTempo()); return; }
      if (!advance) setHints(false);
      begin(advance ? next.target : range, hand);
    };
    result.showModal();
  }

  function press(midiNumber, delay = 0, id, velocity) {
    if (coach.active) { coach.press(midiNumber, delay, id, velocity); return; }
    if (!session || demo.playing || session.done) return;
    const now = performance.now();
    if (lastPress) activeMs += Math.min(30000, now - lastPress);
    lastPress = now;
    const response = session.press(midiNumber);
    if (response.kind === 'ignored') return;
    if (response.kind === 'complete') {
      if (!drill) finish();
      else if (drill.advance()) startDrillPass();
      else returnToRound(true);
      return;
    }
    if (response.kind === 'wrong') {
      const key = player().score.measures[session.current.measure].key;
      render(correction(pitchLabel(spellMidi(midiNumber, key)), response.distance, session.mistakes));
    } else render(response.kind === 'partial' ? 'Good. Add the remaining notes.' : '');
    update();
  }

  function setHints(on) {
    hints = on;
    if (recall) {
      recall.helped ||= on;
      document.body.classList.toggle('recalling', !on);
    }
    fingersUI.setHints(on);
    $('guide').setAttribute('aria-checked', String(on));
    render();
    update();
  }

  function stopDemo() {
    guide.stop();
    lastPress = 0;
    coach.stop();
    if (!demo.playing) return;
    demo.pause();
    render();
    update();
  }

  const includes = n => drill ? drill.includes(n) :
    n.measure >= range.from && n.measure <= range.to && (hand === 'both' || n.hand === hand);

  function listen() {
    if (coach.active || demo.playing) { stopDemo(); return; }
    if (!prepare()) return;
    if (recall) recall.helped = true;
    lastPress = 0;
    const { score, rate, sustain } = player();
    const excerpt = drill?.demo;
    const notes = excerpt?.notes ?? score.notes.filter(includes);
    demo.load({ ...score, notes, duration: excerpt?.duration ?? score.measures[range.to].end });
    const { metronome, countIn } = prefs.get();
    demo.setMetronome({ enabled: metronome, countIn: excerpt ? 0 : countIn });
    demo.setRate(rate);
    demo.setSustain(excerpt ? false : sustain);
    demo.seek(excerpt?.start ?? score.measures[range.from].start);
    demo.play();
    render();
    update();
  }

  // The close event is queued. A short retry may already have shown its own
  // result by the time the previous dialog's event arrives.
  result.onclose = () => { if (!result.open && session?.done) leave(); };
  $('listen').onclick = listen;
  $('rhythmRound').onclick = () => {
    if (coach.active) { coach.stop(); return; }
    if (recall) { endRecall(); daily.leave(); render(); update(); }
    stopDemo();
    prepare();
    coach.open();
  };
  $('tryRhythm').onclick = () => { begin(range, hand, plan); coach.open(); };
  const missingKeys = () => [...new Map(session.remaining.map(n => [n.midi, n])).values()];
  $('hear').onclick = () => {
    if (recall) recall.helped = true;
    preview(missingKeys());
  };
  $('restart').onclick = $('again').onclick = () => {
    if (recall) {
      begin(range, hand, plan, true);
      recall.helped = true;
      return;
    }
    if (!drill) { begin(range, hand, plan); return; }
    stopDemo();
    drill.restart();
    startDrillPass();
  };
  $('guide').onclick = () => setHints(!hints);

  return {
    press, leave, showMidi, listen, stopDemo, includes, uncertain: coach.uncertain, expression: coach.expression,
    openSetup() { setup(null); },
    micTargets(delay) {
      if (!session || demo.playing || session.done || document.querySelector('dialog[open]')) return null;
      const notes = coach.active ? coach.micTargets(delay) : session.targets;
      // Allow the matcher to see all overtones, but never advance into the
      // next self-paced step on a chord tone we already counted.
      const keys = [...new Set(notes.map(note => note.midi))];
      return { keys, remaining: coach.active ? keys : session.remaining.map(note => note.midi), timed: coach.active };
    },
    draw: () => coach.draw(coach.assistance !== undefined || hints),
    load: journal.refresh,
    studyBar(measure) { begin({ from: measure, to: measure }, 'both'); },
    forget(id) { journal.forget(id); fingersUI.forget(id); },
    fromSheet(bar, back) {
      const { score } = player();
      backToSheet = back;
      showPlan(makePlan(score, around(score, bar), 'both', bar, currentTempo())
        ?? makePlan(score, { from: bar, to: bar }, 'both', bar, currentTempo()));
    },
    get temporaryTempo() { return !!plan || !!drill; },
    get fingers() { return coach.assistance >= 2 || (recall && !hints) ? null : fingersUI.map; },
    get active() { return !!session; },
    get range() { return session && range; },
    get playing() { return demo.playing || coach.active; },
    get listening() { return demo.playing; },
    get ringing() { return demo.ended && prefs.get().sustain ? TAIL : 0.25; },
    get timing() { return coach.active; },
    get beat() { return coach.active ? coach.beat : demo.beat; },
    get position() { return coach.active ? coach.position : demo.playing ? demo.position() : session ? lastPosition : undefined; },
    get notes() { return coach.active ? coach.notes : demo.playing ? null : session?.remaining; },
    get showKeys() {
      if (coach.assistance !== undefined) return coach.assistance < 3;
      return !session || demo.playing || hints || (!coach.active && session.mistakes >= 2);
    },
  };
}
