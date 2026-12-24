import { createBackup } from './ui/backup.js';

const welcome = /** @type {HTMLDialogElement} */ (document.getElementById('welcome'));
document.getElementById('help').onclick = () => welcome.showModal();

if (document.querySelector('meta[name="piano-library"][content="local"]')) {
  document.getElementById('studioBackup').hidden = false;
  createBackup();
} else {
  document.getElementById('storage').textContent = 'Browser storage only';
}
