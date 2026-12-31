import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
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

test('desktop launch, reopen, Quit and an unexpected window exit own only their server', async t => {
  const home = await scratch(t);
  async function start(port = '0') {
    const child = spawn(process.execPath, ['scripts/launch.mjs', '--no-browser'], {
      cwd: new URL('../', import.meta.url), timeout: 15000, killSignal: 'SIGKILL',
      env: { ...process.env, PORT: port, STUDIO_SMOKE: '0', STUDIO_DESKTOP: '1', HOME: home, LOCALAPPDATA: home },
    });
    let output = '';
    const finished = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', code => resolve(code));
    });
    const ready = new Promise((resolve, reject) => {
      child.stdout.on('data', data => {
        output += data;
        const match = output.match(/ready at http:\/\/localhost:(\d+)\/studio\//);
        if (match) resolve(match[1]);
      });
      child.stderr.on('data', data => { output += data; });
      finished.then(() => reject(new Error(output)), reject);
    });
    t.after(async () => {
      if (!child.stdin.destroyed) child.stdin.end();
      await finished;
    });
    const selected = await ready;
    assert.doesNotMatch(output, /Ctrl\+C/);
    return { child, finished, port: selected, output };
  }

  // Ports the system refuses are skipped, like ones in use.
  const other = await start('1');
  other.child.stdin.end();
  assert.equal(await other.finished, 0);

  for (const quit of [true, false]) {
    const { port, child, finished } = await start();
    const url = 'http://127.0.0.1:' + port + '/studio/';
    if (quit) {
      const other = await start(port);
      assert.match(other.output, /Studio is already running/);
      assert.equal(await other.finished, 0);
    }
    const response = await fetch(url, { headers: { connection: 'close' } });
    assert.ok(response.ok);
    assert.match(await response.text(), /name="piano-library" content="local"/);
    // A browser can hold a connection open without asking for anything.
    const idle = connect(Number(port), '127.0.0.1').on('error', () => {});
    await once(idle, 'connect');
    if (quit) child.stdin.write('quit\r\n');
    else child.stdin.end();
    assert.equal(await finished, 0);
    idle.destroy();
    await assert.rejects(fetch(url));
  }
});

test('Mac beta serves a private practice window without JIT or scanner access', async t => {
  const container = await scratch(t);
  const child = spawn(process.execPath, ['--jitless', 'scripts/launch.mjs', '--no-browser'], {
    cwd: new URL('../', import.meta.url), timeout: 15000, killSignal: 'SIGKILL',
    env: { ...process.env, STUDIO_DESKTOP: '1', STUDIO_BETA: '1', STUDIO_CONTAINER: container, PORT: '0' },
  });
  const finished = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => resolve(code));
  });
  try {
    let output = '';
    for await (const chunk of child.stdout) {
      output += chunk;
      if (output.includes('/studio/')) break;
    }
    const port = output.match(/ready at http:\/\/localhost:(\d+)\/studio\//)?.[1];
    assert.ok(port, output);
    const base = 'http://127.0.0.1:' + port;
    for (const path of ['/studio/', '/index.html', '/guitar/']) {
      const html = await (await fetch(base + path)).text();
      assert.match(html, /name="studio-beta" content="mac"/);
    }
    const library = await fetch(base + '/api/library', { headers: { 'X-Piano-Library': '1' } });
    assert.deepEqual(await library.json(), { entries: [], removed: [] });
    assert.ok((await lstat(join(container, 'Library'))).isDirectory());
    assert.equal((await fetch(base + '/api/scan')).status, 404);
  } finally {
    child.stdin.end();
    assert.equal(await finished, 0);
  }
});
