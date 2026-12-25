const menu = document.getElementById('menu');
const navigation = document.getElementById('navigation');
function toggleMenu(open) {
  menu.setAttribute('aria-expanded', String(open));
  navigation.classList.toggle('open', open);
}
menu.hidden = false;
menu.addEventListener('click', () => toggleMenu(!navigation.classList.contains('open')));
document.addEventListener('click', event => {
  if (!menu.contains(event.target)) toggleMenu(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && navigation.classList.contains('open')) {
    toggleMenu(false);
    menu.focus();
  }
});
document.addEventListener('focusin', event => {
  if (!navigation.contains(event.target) && !menu.contains(event.target)) toggleMenu(false);
});
matchMedia('(max-width: 720px)').addEventListener('change', () => toggleMenu(false));

const instruments = document.getElementById('instruments');
function showLesson(id) {
  for (const button of instruments.querySelectorAll('button')) {
    const active = button.dataset.view === id;
    button.setAttribute('aria-pressed', String(active));
    document.getElementById(button.getAttribute('aria-controls')).hidden = !active;
  }
}
for (const button of instruments.querySelectorAll('button')) {
  button.addEventListener('click', () => showLesson(button.dataset.view));
}
showLesson('piano');
instruments.hidden = false;

// Let the browser suggest a download. Never infer an Intel Mac from the
// "Intel" compatibility string shared by both Mac architectures.
const hint = document.getElementById('platformHint');
const downloads = document.getElementById('downloads');
async function suggestDownload() {
  const hints = navigator.userAgentData;
  const os = hints?.platform || navigator.platform || '';
  if (hints?.mobile || /iPhone|iPad|Android/i.test(navigator.userAgent)
      || (/Mac/.test(os) && navigator.maxTouchPoints > 1)) {
    hint.textContent = 'On a phone or tablet, choose Try online. Download these files on your computer.';
    return;
  }
  const mac = /Mac/i.test(os);
  const windows = /Win/i.test(os);
  if (!windows && !mac) return;
  let cpu;
  try { cpu = await hints?.getHighEntropyValues(['architecture', 'bitness']); }
  catch { /* All three choices stay available. */ }
  if (mac && !['arm', 'x86'].includes(cpu?.architecture)) {
    hint.textContent = 'On your Mac, open Apple menu → About This Mac and check the chip or processor.';
    return;
  }
  if (windows && (cpu?.architecture === 'arm' || cpu?.bitness === '32')) {
    hint.textContent = 'The Windows download is for x64. You can also use Try online in this browser.';
    return;
  }
  const target = document.getElementById(windows ? 'windows' : cpu.architecture === 'arm' ? 'silicon' : 'intel');
  if (downloads.contains(document.activeElement)) return;
  downloads.prepend(target);
  target.classList.add('suggested');
  hint.textContent = windows ? 'Windows x64 is listed first for your device.'
    : 'The first download matches the chip reported by your Mac.';
}
suggestDownload();

const setup = document.getElementById('setup');
for (const file of downloads.querySelectorAll('a')) {
  file.addEventListener('click', () => {
    setup.open = true;
    setup.scrollIntoView({ block: 'nearest' });
  });
}
