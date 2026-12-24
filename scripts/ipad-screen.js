// Served by the laptop's loopback control server only. Keep the one-time
// code out of URLs, clipboard text and persistent browser storage.
'use strict';

const element = id => document.getElementById(id);
function text(id, value) {
  const node = element(id);
  if (node.textContent !== value) node.textContent = value;
}
const time = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const qr = element('qr');
let qrFailed = false;
let timer;
let request;

function useQR(show) {
  element('instruments').toggleAttribute('hidden', show);
  qr.hidden = !show;
  text('first', show ? 'Scan with your iPad camera' : 'Open the link in Safari on your iPad');
  if (show && !qr.hasAttribute('src')) qr.setAttribute('src', '/qr.png');
  if (!show) qr.removeAttribute('src');
}

qr.onerror = () => {
  if (!qr.hasAttribute('src')) return;
  qrFailed = true;
  useQR(false);
};

function render(state, label, title, description) {
  const waiting = state === 'waiting';
  document.body.dataset.state = state;
  text('state', label);
  element('pair').hidden = !waiting;
  element('notice').hidden = waiting;
  element('footer').hidden = state === 'offline' || state === 'ended';
  text('reset', state === 'paired' ? 'Disconnect and get new code' : 'New code');
  if (waiting) return;
  text('title', title);
  text('description', description);
  for (const id of ['code', 'codeExpiry', 'address', 'copyStatus']) text(id, '');
  useQR(false);
}

function update({ url, code, paired, expires, codeExpires, locked, qr }) {
  if (!Number.isFinite(expires)) throw new Error('Missing session time');
  const now = Date.now();
  if (expires <= now) {
    render('ended', 'Sharing ended', 'Your session has ended', 'Start iPad sharing again on your laptop to reconnect.');
    return;
  }
  text('expiry', 'Sharing ends at ' + time(expires) + '.');
  if (paired) {
    render('paired', 'iPad paired', 'Ready to practice', 'Open your music library in Safari on your iPad. Stop sharing here when you finish practicing.');
  } else if (codeExpires <= now) {
    render('expired', 'Waiting for iPad', 'Your code expired', 'Choose New code below, then enter the fresh code in Safari on your iPad.');
  } else if (locked && codeExpires > now) {
    render('locked', 'Pairing locked', 'Get a new code', 'There were too many incorrect attempts. Choose New code below to try again.');
  } else {
    const link = new URL(url);
    if (link.protocol !== 'https:' || link.username || link.password || !Number.isFinite(codeExpires)
        || typeof code !== 'string' || !/^\d{8}$/.test(code)) throw new Error('Incomplete pairing details');
    if (element('address').textContent !== url) {
      qrFailed = false;
      useQR(false);
      text('copyStatus', '');
    }
    text('address', url);
    text('code', code.slice(0, 4) + ' ' + code.slice(4));
    text('codeExpiry', 'It expires at ' + time(Math.min(expires, codeExpires)) + '.');
    useQR(qr && !qrFailed);
    render('waiting', 'Waiting for iPad');
  }
}

element('copy').onclick = async () => {
  const address = element('address');
  const url = address.textContent;
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    if (address.textContent === url) text('copyStatus', 'Link copied');
  } catch {
    if (address.textContent !== url) return;
    window.getSelection()?.selectAllChildren(address);
    text('copyStatus', 'Press ⌘C or Ctrl+C to copy the link.');
  }
};

function pause() {
  clearTimeout(timer);
  request?.abort();
}

async function refresh() {
  pause();
  const controller = new AbortController();
  request = controller;
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch('/status', {
      cache: 'no-store', mode: 'same-origin', redirect: 'error', signal: controller.signal,
    });
    if (!response.ok) throw new Error('No connection');
    const status = await response.json();
    if (request === controller) update(status);
  } catch {
    if (request === controller) {
      render('offline', 'Connection lost', 'Studio is unavailable', 'Checking again automatically. If you stopped sharing, start a new session on your laptop to reconnect.');
    }
  } finally {
    clearTimeout(timeout);
    if (request === controller && document.body.dataset.state !== 'ended') timer = setTimeout(refresh, 2000);
  }
}

window.addEventListener('pagehide', () => {
  pause();
  request = null;
  render('offline', 'Connecting…', 'Opening Studio…', 'Checking the connection to your laptop.');
});
window.addEventListener('pageshow', refresh);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
