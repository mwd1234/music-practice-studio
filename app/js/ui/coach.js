// A timed pass has its own tempo and playhead. It leaves the reader's place,
// the note-by-note attempt and the saved playback speed alone.
import { $, clamp } from './dom.js';
import { createRhythm } from '../engine/rhythm.js';
import { createTransport } from '../engine/transport.js';
import { createRunView } from './note-run.js';
import { showMiss, showMissedNotes } from './missed-notes.js';
import { createAssistance } from './assistance.js';
import { createExpression } from './expression.js';

/** @typedef {import('../music/song.js').Score} Score */
/** @typedef {import('../music/song.js').ScoreNote} Note */
/** @typedef {import('../engine/practice.js').PracticeHand} Hand */
/** @typedef {{from: number, to: number}} Range */

/**
 * @param {object} controls
 * @param {Parameters<typeof createTransport>[0]} controls.audio
 * @param {() => {score: Score, rate: number, range: Range, hand: Hand, label: string}} controls.passage
 * @param {() => boolean} controls.prepare
 * @param {() => void} controls.update
 * @param {() => void} controls.restore
 * @param {(measure: number, tempo: number) => void} controls.review
 * @param {(step:import('../engine/rhythm.js').MissedStep, settings:{bpm:number,game:boolean,single:boolean})=>void} controls.transition
 * @param {(bpm:number)=>ReturnType<typeof import('../engine/assistance.js').assistanceFor>} controls.progress
 * @param {(stats: ReturnType<ReturnType<typeof createRhythm>['finish']>, bars: import('../history.js').BarResult[], tempo:number, seconds:number, run?:import('../history.js').Run, assistance?:number, skills?:import('../history.js').Attempt['skills']) => void} controls.complete
 * @param {()=>boolean} controls.mic
 * @param {(notes: Note[]) => void} controls.target
 * @param {ReturnType<typeof import('../prefs.js').createPrefs>} controls.prefs
 */
export function createCoach({ audio, passage, prepare, update, restore, review, transition, progress, complete, target, prefs, mic }) {
  const track = createTransport(audio);
  const setup = $('rhythmDialog');
  const result = $('rhythmResult');
  const button = $('rhythmRound');
  /** @type {ReturnType<typeof createRhythm>|null} */
  let round = null;
  /** @type {ReturnType<typeof createRunView>|null} */
  let view = null;
  let game = false, chords = false;
  let tempo = 0, min = 0, max = 0;
  /** @type {number|undefined} */
  let level;
  const assistance = createAssistance({ prefs, progress: () => progress(tempo), style });
  let timer = null;
  const elapsed = () => audio.clock() - (audio.latency?.() ?? 0) - track.startTime;
  const expression = createExpression({ elapsed, passage, mic });
  const bars = () => Math.max(1, prefs.get().countIn);

  function speed(value) {
    tempo = clamp(Math.round(value), min, max);
    $('roundSpeed').textContent = `${tempo} BPM`;
    $('roundDown').disabled = tempo === min;
    $('roundUp').disabled = tempo === max;
  }
  $('roundDown').onclick = () => { speed(tempo - 5); assistance.render(); };
  $('roundUp').onclick = () => { speed(tempo + 5); assistance.render(); };

  function style(run) {
    game = run;
    $('staffMode').setAttribute('aria-pressed', String(!run));
    $('runMode').setAttribute('aria-pressed', String(run));
    $('singleRow').hidden = !run || !chords || $('fadeHints').checked;
    $('roundInstructions').textContent = run
      ? 'Play each note as its bottom edge touches the green line. A clean hit scores 100 points. Early, late or corrected hits score 40.'
      : 'Listen to the count-in, then play the highlighted notes as the line reaches them. Keep going if you miss one.';
    $('roundInput').textContent = mic()
      ? 'Mic on · Use headphones for the click.' + (chords && ($('singleRow').hidden || !$('singleNotes').checked)
        ? ' Play chords together. Unclear notes get a retry without breaking your streak.' : '')
      : 'Use the on-screen keys, or connect a mic or MIDI keyboard in Learn.';
  }
  $('staffMode').onclick = () => assistance.manual(false);
  $('runMode').onclick = () => assistance.manual(true);
  $('singleNotes').onchange = () => style(game);

  function open(run = false) {
    const { label, rate, score, hand, range } = passage();
    chords = score.steps.some(s => s.measure >= range.from && s.measure <= range.to &&
      new Set(s.notes.filter(n => hand === 'both' || n.hand === hand).map(n => n.midi)).size > 1);
    $('singleNotes').checked = false;
    $('accompanyRow').hidden = hand === 'both' || !score.notes.some(n =>
      n.hand !== hand && n.measure >= range.from && n.measure <= range.to);
    min = Math.max(10, Math.round(score.bpm * 0.35));
    max = Math.round(score.bpm * 2);
    speed(score.bpm * rate);
    $('roundRange').textContent = label;
    assistance.open(run);
    resume();
  }

  function resume(completed = false) {
    $('changeComplete').hidden = !completed;
    assistance.render();
    const silent = !prefs.get().volume || !prefs.get().clickVolume;
    $('startRhythm').textContent = `Start · ${bars()}-bar ${silent ? 'silent ' : ''}count-in`;
    setup.showModal();
    setup.scrollTop = 0;
  }

  function mode(active) {
    document.body.classList.toggle('timing', active);
    document.body.classList.toggle('noteRun', !!view);
    $('runScore').hidden = $('roll').hidden = !view;
    button.querySelector('span').textContent = active ? 'Stop' : 'Rhythm';
    button.querySelector('use').setAttribute('href', active ? '#i-stop' : '#i-pulse');
    button.title = active ? 'Stop rhythm practice' : 'Practice rhythm';
    button.setAttribute('aria-label', button.title);
    const { score, rate } = passage();
    $('lessonTempo').querySelector('span').textContent = `${active ? tempo : Math.round(score.bpm * rate)} BPM`;
    button.setAttribute('aria-haspopup', active ? 'false' : 'dialog');
    for (const id of ['listen', 'hear', 'restart']) $(id).disabled = active;
  }

  function start() {
    if (!prepare()) return;
    const { score, range, hand } = passage();
    const rate = tempo / score.bpm;
    level = assistance.start();
    const single = !$('singleRow').hidden && $('singleNotes').checked;
    round = createRhythm(score, { ...range, hand, rate, single });
    expression.start(round, rate);
    view = game ? createRunView(round, score, score.measures[range.from].start, rate) : null;
    result.close();
    setup.close();
    mode(true);
    const accompany = !$('accompanyRow').hidden && $('accompany').checked;
    const notes = accompany ? score.notes
      .filter(n => n.hand !== hand && n.measure >= range.from && n.measure <= range.to)
      .map(n => ({ ...n, velocity: n.velocity * 0.8 })) : [];
    track.load({ ...score, notes, duration: score.measures[range.to].end });
    track.setSustain(prefs.get().sustain);
    track.setRate(rate);
    track.setMetronome({ enabled: true, countIn: bars() });
    track.seek(score.measures[range.from].start);
    track.play();
    $('rhythm').textContent = tempo + ' BPM · ' + (level !== undefined ? 'Fade hints · Level ' + (level + 1) + ' of 4'
      : single ? 'Top notes only' : game ? 'Note Run' : 'Keep the beat going.');
    target(round.remaining);
    feedback(level === 3 ? 'Follow the score. Feedback at the end.' : 'Count along, then play.');
    timer = setInterval(tick, 20);
    update();
  }

  function stop() {
    if (!round) return;
    clearInterval(timer);
    expression.stop();
    track.pause();
    round = null;
    view = null;
    level = undefined;
    assistance.stop();
    mode(false);
    $('cue').removeAttribute('data-grade');
    restore();
    update();
  }

  function feedback(message, grade = '') {
    if ($('cue').dataset.grade !== grade) $('cue').dataset.grade = grade;
    if ($('cue').textContent !== message) $('cue').textContent = message;
  }
  /** @param {ReturnType<typeof round.press>} response */
  function report(response, midi = null) {
    if (!response || response.kind === 'ignored' || level === 3) return;
    const { kind } = response;
    view?.report(kind, midi);
    if (kind === 'uncertain') feedback('Mic unclear · Streak kept', kind);
    else if (kind === 'missed') showMiss(round.misses.at(-1), mic());
    else if (kind === 'wrong') feedback('Wrong key · Try again.', kind);
    else if (kind === 'partial') {
      const left = new Set(round.remaining.map(note => note.midi)).size;
      feedback(left === 1 ? 'One key left' : left + ' keys left', kind);
    } else if (kind === 'onTime') feedback('On time', kind);
    else if ('offsetMs' in response) feedback(`${Math.abs(response.offsetMs)} ms ${kind}`, kind);
    target(round.remaining);
  }
  function tick() {
    if (!round) return;
    // Let the pitch detector finish classifying strikes made just before a
    // window shuts. Rendering stays on the audible beat, never this deadline.
    const seconds = elapsed() - (mic() ? 0.18 : 0);
    if (seconds >= round.endTime) { finish(); return; }
    if (level !== 3 && seconds >= 0 && !$('cue').dataset.grade && !round.done) {
      if (round.time - seconds > 0.3) feedback('Wait for the line.');
      else feedback('Play with the beat.', 'ready');
    }
    report(round.advance(seconds));
  }

  function finish() {
    const { score, label } = passage();
    const stats = round.finish();
    const { onTime, total, early, late, missed, wrong, hardest } = stats;
    const barResults = round.bars, seconds = Math.round(round.endTime);
    const run = view ? round.run : undefined;
    const skills = round.skills;
    expression.finish();
    const unclear = round.unclear.length;
    const completedLevel = level;
    const settings = { bpm: tempo, game, single: run?.single ?? false };
    showMissedNotes(score, round.misses, mic(), measure => review(measure, tempo),
      step => transition(step, settings), round.unclear);
    stop();
    $('rhythmResultTitle').textContent = run ? 'Note Run complete' : 'Rhythm check';
    $('runSummary').hidden = !run;
    if (run) $('runSummary').textContent = run.points.toLocaleString() + ' pts · Best streak ' + run.best
      + (run.single ? ' · Top notes only' : '');
    $('onTime').textContent = total ? `${onTime} of ${total} on time` : 'The mic needs another listen';
    $('micUnclear').hidden = !unclear;
    $('micUnclear').textContent = unclear ? unclear + ' unclear ' + (unclear === 1 ? 'step' : 'steps')
      + ' · Excluded from scoring. This round won’t change your practice history.' : '';
    $('roundSummary').textContent = `${label} · ${tempo} BPM`;
    for (const [name, count] of Object.entries({ early, late, missed, wrong })) $(name + 'Count').textContent = String(count);
    const clean = hardest === null;
    $('advice').textContent = unclear ? 'Check the highlighted notes or retry with a lighter pedal. Play the keys of each chord together.'
      : clean && completedLevel !== undefined ? 'Every step landed on time. Keep the same steady pulse.'
      : clean ? 'Every step landed on time. Try it again without key hints, or take it up a little.'
      : missed && mic() ? 'The mic may miss quiet or overlapping notes. Check the notes by measure and try the tricky spots slowly.'
      : missed === total ? 'Listen once and count along. Then play just the first beat of each measure before adding the other notes.'
      : missed && missed >= early + late ? 'Some notes went by before you caught them. Try the hardest measure at your own pace, then return to the beat.'
      : early > late ? 'You tended to rush. Count out loud through the longer notes and wait for the next beat.'
      : late > early ? 'You tended to land late. Move your fingers into place a beat ahead and let the click guide your attack.'
      : wrong ? 'Find the keys slowly first. Then play the same pattern with the beat.'
      : 'Count the spaces between clicks out loud. Try a slower pass, keeping the same space between beats.';
    $('reviewRhythm').hidden = clean;
    if (!clean) {
      $('reviewRhythm').textContent = `Review measure ${score.measures[hardest].number} at your pace`;
      $('reviewRhythm').onclick = () => { result.close(); review(hardest, tempo); };
    }
    const next = clamp(clean ? tempo + 5 : tempo - 5, min, max);
    $('slowerRhythm').hidden = !!unclear || next === tempo;
    $('slowerRhythm').textContent = `Try ${next} BPM`;
    $('slowerRhythm').onclick = () => { speed(next); start(); };
    $('guidedRhythm').hidden = $('dailyRhythm').hidden = true;
    if (!unclear) complete(stats, barResults, tempo, seconds, run, completedLevel, skills);
    const promote = assistance.result(!!unclear);
    $('retryRhythm').onclick = () => {
      if (promote !== undefined) assistance.advance(promote);
      start();
    };
    result.showModal();
    result.scrollTop = 0;
  }

  $('startRhythm').onclick = start;
  return {
    open, stop, resume, expression,
    uncertain(midis, delay) { round?.uncertain(midis, elapsed() - delay); },
    micTargets(delay = 0) { return round?.notesAt(elapsed() - delay) ?? []; },
    draw(hints) { if (view) view.draw(elapsed(), hints); },
    press(midi, delay = 0, id, velocity) {
      if (!round) return;
      const seconds = elapsed() - delay;
      const notes = round.notesAt(seconds);
      const response = round.press(midi, seconds);
      expression.press(id, midi, velocity, seconds, notes, response.kind);
      if (level !== 3 && response.kind === 'ignored' && seconds >= 0 && round.time - seconds > 0.3) {
        feedback('Wait for the line.');
      } else report(response, midi);
    },
    get active() { return !!round; },
    get assistance() { return level; },
    get position() { return Math.min(track.position(), track.duration - 1e-4); },
    get notes() { return level === 3 ? [] : round?.remaining; },
    get beat() { return track.beat; },
  };
}
