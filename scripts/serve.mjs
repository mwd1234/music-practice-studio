// A local static server with optional sheet music recognition. Listens only on loopback.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createScanner } from './scan.mjs';
import { createLibrary } from './library.mjs';
import { defaultPort, libraryPath } from './launcher-paths.mjs';

const root = fileURLToPath(new URL('../app', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff': 'font/woff',
  '.mp3': 'audio/mpeg', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm',
};

/** @param {Parameters<typeof createScanner>[0] & {libraryDir?: string}} [options] */
export function createApp(options = {}) {
  const scan = createScanner(options);
  const library = options.libraryDir && createLibrary(options.libraryDir);
  return createServer(async (request, response) => {
    if (request.url === '/api/scan') return scan(request, response);
    if (library && /^\/api\/library(?:[/?]|$)/.test(request.url)) return library(request, response);
    return serveFile(request, response, !!library);
  });
}

/** @param {import('node:http').IncomingMessage} request @param {import('node:http').ServerResponse} response
 * @param {boolean} shared */
async function serveFile(request, response, shared) {
  try {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    const page = pathname === '/' ? '/studio/' : pathname;
    const file = normalize(join(root, decodeURIComponent(page.endsWith('/') ? `${page}index.html` : page)));
    if (!file.startsWith(root + sep)) throw new Error('outside the app');
    const bytes = await readFile(file);
    const body = shared && extname(file) === '.html'
      ? bytes.toString().replace('<head>', '<head>\n  <meta name="piano-library" content="local">') : bytes;
    response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.env.PORT) || defaultPort;
  const controller = new AbortController();
  const libraryDir = libraryPath();
  const server = createApp({ shutdown: controller.signal, libraryDir });
  const stop = () => { controller.abort(); server.close(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  server.listen(port, '127.0.0.1', () => console.log(`Music Practice Studio: http://localhost:${port}`));
}
