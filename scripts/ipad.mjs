// Optional companion. ngrok receives only the pairing gateway's loopback port.
// The laptop dashboard has its own local-only listener and is never proxied.
import { execFile, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { win32 } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { createApp, serveFile } from './serve.mjs';
import { defaultPort, libraryPath } from './launcher-paths.mjs';
import { createGateway, createPairing, logoFiles, privacyHeaders } from './pairing.mjs';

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

async function isStudio(port) {
  // Never proxy another app on the configured port or confuse a private and
  // packaged installation. No saved scores are loaded for this check.
  for (const file of ['studio/index.html', 'songs/index.json']) {
    const res = await fetch(local(port) + '/' + file, { signal: AbortSignal.timeout(3000), redirect: 'error' });
    const content = await readFile(new URL('../app/' + file, import.meta.url), 'utf8');
    if (!res.ok || await res.text() !== content.replace('<head>', '<head>\n  <meta name="piano-library" content="local">')) return false;
  }
  return true;
}

function endpoint(agent) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ngrok did not connect. Check your internet connection and ngrok setup.')), 45000);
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
    agent.once('error', () => fail('Install ngrok and connect it to your account first.'));
    agent.once('close', () => fail('ngrok could not start. Check your account and other open tunnels. ' + issue));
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
      if (req.url === '/qr.png' && qr) return res.writeHead(200, { 'content-type': 'image/png' }).end(qr);
      if (req.url !== '/' && req.url !== '/screen.js') return res.writeHead(404).end();
      const html = req.url === '/';
      const data = await readFile(new URL(html ? './ipad-screen.html' : './ipad-screen.js', import.meta.url));
      res.writeHead(200, { 'content-type': html ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8' }).end(data);
    } catch { res.writeHead(500).end('The pairing screen could not load. Restart iPad sharing.'); }
  });
}

async function start() {
  const port = Number(process.env.PORT) || defaultPort;
  const shutdown = new AbortController();
  const studio = createApp({ libraryDir: libraryPath(), shutdown: shutdown.signal });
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
      await listen(studio, port);
      console.log('Studio is running locally at http://localhost:' + port + '/studio/');
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EADDRINUSE' || !await isStudio(port)) {
        throw new Error('Could not open Studio on port ' + port + '. Check what is running there.');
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
    front.off('request', waiting);
    front.on('request', (req, res) => handler.emit('request', req, res));
    const image = spawnSync('qrencode', ['-o', '-', '-s', '8', origin + '/pair'], { timeout: 4000, windowsHide: true });
    panel = dashboard(pairing, origin, image.status === 0 ? image.stdout : null, stop);
    const panelPort = await listen(panel);
    if (stopping) return;
    const { expires } = pairing.status();
    timer = setTimeout(stop, expires - Date.now());
    watch = setInterval(async () => {
      // Recheck wall time on wake, when elapsed timer time can lag behind.
      if (Date.now() >= expires) return stop();
      if (!studio.listening && !await isStudio(port).catch(() => false) && !stopping) {
        console.warn('Lost contact with local Studio. Reopen Start iPad to reconnect.');
        stop();
      }
    }, 15000);
    const url = local(panelPort) + '/';
    console.log('Open the pairing screen on this laptop:', url);
    console.log('Scan the QR code with your iPad. Stop here with Ctrl+C or use Stop sharing. Limit 4 hours.');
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
