import assert from 'node:assert/strict';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch } from './open.mjs';

/** Each app.open() uses a different browser profile on the same origin.
 * @param {import('node:test').TestContext} t */
export async function sharedApp(t) {
  let app, libraryDir, owner;
  t.after(async () => {
    await app?.close();
    if (!owner) return;
    const current = await lstat(libraryDir);
    assert.ok(current.isDirectory() && current.ino === owner.ino && current.dev === owner.dev);
    assert.equal(await realpath(libraryDir), libraryDir);
    await rm(libraryDir, { recursive: true });
  });
  libraryDir = await mkdtemp(join(await realpath(tmpdir()), 'piano-shared-'));
  owner = await lstat(libraryDir);
  t.diagnostic(`Temporary library: ${libraryDir}`);
  app = await launch({ libraryDir });
  return app;
}
