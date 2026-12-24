import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
const packaged = ['studio-release.json', 'runtime/node', 'runtime/node.exe']
  .some(file => existsSync(join(project, file)));

// Keep browser-local preferences and legacy imports separate from earlier projects.
export const defaultPort = packaged ? 8765 : 8000;

// Public downloads can be moved or replaced without moving the user's library.
export function studioHome(platform = process.platform, home = homedir(), env = process.env) {
  const name = 'Music Practice Studio';
  if (platform === 'darwin') return posix.join(home, 'Library', 'Application Support', name);
  if (platform === 'win32') return win32.join(env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local'), name);
  return posix.join(env.XDG_DATA_HOME || posix.join(home, '.local', 'share'), name);
}

// Keep existing installations and development checkouts in their original locations.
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
