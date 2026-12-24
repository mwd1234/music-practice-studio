import { macBeta, paired } from './studio-mode.js';
import { createBackup } from './ui/backup.js';

const welcome = /** @type {HTMLDialogElement} */ (document.getElementById('welcome'));
document.getElementById('help').onclick = () => welcome.showModal();

if (paired) {
  document.getElementById('pairedConnection').hidden = false;
  for (const label of document.querySelectorAll('[data-paired]')) label.textContent = label.getAttribute('data-paired');
} else if (document.querySelector('meta[name="piano-library"][content="local"]')) {
  document.getElementById('studioBackup').hidden = false;
  createBackup();
} else {
  document.getElementById('storage').textContent = macBeta ? 'Library unavailable' : 'Browser storage only';
}
