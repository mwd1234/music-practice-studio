// Optional companion. ngrok receives only the pairing gateway's loopback port.
// The laptop dashboard has its own local-only listener and is never proxied.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { win32 } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createApp, markLocalPage, serveFile } from './serve.mjs';
import { defaultPort, identify, libraryPath } from './launcher-paths.mjs';
import { createGateway, createPairing, logoFiles, privacyHeaders } from './pairing.mjs';
import QRCode from './ipad-qr/index.js';
import levels from './ipad-qr/QRErrorCorrectLevel.js';

const host = '127.0.0.1';
const local = port => 'http://' + host + ':' + port;

// Playing on the iPad generates no keyboard or mouse activity on the Mac.
// Keep the display free to sleep. Both revocation and process exit release
// this assertion, including when a launcher exits without running cleanup.
/** @param {AbortSignal} signal */
export function preventIdleSleep(signal) {
  if (process.platform !== 'darwin' || signal.aborted) return;
  const hold = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { signal, stdio: 'ignore' });
  hold.on('error', () => {
    if (!signal.aborted) console.warn('Keep the Mac awake manually while you practice.');
  });
  hold.unref();
  return hold;
}

async function listen(server, port = 0) {
  server.listen(port, host);
  await once(server, 'listening');
  return server.address().port;
}

export async function isStudio(port) {
  // Never proxy another app on the configured port or confuse a private and
  // packaged installation. No saved scores are loaded for this check.
  for (const file of ['studio/index.html', 'songs/index.json']) {
    const res = await fetch(local(port) + '/' + file, { signal: AbortSignal.timeout(3000), redirect: 'error' });
    const content = await readFile(new URL('../app/' + file, import.meta.url), 'utf8');
    if (!res.ok || await res.text() !== (file.endsWith('.html') ? markLocalPage(content) : content)) return false;
  }
  return true;
}

// A sleeping laptop may miss its 15-second check. Hold new requests until
// the same Studio responds again. Only retry connection failures, never a
// different application. Concurrent requests share the same check.
export function studioCheck(probe, now = Date.now) {
  let validUntil = 0;
  let checking;
  return () => {
    if (now() < validUntil) return true;
    return checking ??= probe().catch(async () => {
      await pause(500);
      return probe();
    }).catch(() => false).then(matched => {
      if (matched) {
        validUntil = now() + 15000;
        checking = undefined;
      }
      return matched;
    });
  };
}

// Only the public HTTPS origin is accepted. The eight digits are never an
// argument to the encoder or part of the path. Draw a four-module margin.
export function pairingImage(origin) {
  const address = new URL(origin);
  if (address.protocol !== 'https:' || address.origin !== origin) throw new Error('Expected an HTTPS origin.');
  const qr = new QRCode(-1, levels.M);
  qr.addData(origin + '/pair');
  qr.make();
  const width = qr.getModuleCount();
  const strokes = [];
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width;) {
      if (!qr.isDark(y, x)) { x++; continue; }
      const start = x;
      while (x < width && qr.isDark(y, x)) x++;
      strokes.push(`M${start + 4} ${y + 4}h${x - start}v1H${start + 4}z`);
    }
  }
  const side = width + 8;
  // A standalone vector image. Its only variable content is numeric geometry.
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path d="${strokes.join('')}"/></svg>`;
}

// Never print ngrok's raw output. It may include personal account details.
export function setupHelp(code = '', platform = process.platform) {
  const terminal = platform === 'win32' ? 'PowerShell' : 'Terminal';
  const system = platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : 'your computer';
  const setup = 'Sign in at https://dashboard.ngrok.com/get-started/your-authtoken and follow the setup steps in ' + terminal + '. Keep your token private.';
  const footer = '\nThen reopen Start iPad. For practice on this computer, open Start Studio anytime.';
  if (code === 'ENOENT') return 'Studio couldn’t find ngrok.\n1. Install ngrok for ' + system + ' from https://ngrok.com/download.\n2. ' + setup + footer;
  if (code === 'ERR_NGROK_4018' || code === 'ERR_NGROK_105') return 'Connect this computer to your ngrok account (' + code + ').\n' + setup + footer;
  if (code === 'ERR_NGROK_108' || code === 'ERR_NGROK_334') {
    return 'Another ngrok session is using this account or link (' + code + ').\nLook for an open Start iPad window. Use its pairing screen or choose Stop sharing. Review other sessions at https://dashboard.ngrok.com/agents.' + footer;
  }
  const detail = /^ERR_NGROK_\d+$/.test(code) ? ' (' + code + ')' : '';
  return 'ngrok couldn’t connect' + detail + '. Check your internet connection and ngrok setup.\n' + setup + footer;
}

function endpoint(agent) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(setupHelp(issue))), 45000);
    const fail = message => { clearTimeout(timer); reject(new Error(message)); };
    let issue = '';
    const collect = text => { issue = text.match(/ERR_NGROK_\d+/)?.[0] || issue; };
    agent.stderr.setEncoding('utf8').on('data', collect);
    createInterface({ input: agent.stdout }).on('line', line => {
      collect(line);
      try {
        const event = JSON.parse(line);
        if (event.msg !== 'started tunnel' || !event.url?.startsWith('https://')) return;
        clearTimeout(timer);
        resolve(new URL(event.url).origin);
      } catch { /* Ignore non-JSON startup messages. */ }
    });
    agent.once('error', error => fail(setupHelp(error.code)));
    agent.once('close', () => fail(setupHelp(issue)));
  });
}

export function dashboard(pairing, origin, qr, stop) {
  return createServer(async (req, res) => {
    privacyHeaders(res);
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const address = local(req.socket.localPort);
    if ('http://' + req.headers.host !== address ||
        (req.headers.origin && req.headers.origin !== address) ||
        (req.method === 'POST' && req.headers.origin !== address)) {
      res.writeHead(403).end();
      return;
    }
    try {
      if (req.method === 'POST' && req.url === '/stop') {
        res.once('finish', stop);
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end('iPad sharing stopped. You can close this window.');
        return;
      }
      if (req.method === 'POST' && req.url === '/reset') {
        pairing.reset();
        res.writeHead(303, { location: '/' }).end();
        return;
      }
      if (req.method !== 'GET') return res.writeHead(405).end();
      if (logoFiles.has(req.url)) return await serveFile(req, res, false, false);
      if (req.url === '/status') {
        const info = { ...pairing.status(), url: origin + '/pair', qr: !!qr };
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(info));
      }
      if (req.url === '/qr.svg' && qr) return res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(qr);
      if (req.url !== '/' && req.url !== '/screen.js') return res.writeHead(404).end();
      const html = req.url === '/';
      const data = await readFile(new URL(html ? './ipad-screen.html' : './ipad-screen.js', import.meta.url));
      res.writeHead(200, { 'content-type': html ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8' }).end(data);
    } catch { res.writeHead(500).end('The pairing screen could not load. Restart iPad sharing.'); }
  });
}

async function start() {
  let port = Number(process.env.PORT) || defaultPort;
  const shutdown = new AbortController();
  const studio = createApp({ libraryDir: libraryPath(), shutdown: shutdown.signal });
  identify(studio);
  const front = createServer();
  let pairing, agent, panel, timer, watch, stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    clearTimeout(timer);
    clearInterval(watch);
    shutdown.abort();
    pairing?.reset();
    for (const server of [front, panel, studio]) {
      if (server?.listening) {
        server.close();
        server.closeAllConnections();
      }
    }
    if (agent && agent.exitCode === null) agent.kill();
    console.log('iPad sharing stopped.');
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, stop);
  try {
    try {
      await listen(studio, port).catch(async error => {
        if (error.code !== 'EACCES') throw error;
        port = await listen(studio); // Windows has reserved this port. Any other will do.
      });
      console.log('Studio is running locally at http://localhost:' + port + '/studio/');
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EADDRINUSE' || !await isStudio(port).catch(() => false)) {
        throw new Error('Could not open Studio on port ' + port + '. Close other Studio versions and reopen Start iPad from this folder.');
      }
      console.log('Using your running Studio. Leave its window open during practice.');
    }
    if (stopping) return;
    const waiting = (_, response) => response.writeHead(503).end('Starting Studio');
    front.on('request', waiting);
    const tunnelPort = await listen(front);
    if (stopping) return;
    agent = spawn('ngrok', ['http', local(tunnelPort), '--inspect=false', '--log=stdout', '--log-format=json'],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const ready = endpoint(agent);
    agent.once('exit', () => {
      if (stopping) return;
      if (panel) { console.error('The ngrok connection ended. Restart iPad sharing.'); process.exitCode = 1; }
      stop();
    });
    const origin = await ready;
    if (stopping) return;
    pairing = createPairing({ onPaired: preventIdleSleep });
    const handler = createGateway({ pairing, port, origin });
    const { expires } = pairing.status();
    const check = studioCheck(() => isStudio(port));
    async function available() {
      if (Date.now() >= expires) stop();
      if (stopping || studio.listening) return !stopping;
      if (!await check() && !stopping) {
        console.warn('Lost contact with local Studio. Reopen Start iPad to reconnect.');
        stop();
      }
      return !stopping;
    }
    front.off('request', waiting);
    front.on('request', async (req, res) => {
      if (await available() && !res.destroyed) handler.emit('request', req, res);
    });
    let image;
    try { image = pairingImage(origin); }
    catch { console.warn('Copy the link from the laptop pairing screen and open it in Safari.'); }
    panel = dashboard(pairing, origin, image, stop);
    const panelPort = await listen(panel);
    if (stopping) return;
    timer = setTimeout(stop, expires - Date.now());
    watch = setInterval(available, 15000);
    const url = local(panelPort) + '/';
    console.log('Open the pairing screen on this laptop:', url);
    console.log('On the laptop pairing screen, scan the QR code or copy its link into iPad Safari.');
    console.log('Stop here with Ctrl+C or use Stop sharing. Limit 4 hours.');
    if (process.argv.includes('--open')) {
      if (process.platform === 'darwin') execFile('/usr/bin/open', [url], () => {});
      if (process.platform === 'win32') {
        const cmd = win32.join(process.env.SystemRoot, 'System32', 'cmd.exe');
        execFile(cmd, ['/d', '/c', 'start', '""', url], { windowsHide: true, windowsVerbatimArguments: true }, () => {});
      }
    }
  } catch (error) {
    stop();
    throw error;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  start().catch(error => { console.error(error.message); process.exitCode = 1; });
}
