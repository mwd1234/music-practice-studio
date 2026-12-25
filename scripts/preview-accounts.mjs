// Development only. Never persist auth credentials or put an admin key in
// web-dist. The loopback sandbox has a dedicated project ID and ports.
import { execFileSync } from 'node:child_process';
import { mkdtemp, lstat, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildWeb } from './build-web.mjs';
import { previewWeb } from './preview-web.mjs';
import { once } from 'node:events';

const { API_URL: url, PUBLISHABLE_KEY: key } = JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], { encoding: 'utf8' }));
if (url !== 'http://127.0.0.1:58321' || !key) throw new Error('Start the Studio development stack first.');
let server, owner, output, stop;
const finished = new Promise(resolve => { stop = () => resolve(undefined); });
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
try {
  output = await mkdtemp(join(await realpath(tmpdir()), 'studio-accounts-preview-'));
  owner = await lstat(output);
  console.log('Temporary preview', output);
  await buildWeb(output, { url, key });
  server = await previewWeb(output);
  server.listen(8787, '127.0.0.1');
  await once(server, 'listening');
  console.log('Local test accounts only · http://127.0.0.1:8787/play/studio/');
  await finished;
} finally {
  if (server?.listening) {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
  if (owner) {
    const current = await lstat(output);
    if (current.isDirectory() && current.dev === owner.dev && current.ino === owner.ino && await realpath(output) === output) {
      await rm(output, { recursive: true, maxRetries: 3 });
    }
  }
}
