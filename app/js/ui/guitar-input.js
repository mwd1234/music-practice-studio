import { macBeta, macMicPermission, macMicUnavailable } from '../studio-mode.js';
import { $, html, clamp } from './dom.js';
import { createStrumRecognizer } from '../input/guitar-chords.js';
import { createMicrophone } from '../input/microphone.js';
import { guitarPitch, STRING_COUNT, stringName } from '../music/guitar.js';
import { tuningOffset } from '../engine/guitar.js';
import { pitchName } from './guitar-board.js';

const errors = {
  denied: macBeta ? macMicPermission : 'Mic access blocked. Allow it in your browser settings, or tap the fretboard.',
  unsupported: macBeta ? macMicUnavailable : 'Mic unavailable. Use localhost or HTTPS, or tap the fretboard.',
  error: 'No microphone signal. Check your input device or tap the fretboard.',
  connecting: macBeta ? 'Allow microphone access when your Mac asks. Audio stays on this device.' : 'Allow mic access in your browser. Audio stays on this device.',
};

// Refresh the visual meter at 20 Hz, independently of how often the
// recognizer needs a frame. The level is relative, not a decibel reading.
export function guitarMeter(fill) {
  let next = 0;
  return {
    reset() { next = 0; fill.style.transform = 'scaleX(0)'; },
    update(samples, now, rate) {
      if (now < next) return;
      let peak = 0;
      for (let i = samples.length - Math.round(rate * .05); i < samples.length; i++) {
        peak = Math.max(peak, Math.abs(samples[i]));
      }
      fill.style.transform = 'scaleX(' + Math.min(1, Math.sqrt(peak * 3)) + ')';
      next = now + .05;
    },
  };
}

export function guitarInput({ onStrike, onChange }) {
  let selected = STRING_COUNT, preview = false, timer;
  const tuning = $('tuning');
  let nextReading = 0;
  let strumming = false;
  /** @type {ReturnType<typeof createStrumRecognizer>|null} */
  let strums = null;
  const mic = createMicrophone({
    frameSeconds: 0.20,
    onFrame(samples, now, rate) {
      if (!strumming || tuning.open) return false;
      // Only one detector can grade a gesture. Discard any unfinished
      // attack when a dialog interrupts a chord or the lesson changes.
      if (preview || document.querySelector('dialog[open]')) {
        strums = null;
        return true;
      }
      strums ??= createStrumRecognizer(rate);
      const hit = strums(samples, now);
      if (hit) onStrike({ chord: hit.chord }, hit.delay);
      return true;
    },
    onPress: (_, midi, velocity, delay) => {
      if (!document.querySelector('dialog[open]') && !preview) onStrike({ midi }, delay);
    },
    onReading: meter, onRelease() {}, onChange: show,
  });
  const connected = () => mic.state.status === 'connected';
  const buttons = Array.from({ length: STRING_COUNT }, (_, i) => {
    const string = STRING_COUNT - i;
    const button = html('button', {
      ariaLabel: 'String ' + string + ' ' + pitchName(guitarPitch(string)),
      onclick: () => choose(string),
    }, html('small', {}, String(string)), stringName(string));
    $('strings').append(button);
    return button;
  });
  function choose(string) {
    selected = string;
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(STRING_COUNT - i === string)));
    meter({ midi: null, cents: 0 });
  }
  function show({ status }) {
    strums = null;
    const enabled = connected() || status === 'connecting';
    const text = connected() ? 'Stop mic' : enabled ? 'Cancel' : 'Use mic';
    for (const button of [$('mic'), $('tuningMic')]) {
      button.setAttribute('aria-pressed', String(enabled));
      button.querySelector('span').textContent = text;
      button.disabled = !mic.supported;
    }
    $('micStatus').hidden = status === 'off';
    $('micStatus').textContent = errors[status] || '';
    $('tuningInfo').textContent = errors[status] || 'The mic checks pitch on this device. No audio is saved. Tuning won’t count toward your lesson.';
    if (connected()) mic.mute(preview);
    meter({ midi: null, cents: 0 });
    onChange(status);
  }
  function meter({ midi, cents }) {
    const note = midi === null ? '' : pitchName(midi);
    if (connected()) {
      const message = preview ? 'Mic paused for guitar preview' :
        strumming && !tuning.open ? 'Listening · Strum the chord and let it ring' :
        'Listening · ' + (note || 'Pluck one string at a time');
      if ($('micStatus').textContent !== message) $('micStatus').textContent = message;
    }
    if (!tuning.open) return;
    const delta = tuningOffset(selected, midi, cents);
    const goal = pitchName(guitarPitch(selected));
    const label = note ? note + ' → ' + goal : goal;
    if ($('tuningNote').textContent !== label) $('tuningNote').textContent = label;
    $('needle').hidden = delta === null;
    $('needle').style.left = 50 + clamp(delta, -50, 50) + '%';
    const distance = Math.abs(delta);
    const centered = distance <= 8 && delta !== null;
    // Let the needle follow every frame without flooding the live region.
    const now = performance.now();
    if (note && !centered && now < nextReading) return;
    nextReading = note && !centered ? now + 350 : 0;
    $('tuningStatus').classList.toggle('good', centered);
    const message = !connected() ? 'Use the mic to check ' + goal :
      delta === null ? 'Pluck string ' + selected :
      centered ? 'In tune' : distance > 150 ? 'Check that you plucked string ' + selected :
      Math.round(distance) + ' cents ' + (delta < 0 ? 'flat · Tune up slightly' : 'sharp · Tune down slightly');
    if ($('tuningStatus').textContent !== message) $('tuningStatus').textContent = message;
  }
  $('mic').onclick = $('tuningMic').onclick = () => {
    if (connected() || mic.state.status === 'connecting') mic.disconnect();
    else mic.connect();
  };
  $('tuner').onclick = () => {
    strums = null;
    tuning.showModal();
    choose(selected);
  };
  tuning.addEventListener('close', () => meter({ midi: null, cents: 0 }));
  show(mic.state);
  return {
    get connected() { return connected(); },
    get connecting() { return mic.state.status === 'connecting'; },
    setStrumming(enabled) {
      strums = null;
      strumming = enabled;
      meter({ midi: null, cents: 0 });
    },
    suppress(seconds) {
      strums = null;
      clearTimeout(timer);
      preview = true;
      mic.mute(true);
      timer = setTimeout(() => {
        preview = false;
        mic.mute(false);
      }, seconds * 1000);
    },
  };
}
