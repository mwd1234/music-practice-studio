// The active profile and an unsaved take are separate so a cancelled setup
// (including a hidden tab or disconnected device) can't overwrite a good one.
import { macBeta, paired, savedHere } from '../studio-mode.js';
import { $, html } from './dom.js';
import { calibrationKeys } from '../input/profile.js';
import { createCalibrationStore } from '../input/calibration-store.js';
import { sharedCalibration } from '../library.js';
import { accountId } from '../account.js';
import { isBlackKey, pitchLabel, spellMidi } from '../music/pitch.js';

const checkChord = [48, 60, 64, 67];
const name = midi => pitchLabel(spellMidi(midi));
const landmarks = [
  'One C below middle C. Look just left of two black keys.',
  'The G below middle C. Look between the first two of three black keys.',
  'Middle C, marked with a red dot.',
  'The E just above middle C. Look just right of two black keys.',
  'The G above middle C. Look between the first two of three black keys.',
  'One C above middle C. Look just left of two black keys.',
  'The E just above C5. Look just right of two black keys.',
  'The G above C5. Look between the first two of three black keys.',
];

function diagram() {
  const whites = new Map();
  for (let midi = 48; midi <= 83; midi++) {
    if (isBlackKey(midi)) continue;
    const key = html('span', { className: 'calWhite' });
    key.classList.toggle('sharp', isBlackKey(midi + 1));
    key.classList.toggle('middle', midi === 60);
    whites.set(midi, key);
  }
  $('calPiano').replaceChildren(...whites.values());
  return keys => {
    for (const [midi, key] of whites) {
      const lit = keys.includes(midi);
      key.classList.toggle('target', lit);
      key.classList.toggle('bass', lit && keys.length > 1 && midi < 60);
      key.textContent = lit || midi % 12 === 0 ? name(midi) : '';
    }
  };
}

function results(standard = null, personal = null) {
  function row(label, pitches) {
    const cells = checkChord.map(midi => {
      const hit = pitches?.includes(midi);
      const badge = html('span', { className: !pitches ? '' : hit ? 'found' : 'absent' },
        (!pitches ? '' : hit ? '✓ ' : '– ') + name(midi));
      badge.setAttribute('aria-label', name(midi) + (!pitches ? '' : hit ? ' heard' : ' not heard'));
      return badge;
    });
    return html('div', {}, html('strong', {}, label), ...cells);
  }
  $('calScores').replaceChildren(row('My piano', personal), row('Standard', standard));
  $('calCompareHint').textContent = personal
    ? '✓ Heard   ·   – Not heard. Let the sound fade, then try again or leave out one key.'
    : 'Optional check. Let all keys go, then play the highlighted chord together without the pedal.';
}

/** @param {ReturnType<typeof import('../input/microphone.js').createMicrophone>} mic */
export function createCalibrationDialog(mic) {
  const dialog = $('calibrationDialog');
  const light = diagram();
  const steps = calibrationKeys.map(() => html('span'));
  $('calibrationProgress').replaceChildren(...steps);
  const store = createCalibrationStore(sharedCalibration, paired ? null : undefined, accountId);
  let saved = store.current, draft = null, busy = false;
  if (store.shared) {
    $('profileScope').textContent = savedHere;
    $('calibrationPrivacy').textContent = paired
      ? 'Your laptop saves calibration measurements for all connected devices. Microphone audio stays on this device and isn’t saved.'
      : macBeta
      ? 'The Mac beta saves only calibration measurements on this Mac. Microphone audio stays on this device and isn’t saved.'
      : 'Your local library shares these measurements across browsers on this computer. Mic audio stays in this browser and isn’t saved.';
    $('forgetDescription').textContent = macBeta
      ? 'Remove this calibration from the Mac beta and return to standard recognition?'
      : 'Remove this calibration and return to standard recognition in all browsers using this local library?';
  }

  function apply() {
    saved = store.current;
    mic.setProfile(saved?.enabled ? saved.profile : undefined);
    $('profileSwitch').hidden = !saved;
    $('calibrationToggle').checked = !!saved?.enabled;
    $('calibrateMic').querySelector('span').textContent = saved ? 'Calibration' : 'Calibrate for my piano';
    $('profileScope').hidden = !store.shared || !saved;
  }

  function pending(value) {
    busy = value;
    for (const id of ['calibrationToggle', 'calibrateMic', 'saveCalibration', 'confirmForget', 'keepCalibration']) {
      $(id).disabled = value;
    }
  }

  async function refresh() {
    if (!store.shared || busy || dialog.open) return;
    pending(true);
    try {
      await store.refresh();
      apply();
      $('profileNotice').textContent = '';
    } catch {
      $('profileScope').hidden = true;
      $('profileNotice').textContent = 'Couldn’t check the shared calibration. Reconnect the mic to try again.';
    } finally { pending(false); }
  }
  apply();
  refresh();

  async function update(value) {
    if (busy) return;
    pending(true);
    $('calibrationError').hidden = true;
    let message = '';
    try {
      const result = await store.save(value);
      if (result === 'changed') {
        message = macBeta ? 'The saved calibration changed.' : 'The calibration changed in another browser.';
        if (dialog.open && draft) {
          $('calibrationError').textContent = message + ' Save again to replace it with these measurements.';
          $('calibrationError').hidden = false;
          return;
        }
        message += ' The latest settings are now loaded.';
      } else if (result === 'temporary') {
        message = macBeta ? 'Storage unavailable. This change lasts only for this session.' : 'Browser storage unavailable. This change lasts until you reload.';
      }
      if (dialog.open) dialog.close();
      apply();
    } catch {
      message = macBeta ? 'Couldn’t save calibration. Reopen Studio and try again.' : 'Couldn’t save to the shared library. Check the local server and try again.';
      if (dialog.open) {
        $('calibrationError').textContent = message;
        $('calibrationError').hidden = false;
      } else apply();
    } finally {
      $('profileNotice').textContent = message;
      pending(false);
    }
  }

  function section(active) {
    for (const id of ['calibrationIntro', 'calibrationSession', 'forgetPrompt']) $(id).hidden = id !== active;
    dialog.scrollTop = 0;
  }

  function summary(profile) {
    const hz = 440 * 2 ** (profile.cents / 1200);
    return '8 keys measured · A4 ≈ ' + hz.toFixed(1) + ' Hz';
  }

  function intro() {
    draft = null;
    $('calibrationError').hidden = true;
    section('calibrationIntro');
    dialog.dataset.phase = 'intro';
    $('calibrationStep').textContent = saved ? 'My piano · ' + (saved.enabled ? 'On' : 'Off') : 'Microphone setup';
    $('calibrationTitle').textContent = saved ? 'Piano calibration' : 'Calibrate for my piano';
    $('calibrationAbout').textContent = saved
      ? summary(saved.profile) + '. Test the saved settings or recalibrate if you change pianos or move the mic.'
      : 'Help the mic tell the notes in a chord apart. It’ll listen to the room, then guide you through eight keys on your piano.';
    $('beginCalibration').textContent = saved ? 'Recalibrate' : 'Start calibration';
    $('forgetCalibration').hidden = $('testProfile').hidden = !saved;
  }

  function compare(profile) {
    section('calibrationSession');
    dialog.dataset.phase = 'done';
    dialog.dataset.index = String(steps.length);
    $('calibrationStep').textContent = summary(profile);
    $('calibrationTitle').textContent = draft ? 'Your setup is ready' : 'Test your settings';
    $('calListening').hidden = $('calibrationProgress').hidden = true;
    $('calComparison').hidden = false;
    $('saveCalibration').hidden = !draft;
    $('cancelCalibration').textContent = draft ? 'Cancel' : 'Done';
    $('calHelp').textContent = 'L · C3 below middle C   /   R · C4, E4 and G4';
    light(checkChord);
    results();
    const ready = armed => { $('calKey').textContent = armed ? 'Try both hands' : 'Release all keys'; };
    ready(false);
    mic.compare(profile, checkChord, results, ready);
  }

  function showStep({ phase, index, heard, profile }, level) {
    if (!dialog.open) return;
    $('calLevel').style.transform = 'scaleX(' + level.toFixed(2) + ')';
    if (phase === 'done') {
      draft = profile;
      compare(draft);
      return;
    }
    if (dialog.dataset.phase === phase && dialog.dataset.index === String(index)) return;
    dialog.dataset.phase = phase;
    dialog.dataset.index = String(index);
    const current = phase === 'release' ? index - 1 : index;
    const key = name(calibrationKeys[current]);
    const room = phase === 'quiet' || phase === 'noisy';
    steps.forEach((dot, i) => {
      dot.className = i < index ? 'complete' : !room && i === current ? 'active' : '';
    });
    $('calibrationStep').textContent = room ? 'Room check' : 'Key ' + (current + 1) + ' of ' + steps.length;
    light(room ? [] : [calibrationKeys[current]]);
    const [title, help] = {
      quiet: ['Stay quiet for a moment', 'Measuring the background sound in your room.'],
      noisy: ['Too much background sound', 'Let the piano go quiet or find a quieter spot. We’ll retry automatically.'],
      ready: ['Play ' + key, landmarks[current]],
      hold: ['Hold ' + key, 'Keep just this key down for a moment.'],
      release: [key + ' captured', 'Lift your finger and let the sound fade.'],
      wrong: [heard ? 'Heard ' + name(heard) : 'Try one clear note', 'Release all keys, then play ' + key + ' by itself.'],
      clipping: ['Too loud', 'Release the key. Play more softly or move the mic a little farther away.'],
    }[phase];
    $('calKey').textContent = title;
    $('calHelp').textContent = help;
  }

  $('calibrateMic').onclick = () => { intro(); dialog.showModal(); };
  $('calibrationToggle').onchange = () => update({ ...saved, enabled: $('calibrationToggle').checked });
  $('beginCalibration').onclick = () => {
    section('calibrationSession');
    $('calibrationTitle').textContent = 'Listen to your piano';
    $('calListening').hidden = $('calibrationProgress').hidden = false;
    $('calComparison').hidden = $('saveCalibration').hidden = true;
    $('cancelCalibration').textContent = 'Cancel';
    showStep({ phase: 'quiet', index: 0, heard: null, profile: null }, 0);
    mic.calibrate(showStep);
  };
  $('testProfile').onclick = () => compare(saved.profile);
  $('saveCalibration').onclick = () => {
    if (!draft) return;
    update({ enabled: true, profile: draft });
  };
  $('forgetCalibration').onclick = () => {
    section('forgetPrompt');
    $('calibrationTitle').textContent = 'Forget calibration?';
    $('keepCalibration').focus();
  };
  $('keepCalibration').onclick = intro;
  $('confirmForget').onclick = () => update(null);
  $('cancelCalibration').onclick = () => dialog.close();
  dialog.onclose = () => {
    if (dialog.open) return;
    draft = null;
    apply();
  };

  return {
    refresh,
    connected(value) {
      $('pianoProfile').hidden = !value;
      if (!value && dialog.open) dialog.close();
      if (value) refresh();
    },
  };
}
