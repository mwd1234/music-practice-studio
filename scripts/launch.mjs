// Only the double-click launcher opens the browser. npm start remains terminal-only.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, lstatSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join, win32 } from 'node:path';
import { createInterface } from 'node:readline';
import { createApp } from './serve.mjs';
import { defaultPort, libraryPath } from './launcher-paths.mjs';

const smoke = process.env.STUDIO_SMOKE === '1';
const desktop = process.env.STUDIO_DESKTOP === '1';
const beta = desktop && process.env.STUDIO_BETA === '1';
const betaSmoke = beta && process.argv.includes('--beta-smoke');
const root = '/studio/';
const host = '127.0.0.1';
const instance = createHash('sha256').update(import.meta.url).digest('hex');

function openBrowser(port) {
  // Only a numeric local port from the server goes into the Windows start command.
  const url = `http://localhost:${port}${root}`;
  console.log(`Music Practice Studio is ready at ${url}`);
  if (beta || (desktop && process.argv.includes('--no-browser'))) return;
  const failed = error => {
    if (error) console.log(`Open this address in your browser to start practicing: ${url}`);
  };
  if (process.platform === 'win32') {
    const cmd = win32.join(process.env.SystemRoot, 'System32', 'cmd.exe');
    execFile(cmd, ['/d', '/c', 'start', '""', url], { windowsHide: true, windowsVerbatimArguments: true }, failed);
  } else {
    execFile(process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', [url], failed);
  }
}

function studioResponds(port) {
  // Node's fetch depends on WebAssembly, unavailable with --jitless on Mac.
  return new Promise(resolve => {
    const probe = request({ host, port, path: root, method: 'HEAD', agent: false, signal: AbortSignal.timeout(1500) },
      response => {
        response.resume();
        resolve(response.statusCode === 200 && response.headers['x-studio-instance'] === instance);
      });
    probe.once('error', () => resolve(false));
    probe.end();
  });
}

function storage() {
  if (smoke) return;
  if (!beta) return libraryPath();
  if (!betaSmoke) {
    const container = process.env.STUDIO_CONTAINER;
    if (!container || !isAbsolute(container)) throw new Error('Missing Studio application container.');
    return join(container, 'Library');
  }
  const temp = mkdtempSync(join(realpathSync(tmpdir()), 'studio-beta-'));
  const owner = lstatSync(temp);
  console.log('Testing the Mac app in', temp);
  process.once('exit', () => {
    const current = lstatSync(temp);
    if (current.dev === owner.dev && current.ino === owner.ino && realpathSync(temp) === temp) {
      rmSync(temp, { recursive: true });
    }
  });
  const library = join(temp, 'Library');
  mkdirSync(library);
  // Exercise the real backup button, which rejects an entirely empty library.
  writeFileSync(join(library, 'folders.json'), JSON.stringify([{ id: 'test', name: 'Studio Test', pieces: [] }]));
  return library;
}

async function launch() {
  const controller = new AbortController();
  // Release checks run on a temporary port and never touch a real library or browser.
  const server = createApp({ shutdown: controller.signal, libraryDir: storage(), beta });
  server.prependListener('request', (request, response) => {
    if (request.url === root) response.setHeader('X-Studio-Instance', instance);
  });
  const stop = () => { controller.abort(); server.close(); };
  const first = smoke || betaSmoke || (desktop && process.env.PORT === '0') ? 0
    : beta ? 8766 : Number(process.env.PORT) || defaultPort;
  for (let port = first; ; port++) {
    try {
      server.listen(port, host);
      await once(server, 'listening');
      break;
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EADDRINUSE' || smoke) throw error;
      if (await studioResponds(port)) {
        console.log('Studio is already running. Keep the original window open.');
        return openBrowser(port);
      }
      if (port >= Math.min(65535, first + 9)) throw new Error('No free local port. Close unused apps and try again.');
    }
  }
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  if (!(await studioResponds(port))) {
    stop();
    throw new Error('Could not load Studio. Extract the entire download into one folder and try again.');
  }
  if (smoke) {
    console.log('Studio launcher check passed.');
    stop();
    return;
  }
  // The desktop launcher owns the pipe. Closing it, even after a crash,
  // must stop the local server and cancel any outstanding scanner job.
  if (desktop) {
    const input = createInterface({ input: process.stdin, terminal: false });
    input.on('line', line => { if (line === 'quit') input.close(); });
    input.once('close', () => { process.stdin.destroy(); stop(); });
    input.once('error', () => input.close());
    controller.signal.addEventListener('abort', () => input.close(), { once: true });
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, stop);
  openBrowser(port);
  if (!desktop) console.log('Keep this window open while you practice. Press Ctrl+C to stop Studio.');
}

launch().catch(error => {
  console.error('Could not start Music Practice Studio.', error.message);
  process.exitCode = 1;
});
