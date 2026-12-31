import { macBeta, macMicPermission, macMicUnavailable } from '../studio-mode.js';
import { $ } from './dom.js';
import { createMicrophone } from '../input/microphone.js';
import { pitchLabel, spellMidi } from '../music/pitch.js';
import { createCalibrationDialog } from './calibrate.js';

/** @param {{midi:ReturnType<typeof import('../input/midi.js').createMidiInput>,
 * strike:(id:string,midi:number,velocity:number,delay:number)=>void,
 * targets:(delay:number)=>import('../input/microphone.js').MicTarget|null,
 * onUncertain?:(midis:number[],delay:number)=>void,
 * release:(id:string)=>void, key:()=>number, interrupted:()=>void}} controls */
export function createListening({ midi, strike, release, key, interrupted, targets, onUncertain }) {
  let previewTimer, quietUntil = 0, demo = false, preview = false, connected = false;
  let held = false;
  let lastHeard = -Infinity;
  /** @type {{keys:number[], strike:(result:import('../input/microphone.js').ChordStrike)=>void,
   * state:(status:import('../input/microphone.js').MicrophoneStatus|'preview')=>void, level:(n:number)=>void}|null} */
  let check = null;
  const mic = createMicrophone({ onPress: strike, onRelease: release, onReading: meter, onChange: show, targets, onUncertain });
  const calibration = createCalibrationDialog(mic);
  const toggle = $('connectMic'), live = $('micLive');
  function show({ status }) {
    const wasOn = connected;
    connected = status === 'connected';
    const waiting = status === 'connecting';
    toggle.setAttribute('aria-pressed', String(connected || waiting));
    toggle.disabled = !mic.supported;
    toggle.querySelector('span').textContent = connected ? 'Stop mic' : waiting ? 'Cancel mic' : 'Use mic';
    $('micStatus').textContent = {
      off: 'Tap the on-screen keys or connect your piano. Mic audio stays on this device and isn’t saved.',
      connecting: macBeta ? 'Allow microphone access when your Mac asks.' : 'Allow microphone access in your browser to test a note or chord.',
      connected: 'Try a note or chord. Use headphones for the click. Audio stays on this device and isn’t saved.',
      denied: macBeta ? macMicPermission : 'Mic access blocked. Allow the microphone for this site in your browser settings, then try again.',
      unsupported: macBeta ? macMicUnavailable : 'Microphone unavailable. Try localhost or HTTPS, or use the on-screen keys.',
      error: macBeta ? macMicUnavailable : 'No mic signal. Check your input device and browser permissions, then try again.',
    }[status];
    const lost = wasOn && !connected && (status !== 'off' || document.hidden);
    live.hidden = !(connected || waiting || lost);
    $('micTest').hidden = !connected;
    calibration.connected(connected);
    live.classList.toggle('offline', lost);
    if (connected) mic.mute(demo || preview || held);
    updateCheck();
    lastHeard = -Infinity;
    meter({ level: 0, midi: null, cents: 0 });
    if (waiting) $('micPitch').textContent = '…';
    if (lost) {
      $('micPitch').textContent = 'Off';
      interrupted();
    }
  }
  function meter({ level, midi, cents, pitches = [], pending = false }) {
    if (check) { check.level(level); return; }
    const testing = $('learnDialog').open || !connected;
    if (testing) {
      $('micLevel').style.transform = 'scaleX(' + level.toFixed(2) + ')';
      // A single-pitch estimate of a chord can briefly show a spurious
      // bass note. Wait for the full strike before naming it in the tester.
      if (pending) return;
    }
    const labels = pitches.map(n => pitchLabel(spellMidi(n, key())));
    const note = labels.join(' ');
    const detail = !note ? 'Play a note or chord' : pitches.length > 1 ? 'Estimated notes' :
      pitches[0] !== midi ? 'Estimated note' : Math.abs(cents) <= 10 ? 'Centered' :
      Math.abs(cents) + ' cents ' + (cents > 0 ? 'sharp' : 'flat');
    const text = (id, value) => { if ($(id).textContent !== value) $(id).textContent = value; };
    if (testing) {
      if (note) lastHeard = performance.now();
      // Keep short, staccato notes legible after the player lifts the key.
      if (!note && performance.now() - lastHeard < 950) text('micDetail', 'Last heard');
      else {
        $('micNote').classList.toggle('chord', pitches.length > 1);
        text('micNote', note || '—');
        text('micDetail', detail);
      }
    }
    text('micPitch', demo || preview || held ? 'Wait' : pitches.length > 1 ? pitches.length + ' keys' : note || 'On');
  }
  function updateCheck() {
    check?.state(connected && (demo || preview || held) ? 'preview' : mic.state.status);
  }
  function mute() {
    if (!connected) return;
    lastHeard = -Infinity;
    mic.mute(demo || preview || held);
    updateCheck();
    meter({ level: 0, midi: null, cents: 0 });
  }
  /** Several sounds can overlap. Wait for whichever rings the longest. */
  function wait(seconds) {
    const until = performance.now() + seconds * 1000;
    if (preview && until <= quietUntil) return;
    quietUntil = until;
    // Remember a preview even when permission arrives during its tail.
    preview = true;
    mute();
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => { preview = false; mute(); }, seconds * 1000);
  }
  function toggleMic() {
    if (connected || mic.state.status === 'connecting') mic.disconnect();
    else { midi.disconnect(); mic.connect(); }
  }
  toggle.onclick = toggleMic;
  show(mic.state);
  return {
    refreshCalibration: calibration.refresh,
    toggleMic,
    /** @param {typeof check} next */
    checkChord(next) {
      check = next;
      mic.checkChord(check);
      updateCheck();
    },
    disconnect() { mic.disconnect(); live.hidden = true; },
    get connected() { return connected; },
    localKeys(down) { held = down; mute(); },
    /** @param {boolean} playing @param {number} [ringing] Seconds its last notes ring on */
    demonstration(playing, ringing = 0) {
      if (playing === demo) return;
      demo = playing;
      if (playing) mute(); else wait(ringing + 0.35);
    },
    // Do not count the app's own note previews as a player's performance.
    preview: wait,
  };
}
