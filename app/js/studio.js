import { macBeta, online, paired } from './studio-mode.js';
import { $, html } from './ui/dom.js';
import { createBackup } from './ui/backup.js';
import { releaseChecks } from './studio-updates.js';

const installed = document.querySelector('meta[name="studio-version"]')?.getAttribute('content');
const local = !online && !!document.querySelector('meta[name="piano-library"][content="local"]');
if (paired) {
  $('pairedConnection').hidden = false;
  $('storageLabel').textContent = 'Saved on your laptop';
  $('scannerHelp').textContent = 'Scans send your PDF or photo to your laptop. Open Set Up Scanner on the laptop first.';
  $('saveHelp').textContent = 'Your laptop stores your music and practice history. Leave Studio running there. Come back here to disconnect this device.';
} else if (local) {
  $('studioBackup').hidden = false;
  createBackup();
  if (macBeta) $('scannerHelp').hidden = true;
  else if (installed) {
    $('ipadHelp').hidden = false;
    $('ipadHelp').onclick = () => show('ipadGuide');
    setupUpdates(installed);
  }
} else {
  $('webLinks').hidden = $('getScanner').hidden = !online;
  $('onlineNote').hidden = !online;
  $('scannerHelp').hidden = true;
  $('storageLabel').textContent = macBeta ? 'Library unavailable' : 'Saved in this browser';
  $('saveHelp').textContent = 'Use the same browser and device to return to your saved pieces and progress. Private browsing and clearing site data can erase them. Keep your original files. The downloaded edition has a separate library.';
}

function show(id) {
  $(id).showModal();
  $(id).scrollTop = 0;
}

// Remember only the instrument picked here. Each player restores its own
// music and position. Do not cache personal details on a paired origin.
const lastKey = 'studio.instrument.v1';
function remember(instrument) {
  if (paired) return;
  try { localStorage.setItem(lastKey, instrument); } catch { /* Optional shortcut. */ }
}
function resume() {
  if (paired) return;
  try {
    const instrument = localStorage.getItem(lastKey);
    if (instrument !== 'Piano' && instrument !== 'Guitar') return;
    $('startHint').hidden = true;
    $('resume').href = $('open' + instrument).href;
    $('resume').textContent = 'Continue with ' + instrument + ' →';
    $('resume').hidden = false;
    $('setup' + instrument).checked = true;
  } catch { /* Both instrument links always work. */ }
}

function lessonPlan() {
  const guitar = $('setupGuitar').checked;
  const mic = $('setupMic').checked;
  const instructions = guitar ? [
    mic ? ['Choose ', 'Use mic', ' and allow access if prompted.'] : ['Tap the speaker to hear the first note, ', 'low E', '.'],
    mic ? ['Check your strings with ', 'Tuner', ', then return to the lesson.'] : ['Tap the ', 'highlighted spot', ' on the fretboard.'],
    mic ? ['Pluck the ', 'thickest string', ' once. Follow the next highlighted string.'] : ['Play the ', 'six open strings', ', then try the first fret.'],
  ] : [
    ['In Learn, select ', 'Right only', ' to practice one hand at a time.'],
    mic ? ['Choose ', 'Use mic', ', allow access and play one note to check the meter.'] : ['Choose ', 'Start learning', '. The music waits for you.'],
    mic ? ['Choose ', 'Start learning', ' and play the highlighted notes on your piano.'] : ['Tap the highlighted keys. Use ', 'Hear note', ' if you need a hint.'],
  ];
  $('lessonSteps').replaceChildren(...instructions.map(([before, control, after]) =>
    html('li', {}, before, html('strong', {}, control), after)));
  $('micNote').hidden = !mic;
  $('startGuide').href = guitar ? '../guitar/#open-strings' : '../index.html#learn';
  $('startGuide').textContent = guitar ? 'Meet the strings →' : 'Open Learn in Piano →';
}

$('openPiano').onclick = () => remember('Piano');
$('openGuitar').onclick = () => remember('Guitar');
$('startGuide').onclick = () => remember($('setupGuitar').checked ? 'Guitar' : 'Piano');
$('welcome').onchange = lessonPlan;
$('help').onclick = () => { lessonPlan(); show('welcome'); };
window.addEventListener('pageshow', resume);
resume();

function setupUpdates(version) {
  const checks = releaseChecks(version);
  const status = $('updateStatus'), button = $('checkUpdates'), automatic = $('autoCheck');
  const paint = () => {
    const offer = checks.offer;
    $('updates').classList.toggle('available', !!offer);
    $('updateLabel').textContent = offer ? 'Studio ' + offer.version + ' available' : 'Updates';
    $('updateOffer').hidden = !offer;
    if (offer) {
      $('updateLink').textContent = 'Get Studio ' + offer.version + ' on GitHub ↗';
      $('updateLink').href = offer.url;
    }
  };
  async function check() {
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = 'Checking GitHub…';
    const ok = await checks.check();
    paint();
    status.textContent = !ok ? 'Couldn’t check for updates. Try again when online.'
      : checks.offer ? 'A new version is ready.' : 'You’re up to date.';
    button.disabled = false;
  }
  $('updates').hidden = false;
  $('updates').onclick = () => show('updateDialog');
  $('currentVersion').textContent = 'Installed version ' + version;
  status.textContent = checks.offer ? 'A new version is ready.' : 'Check for a newer release.';
  automatic.checked = checks.enabled;
  automatic.onchange = () => {
    if (!checks.enable(automatic.checked)) {
      automatic.checked = false;
      status.textContent = 'Couldn’t save your preference. Check manually in this browser.';
    } else if (checks.due) check();
  };
  button.onclick = check;
  paint();
  if (checks.due) check();
}
