import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scannerPath, studioHome } from '../scripts/launcher-paths.mjs';
import { scannerRelease } from '../scripts/setup-scanner.mjs';

async function scratch(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'Studio & Piano '));
  const owner = await lstat(root);
  t.after(async () => {
    const current = await lstat(root);
    assert.ok(current.isDirectory() && current.dev === owner.dev && current.ino === owner.ino);
    assert.equal(await realpath(root), root);
    await rm(root, { recursive: true, maxRetries: 3 });
  });
  t.diagnostic(root);
  await mkdir(join(root, 'scripts'));
  return root;
}

test('Studio follows the current account on each platform', () => {
  assert.equal(studioHome('darwin', '/Users/Piano'), '/Users/Piano/Library/Application Support/Music Practice Studio');
  assert.equal(studioHome('win32', 'C:\\Users\\Player', {}), 'C:\\Users\\Player\\AppData\\Local\\Music Practice Studio');
  assert.equal(studioHome('win32', '', { LOCALAPPDATA: 'D:\\User Data' }), 'D:\\User Data\\Music Practice Studio');
  assert.equal(studioHome('linux', '/home/piano', { XDG_DATA_HOME: '/data' }), '/data/Music Practice Studio');
});

test('downloads share data across updates while existing private checkouts keep their library', async t => {
  const root = await scratch(t);
  const script = join(root, 'scripts', 'launcher-paths.mjs');
  await copyFile(new URL('../scripts/launcher-paths.mjs', import.meta.url), script);
  const original = await import(pathToFileURL(script).href);
  assert.equal(original.libraryPath(), join(root, '.piano-library'));
  assert.equal(original.toolsPath(), join(root, '.piano-tools'));
  await mkdir(join(root, 'runtime'));
  for (const marker of ['studio-release.json', 'runtime/node', 'runtime/node.exe']) {
    await writeFile(join(root, marker), '{}');
    const release = await import(pathToFileURL(script).href + '?' + marker);
    assert.equal(release.libraryPath(), join(studioHome(), 'Library'));
    assert.equal(release.toolsPath(), join(studioHome(), 'Tools'));
    await rm(join(root, marker));
  }
});

test('launchers find the correct script even outside the Studio folder, with spaces and ampersands', async t => {
  const root = await scratch(t);
  const windows = process.platform === 'win32';
  const ext = windows ? '.cmd' : '.command';
  for (const [name, script] of [['Start Studio', 'launch'], ['Set Up Scanner', 'setup-scanner']]) {
    const path = join(root, name + ext);
    await copyFile(new URL('../' + name + ext, import.meta.url), path);
    // Never open a browser, install software or listen on a port in the unit tests.
    await writeFile(join(root, 'scripts', script + '.mjs'), 'console.log(' + JSON.stringify(script) + ');');
    const args = windows ? ['/d', '/c', 'call', '"' + path + '"'] : [];
    const result = spawnSync(windows ? process.env.ComSpec : path, args, {
      encoding: 'utf8', env: { ...process.env, STUDIO_SMOKE: '1' }, windowsVerbatimArguments: windows, timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), script);
  }
});

test('optional scanner uses the pinned installer for the host and honors custom installations', () => {
  assert.equal(scannerPath('win32', {}), 'C:\\Program Files\\Audiveris\\Audiveris.exe');
  assert.equal(scannerPath('win32', { AUDIVERIS_PATH: 'D:\\Music\\Audiveris.exe' }), 'D:\\Music\\Audiveris.exe');
  for (const [os, arch, file] of [['win32', 'x64', 'windowsConsole-x86_64.msi'],
    ['darwin', 'arm64', 'macosx-arm64.dmg'], ['darwin', 'x64', 'macosx-x86_64.dmg']]) {
    const { url, digest } = scannerRelease(os, arch);
    assert.equal(url, 'https://github.com/Audiveris/audiveris/releases/download/5.11.0/Audiveris-5.11.0-' + file);
    assert.match(digest, /^[a-f0-9]{64}$/);
  }
  assert.throws(() => scannerRelease('linux', 'x64'), /AUDIVERIS_PATH/);
});
