// A local static server with optional sheet music recognition. Listens only on loopback.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLibrary } from './library.mjs';
import { defaultPort, identify, libraryPath } from './launcher-paths.mjs';

// The sandboxed Mac app deliberately ships without the external scanner.
const createScanner = process.env.STUDIO_BETA === '1' ? null : (await import('./scan.mjs')).createScanner;
const root = fileURLToPath(new URL('../app', import.meta.url));
const marker = await readFile(new URL('../studio-release.json', import.meta.url), 'utf8').catch(() => null);
const version = marker && JSON.parse(marker).version;

export function markLocalPage(html) {
  const info = /^\d+\.\d+\.\d+$/.test(version) ? `\n  <meta name="studio-version" content="${version}">` : '';
  return html.replace('<head>', '<head>\n  <meta name="piano-library" content="local">' + info);
}
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff': 'font/woff',
  '.mp3': 'audio/mpeg', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm',
};

/** @param {Parameters<typeof createScanner>[0] & {libraryDir?: string, beta?: boolean}} [options] */
export function createApp(options = {}) {
  const scan = options.beta || !createScanner ? null : createScanner(options);
  const library = options.libraryDir && createLibrary(options.libraryDir);
  return createServer(async (request, response) => {
    if (request.url === '/api/scan') {
      if (!scan) return response.writeHead(404).end();
      return scan(request, response);
    }
    if (library && /^\/api\/library(?:[/?]|$)/.test(request.url)) return library(request, response);
    return serveFile(request, response, !!library, !!options.beta);
  });
}

/** Let requests in progress finish, but don't wait for a browser that keeps a connection open.
 * @param {import('node:http').Server} server */
export function closeServer(server, grace = 2000) {
  server.close();
  setTimeout(() => server.closeAllConnections(), grace).unref();
}

/** @param {import('node:http').IncomingMessage} request @param {import('node:http').ServerResponse} response
 * @param {boolean|'paired'} shared @param {boolean} beta */
export async function serveFile(request, response, shared, beta) {
  try {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    const page = pathname === '/' ? '/studio/' : pathname;
    const file = normalize(join(root, decodeURIComponent(page.endsWith('/') ? `${page}index.html` : page)));
    if (!file.startsWith(root + sep)) throw new Error('outside the app');
    const bytes = await readFile(file);
    const mode = beta ? '\n  <meta name="studio-beta" content="mac">' : '';
    const storage = shared === 'paired' ? 'paired' : 'local';
    let body = bytes;
    if (shared && extname(file) === '.html') {
      const html = bytes.toString();
      body = Buffer.from(!beta && shared === true ? markLocalPage(html)
        : html.replace('<head>', `<head>\n  <meta name="piano-library" content="${storage}">` + mode));
    }
    response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' }).end(body);
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.env.PORT) || defaultPort;
  const controller = new AbortController();
  const libraryDir = libraryPath();
  const server = createApp({ shutdown: controller.signal, libraryDir });
  identify(server);
  const stop = () => { controller.abort(); closeServer(server); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  server.listen(port, '127.0.0.1', () => console.log(`Music Practice Studio: http://localhost:${port}`));
}
