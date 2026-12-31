import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
const packaged = ['studio-release.json', 'runtime/node', 'runtime/node.exe']
  .some(file => existsSync(join(project, file)));

// Keep browser-local preferences and legacy imports separate from earlier projects.
export const defaultPort = packaged ? 8765 : 8000;

// Lets a launcher recognize a Studio that is already running from this same folder.
export const instance = createHash('sha256').update(project).digest('hex');
/** @param {import('node:http').Server} server */
export function identify(server) {
  server.prependListener('request', (request, response) => {
    if (request.url === '/studio/') response.setHeader('X-Studio-Instance', instance);
  });
}

// Public downloads can be moved or replaced without moving the user's library.
export function studioHome(platform = process.platform, home = homedir(), env = process.env) {
  const name = 'Music Practice Studio';
  if (platform === 'darwin') return posix.join(home, 'Library', 'Application Support', name);
  if (platform === 'win32') return win32.join(env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local'), name);
  return posix.join(env.XDG_DATA_HOME || posix.join(home, '.local', 'share'), name);
}

// A download keeps its library in the user's account. A checkout without the release file
// or a bundled runtime keeps its own library beside the code.
export function libraryPath() {
  return packaged ? join(studioHome(), 'Library') : join(project, '.piano-library');
}

export function toolsPath() {
  return packaged ? join(studioHome(), 'Tools') : join(project, '.piano-tools');
}

export function scannerPath(platform = process.platform, env = process.env) {
  if (env.AUDIVERIS_PATH) return env.AUDIVERIS_PATH;
  if (platform === 'win32') {
    return win32.join(env.ProgramW6432 || env.ProgramFiles || 'C:\\Program Files', 'Audiveris', 'Audiveris.exe');
  }
  return join(toolsPath(), 'Audiveris.app', 'Contents', 'MacOS', 'Audiveris');
}
