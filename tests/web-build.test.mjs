import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { buildWeb } from '../scripts/build-web.mjs';

async function temporary(t) {
  let directory, owner;
  t.after(async () => {
    if (!owner) return;
    const now = await lstat(directory);
    assert.ok(now.isDirectory() && now.ino === owner.ino && now.dev === owner.dev);
    assert.equal(await realpath(directory), directory);
    await rm(directory, { recursive: true, maxRetries: 3 });
  });
  directory = await mkdtemp(join(await realpath(tmpdir()), 'studio-web-'));
  owner = await lstat(directory);
  t.diagnostic('Temporary build: ' + directory);
  return directory;
}

test('Try Online exports only the public browser app and resolves links below an arbitrary site prefix', async t => {
  const output = await buildWeb(await temporary(t));
  const files = (await readdir(output, { recursive: true })).map(name => name.split(sep).join('/'));
  const read = name => readFile(join(output, name), 'utf8');
  const prefix = 'https://studio.example/music/';
  const pages = files.filter(name => name.startsWith('play/') && name.endsWith('.html')).sort();
  assert.deepEqual(pages, ['play/guitar/coach/index.html', 'play/guitar/index.html', 'play/guitar/strum/index.html',
    'play/index.html', 'play/studio/index.html']);
  assert.deepEqual(files.filter(name => name.startsWith('play/songs/')).sort(),
    ['play/songs/first-steps.json', 'play/songs/index.json']);
  assert.equal(JSON.parse(await read('play/songs/index.json'))[0].file, 'songs/first-steps.json');
  assert.ok(!files.some(name => /^(?:scripts|native|runtime|\.piano-|tests)|\.(?:mjs|cmd|command|piece|mpsbackup)$/.test(name)));
  const site = await read('index.html');
  assert.doesNotMatch(site, /name="studio-online"/);
  assert.match(site, /id="download"/);
  for (const name of pages) {
    assert.match(await read(name), /<meta name="studio-online" content="true">/);
    assert.doesNotMatch(await read(name), /name="piano-library"/);
  }
  for (const name of files.filter(f => /\.(?:css|html)$/.test(f))) {
    const attributes = name.endsWith('.html') ? /\s(?:href|src)="([^"]+)"/g : /url\(["']?([^)"']+)/g;
    for (const [, link] of (await read(name)).matchAll(attributes)) {
      if (link.startsWith('#') || /^(?:https:|data:)/.test(link)) continue;
      const url = new URL(link, prefix + name);
      assert.ok(url.href.startsWith(prefix), name + ' leaves the site via ' + link);
      const target = url.pathname.slice(new URL(prefix).pathname.length) + (url.pathname.endsWith('/') ? 'index.html' : '');
      assert.ok(files.includes(target), name + ' links to missing ' + target);
    }
  }
  for (const manifest of ['piano', 'guitar']) {
    const { samples } = JSON.parse(await read('play/sound/' + manifest + '.json'));
    for (const sample of [...Object.values(samples.files), ...Object.values(samples.softFiles ?? {})]) {
      assert.ok(files.includes('play/sound/' + sample), sample);
    }
  }
  assert.ok(files.includes('play/vendor/pdfjs/pdf.worker.min.js'));
  assert.ok(files.includes('play/vendor/pdfjs/wasm/openjpeg.wasm'));
  assert.doesNotMatch(await readFile(new URL('../app/index.html', import.meta.url), 'utf8'), /name="studio-online"/);
});

test('the web builder safely repeats a build and refuses to overwrite unexpected files', async t => {
  const output = await temporary(t);
  await buildWeb(output);
  await buildWeb(output);
  const file = join(output, 'index.html');
  await writeFile(file, 'My notes');
  await assert.rejects(buildWeb(output), /unrecognized or modified/);
  assert.equal(await readFile(file, 'utf8'), 'My notes');
});

test('configured builds host their SDK and reject secret keys, incomplete configuration and arbitrary origins', async t => {
  const output = await temporary(t);
  const read = name => readFile(join(output, name), 'utf8');
  const url = 'https://abcdefghijklmnopqrst.supabase.co';
  const key = 'sb_publishable_1234567890123456789';
  await assert.rejects(buildWeb(output, { url, key: 'sb_secret_invalid' }), /publishable/);
  await assert.rejects(buildWeb(output, { url }), /publishable/);
  await assert.rejects(buildWeb(output, { url: 'https://example.com', key }), /dedicated/);
  await buildWeb(output, { url, key });
  assert.match(await read('play/vendor/supabase.js'), /createClient/);
  assert.match(await read('index.html'), /data-account-link>Sign in/);
  for (const path of ['studio/', 'guitar/', 'guitar/strum/', 'guitar/coach/', '']) {
    const page = await read('play/' + path + 'index.html');
    assert.ok(page.includes(url) && page.includes(key));
  }
  await buildWeb(output);
  assert.doesNotMatch(await read('play/studio/index.html'), /sb_publishable_|studio-project/);
  await assert.rejects(read('play/vendor/supabase.js'), { code: 'ENOENT' });
});

test('an online preview cannot use laptop APIs even on localhost with a local server marker', async t => {
  for (const [name, value] of Object.entries({
    document: { querySelector: selector => selector.includes('studio-online') || selector.includes('piano-library') },
    location: new URL('https://localhost/play/'),
  })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    });
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  const mode = await import('../app/js/studio-mode.js');
  const library = await import('../app/js/library.js');
  assert.ok(mode.online && mode.attachOnly && !mode.paired);
  assert.equal(library.sharedCalibration, null);
  assert.equal(library.sharedFifths, null);
  assert.equal(library.sharedGuitar, null);
});
