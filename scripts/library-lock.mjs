// Two copies of Studio can be open on one library, such as Start iPad beside an older
// download. Every change reads a file, edits it and replaces it, so only one process
// may be doing that at a time. The lock is a file that lasts as long as the change.
import { randomUUID } from 'node:crypto';
import { readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const NAME = '.studio-lock';
const REFRESH = 3000, ABANDONED = 60_000;

export class LockError extends Error {
  status = 503;
}
const code = error => error instanceof Error && 'code' in error ? String(error.code) : '';

/** Studio may have been closed or crashed partway through a change. */
function running(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return true; // Its owner is still writing it.
  if (pid === process.pid) return false; // Changes in this process already take turns.
  try { process.kill(pid, 0); return true; }
  catch (error) { return code(error) !== 'ESRCH'; }
}

async function clearAbandoned(path) {
  try {
    const owner = await readFile(path, 'utf8');
    const age = Date.now() - (await stat(path)).mtimeMs;
    if (running(parseInt(owner, 10)) && age < ABANDONED) return false;
    // Take it away under another name first, in case someone else has just done the same.
    const taken = path + '-' + randomUUID();
    await rename(path, taken);
    if (await readFile(taken, 'utf8') === owner) await unlink(taken);
    else await rename(taken, path);
    return true;
  } catch (error) {
    if (code(error) === 'ENOENT') return true; // Released in the meantime.
    throw error;
  }
}

/** @template T
 * @param {string} dir @param {() => Promise<T>} action @returns {Promise<T>} */
export async function withLibraryLock(dir, action, wait = 15_000) {
  const path = join(dir, NAME), owner = process.pid + ' ' + randomUUID();
  for (const deadline = Date.now() + wait; ;) {
    try { await writeFile(path, owner, { flag: 'wx', mode: 0o600 }); break; }
    catch (error) {
      // Windows can briefly refuse a name that is being deleted.
      const busy = code(error) === 'EEXIST' || (process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(code(error)));
      if (!busy) throw error;
      if (Date.now() > deadline) throw new LockError('Another copy of Studio is using this library. Close it and try again.');
    }
    if (!await clearAbandoned(path)) await pause(5 + Math.random() * 20);
  }
  const refresh = setInterval(() => {
    const now = new Date();
    utimes(path, now, now).catch(() => {});
  }, REFRESH);
  refresh.unref();
  try { return await action(); }
  finally {
    clearInterval(refresh);
    if (await readFile(path, 'utf8').catch(() => '') === owner) await unlink(path).catch(() => {});
  }
}
