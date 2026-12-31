import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readdir, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withLibraryLock } from '../scripts/library-lock.mjs';

async function folder(t) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'studio-lock-'));
  t.after(async () => { await chmod(dir, 0o700); await rm(dir, { recursive: true }); });
  return dir;
}

test('a lock left empty by a crash is cleared after a few seconds, not a minute', async t => {
  const dir = await folder(t), lock = join(dir, '.studio-lock');
  await writeFile(lock, '');
  await assert.rejects(withLibraryLock(dir, async () => 'too soon', 60), /Another copy of Studio/);
  const earlier = new Date(Date.now() - 6000);
  await utimes(lock, earlier, earlier);
  assert.equal(await withLibraryLock(dir, async () => 'saved', 300), 'saved');
  assert.deepEqual(await readdir(dir), []);
});

test('a library that cannot be written to can still be read and compared',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
    const dir = await folder(t);
    await chmod(dir, 0o500);
    assert.equal(await withLibraryLock(dir, async () => 'nothing to save'), 'nothing to save');
  });
