// Exercise the static host locally. No library, scanner or tunnel is attached.
import { readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.woff': 'font/woff',
  '.png': 'image/png', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.wasm': 'application/wasm',
};

export async function previewWeb(directory, prefix = '/') {
  const root = await realpath(directory);
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (!['GET', 'HEAD'].includes(req.method) || !url.pathname.startsWith(prefix)) throw new Error();
      const name = decodeURIComponent(url.pathname.slice(prefix.length));
      const file = await realpath(join(root, !name || name.endsWith('/') ? name + 'index.html' : name));
      if (!file.startsWith(root + sep) || name.startsWith('.')) throw new Error();
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'text/plain', 'Cache-Control': 'no-store' }).end(data);
    } catch { res.writeHead(404).end('Not found'); }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const port = Number(process.env.PORT) || 8787;
  const server = await previewWeb(fileURLToPath(new URL('../web-dist/', import.meta.url)));
  server.listen(port, '127.0.0.1', () => console.log('Studio website ready at http://127.0.0.1:' + port + '/'));
}
