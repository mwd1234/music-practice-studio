import { macBeta } from '../studio-mode.js';
import { getGuitar, setGuitar } from '../guitar-store.js';
import { $, html } from './dom.js';
import { icon } from './guitar-board.js';
import { diagram } from './guitar-changes.js';
import { guitarMeter } from './guitar-input.js';
import { createStrumRecognizer } from '../input/guitar-chords.js';
import { calibrationSteps, createCalibration, validProfile } from '../input/guitar-calibration.js';

const key = 'calibration';

function loadProfile() {
  try {
    const profile = getGuitar(key);
    if (validProfile(profile)) return profile;
  } catch { /* Storage can be disabled or contain an older format. */ }
  return null;
}

// The dialog and the run share one mic. Recalibration always starts with
// the unmodified detector and leaves an existing profile intact until done.
export function calibrationDialog({ mic, prepare, shape, failures }) {
  const dialog = $('calibration');
  const start = $('calStart');
  const feedback = $('calFeedback');
  const steps = calibrationSteps.map(move => html('span', {}, icon(move)));
  $('calShape').append(diagram(shape));
  $('calSteps').append(...steps);
  let profile = loadProfile();
  const meter = guitarMeter($('calLevel'));
  let session, reader, hintAt, done;

  function showProfile() {
    $('calibrationStatus').textContent = profile ? 'Calibrated' : 'Calibrate guitar';
    $('calibrate').querySelector('use').setAttribute('href', profile ? '#i-check' : '#i-level');
    $('calReset').hidden = !profile || !!session;
  }

  function progress(count) {
    $('calProgress').textContent = count + ' of ' + steps.length + ' strums';
    steps.forEach((el, i) => {
      el.className = i < count ? 'accepted' : i === count && session ? 'current ' + calibrationSteps[i] : '';
      el.replaceChildren(icon(i < count ? 'check' : calibrationSteps[i]));
    });
    const move = calibrationSteps[count];
    const label = move === 'down' ? 'Down' : 'Up';
    $('calPrompt').className = move || '';
    $('calPrompt').replaceChildren(icon(move || 'check'), move ? label : 'Ready');
    $('calStrings').textContent = !move ? 'Six strums heard' : move === 'down' ? 'Thick E to thin E' : 'Thin E to thick E';
  }

  function reset() {
    done = false;
    showProfile();
    progress(0);
    $('calListening').hidden = true;
    start.disabled = false;
    start.textContent = profile ? 'Recalibrate' : 'Start calibration';
    feedback.textContent = profile ? 'Calibration is active. Repeat with a new guitar or mic to replace it.'
      : 'Press strings 5 and 4 at fret 2. Leave the other four strings open.';
  }

  function release() {
    reader = session = null;
    mic.disconnect();
    $('calListening').hidden = true;
  }

  function finish() {
    const next = session.profile;
    release();
    if (!next) {
      reset();
      feedback.textContent = 'The two directions sounded too similar. Try again with a slower sweep across all six strings.';
      return;
    }
    done = true;
    profile = next;
    try {
      setGuitar(key, profile);
      feedback.textContent = 'Calibrated. Free play and Strum Run will use your stroke speed and tone to help with close calls.';
    } catch {
      feedback.textContent = macBeta ? 'Calibration could only be saved for this session.' : 'Calibrated for this page. Your browser blocked saving, so reloading will clear this calibration.';
    }
    showProfile();
    progress(steps.length);
    start.textContent = 'Done';
  }

  function frame(samples, now, rate) {
    if (!session || !dialog.open) return;
    meter.update(samples, now, rate);
    reader ??= createStrumRecognizer(rate);
    const hit = reader(samples, now);
    if (!hit) {
      hintAt ??= now + 6;
      if (now > hintAt) {
        feedback.textContent = 'No clear strum yet. Move closer to the mic and let Em ring for a moment.';
        hintAt = Infinity;
      }
      return;
    }
    hintAt = null;
    const result = session.accept(hit);
    if (result === 'done' || result === 'similar') { finish(); return; }
    if (result === 'next') progress(session.count);
    const direction = calibrationSteps[session.count];
    feedback.textContent = {
      next: 'Got it. Quiet the strings, then strum ' + direction + '.',
      reversed: 'That sounded reversed. Try ' + direction + ' again.',
      chord: (hit.chord ? 'Heard ' + hit.chord + '. ' : '') + 'Hold Em and brush all six strings.',
      unclear: 'Try a slower sweep so the mic can hear the strings in order.',
    }[result];
  }

  function status(value) {
    if (!session) return;
    if (value === 'connected') {
      start.disabled = false;
      start.textContent = 'Cancel';
      $('calListening').hidden = false;
      feedback.textContent = 'Strum down once. Wait for the next arrow before you strum again.';
    } else if (failures[value]) {
      release();
      reset();
      feedback.textContent = failures[value];
    }
  }

  $('calibrate').onclick = () => {
    prepare();
    reset();
    dialog.showModal();
    start.focus({ preventScroll: true });
  };
  start.onclick = () => {
    if (done || session) { dialog.close(); return; }
    if (!mic.supported) { feedback.textContent = failures.unsupported; return; }
    session = createCalibration();
    meter.reset();
    hintAt = null;
    showProfile();
    progress(0);
    start.disabled = true;
    start.textContent = 'Connecting…';
    feedback.textContent = 'Allow microphone access to begin.';
    mic.connect();
  };
  $('calReset').onclick = () => {
    profile = null;
    reset();
    try {
      setGuitar(key, null);
      feedback.textContent = 'Calibration cleared. Both modes will use the standard settings.';
    } catch {
      feedback.textContent = macBeta ? 'Calibration off for this session. Storage is unavailable.' : 'Calibration off for this page. Browser storage is unavailable.';
    }
  };
  dialog.onclose = () => { if (session) release(); };
  showProfile();
  return {
    frame, status,
    get active() { return !!session; },
    get profile() { return profile; },
    close() {
      if (session) release();
      if (dialog.open) dialog.close();
    },
  };
}
