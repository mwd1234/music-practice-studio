// Integration gate for a disposable, loopback-only Studio Supabase stack.
// Never point at a hosted project. Only the public key goes into the site.
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, webkit } from 'playwright-core';
import { createClient } from '@supabase/supabase-js';
import { previewWeb } from '../scripts/preview-web.mjs';
import { buildWeb } from '../scripts/build-web.mjs';

test('guest opt-in, cross-device practice, account isolation, edits, deletion and sign-out', async t => {
  const env = JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], { encoding: 'utf8' }));
  const url = 'http://127.0.0.1:58321';
  assert.equal(env.API_URL, url);
  const admin = createClient(url, env.SECRET_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
  const id = crypto.randomUUID();
  const email = 'studio-' + id + '@example.com', other = 'other-' + id + '@example.com';
  const password = crypto.randomUUID() + 'A1!';
  let site, owner, server, browser, tablet;
  t.after(async () => {
    await Promise.all([browser?.close(), tablet?.close()]);
    if (server?.listening) {
      const stopped = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await stopped;
    }
    if (owner) {
      const stat = await lstat(site);
      assert.ok(stat.isDirectory() && stat.ino === owner.ino && stat.dev === owner.dev && await realpath(site) === site);
      await rm(site, { recursive: true });
    }
    // Only these unique, locally generated test users can be removed.
    const { data, error } = await admin.auth.admin.listUsers();
    assert.ifError(error);
    for (const user of data.users.filter(item => [email, other].includes(item.email))) {
      const bucket = admin.storage.from('studio-scores');
      const files = await bucket.list(user.id);
      assert.ifError(files.error);
      if (files.data.length) assert.ifError((await bucket.remove(files.data.map(file => user.id + '/' + file.name))).error);
      assert.ifError((await admin.auth.admin.deleteUser(user.id)).error);
    }
  });
  site = await mkdtemp(join(await realpath(tmpdir()), 'studio-cloud-'));
  owner = await lstat(site);
  t.diagnostic('Temporary build: ' + site);
  await buildWeb(site, { url, key: env.PUBLISHABLE_KEY });
  server = await previewWeb(site);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + /** @type {import('net').AddressInfo} */(server.address()).port + '/play/';
  const home = base + 'studio/';
  const errors = [], traffic = [];
  browser = await chromium.launch({ channel: 'chrome' });
  if (process.env.STUDIO_TEST_WEBKIT) tablet = await webkit.launch({ executablePath: process.env.STUDIO_TEST_WEBKIT });
  async function device(engine, width) {
    const context = await engine.newContext({ reducedMotion: 'reduce', viewport: { width, height: 860 } });
    const page = await context.newPage();
    page.setDefaultTimeout(13000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', req => { if (req.url().startsWith(url)) traffic.push(req.method()); });
    page.on('response', res => {
      if (res.url().startsWith(url) && res.status() >= 400 && res.status() !== 409) {
        console.log(res.status(), new URL(res.url()).pathname.split('/').slice(0, 4).join('/'));
      }
    });
    return page;
  }
  async function login(page, address, create = false) {
    await page.goto(home);
    await page.click('#account');
    if (create) await page.click('#joinStudio');
    await page.fill('#accountEmail', address);
    await page.fill('#accountPassword', password);
    await page.click('#accountSubmit');
    await page.waitForSelector('#accountAddress:visible, #accountError:not(:empty)');
    assert.equal(await page.textContent('#accountError'), '');
    assert.equal(await page.textContent('#accountAddress'), address);
  }
  // Exercise the actual modules on the page, leaving the browser SDK in charge of auth.
  const library = base + 'js/library.js';
  const list = page => page.evaluate(async path => (await import(path)).list(), library);
  const log = page => page.evaluate(async path => (await import(path)).listHistory('first-steps'), library);
  const play = page => page.evaluate(async path => {
    const lib = await import(path);
    await lib.addAttempt('first-steps', {
      id: lib.newId(), at: Date.now(), from: 0, to: 0, hand: 'both', mode: 'manual',
      bpm: 72, hints: false, seconds: 45, total: 1, correct: 1, hardest: null, bars: [], rating: 'clean',
    });
  }, library);
  const a = await device(browser, 1230);
  await a.goto(home);
  await a.click('#openPiano');
  await a.click('#library');
  await a.setInputFiles('#sheetFile', resolve('tests/fixtures/scan/duet.pdf'));
  await a.waitForSelector('#sheetWindow canvas');
  await a.fill('#sheetName', 'Guest duet');
  await a.click('#saveSheet');
  await a.waitForSelector('.savedSong');
  const [duet] = await list(a);
  await play(a);
  await a.evaluate(async ({ path, piece }) => {
    const lib = await import(path);
    await lib.folders({ type: 'move', folder: 'hymns', piece });
    await lib.fingering('first-steps', { key: 'right/1/5/60', finger: 4 });
  }, { path: library, piece: duet.id });
  assert.deepEqual(traffic, []);
  await login(a, email, true);
  assert.equal((await list(a)).length, 0);
  assert.equal((await log(a)).length, 0);
  for (let round = 0; round < 2; round++) {
    await a.click('#importGuest');
    await a.click('#confirmImport');
    await a.waitForSelector('#accountStatus:has-text("Copied"),#accountError:not(:empty)');
    assert.equal(await a.textContent('#accountError'), '');
  }
  assert.equal((await log(a)).length, 1);
  assert.equal((await list(a)).length, 1);
  const b = await device(tablet ?? browser, 768);
  await login(b, email);
  assert.equal((await list(b))[0].id, duet.id);
  const imported = await b.evaluate(async path => {
    const lib = await import(path);
    return [(await lib.folders())[0].pieces, await lib.fingering('first-steps')];
  }, library);
  assert.deepEqual(imported, [[duet.id], { 'right/1/5/60': 4 }]);
  await b.click('#accountClose');
  await b.click('#openPiano');
  await b.click('#library');
  try { await b.locator('.savedSong', { hasText: 'Guest duet' }).locator('.song').click(); }
  catch (error) {
    console.log('UI state', await b.locator('#libraryDialog').innerText(), errors, (await list(b)).length);
    throw error;
  }
  await b.waitForSelector('#sheetWindow canvas');
  assert.match(await b.textContent('#sheetPrivacy'), /account/);
  await Promise.all([play(a), play(b)]);
  assert.equal((await log(b)).length, 3);
  await a.evaluate(async path => {
    const lib = await import(path);
    await lib.sharedFifths({ completed: [0], played: [1], best: [3] });
    await lib.sharedGuitar({ course: { lesson: 'open-strings', best: { 'open-strings': 70 }, strummed: [], at: 10 } });
  }, library);
  assert.deepEqual(await b.evaluate(async path => {
    const lib = await import(path);
    return [(await lib.sharedFifths()).completed, (await lib.sharedGuitar()).course.best['open-strings']];
  }, library), [[0], 70]);
  const c = await device(browser, 375);
  await login(c, other, true);
  assert.deepEqual(await list(c), []);
  assert.deepEqual(await log(c), []);
  // Both accounts use the same record ID and different content.
  await play(c);
  assert.equal((await log(c)).length, 1);
  assert.equal((await log(a)).length, 3);
  await a.evaluate(async ({ path, piece }) => {
    const lib = await import(path);
    const { file } = await lib.read(piece.id);
    await lib.store({ ...piece, title: 'Revised duet' }, file, undefined, true);
  }, { path: library, piece: duet });
  assert.equal((await list(b))[0].title, 'Revised duet');
  await a.evaluate(async ({ path, piece }) => (await import(path)).remove(piece), { path: library, piece: duet.id });
  assert.deepEqual(await list(b), []);
  await a.click('#importGuest');
  await a.click('#confirmImport');
  await a.waitForSelector('#accountStatus:has-text("Copied"),#accountError:not(:empty)');
  assert.equal(await a.textContent('#accountError'), '');
  assert.deepEqual(await list(a), []);
  await a.click('#signOut');
  await a.waitForSelector('#accountLabel:has-text("Sign in")');
  assert.equal((await list(a))[0].title, 'Guest duet');
  assert.equal((await log(a)).length, 1);
  assert.equal((await log(b)).length, 3);
  await login(a, email);
  const entry = { id: 'local:11-22-33-44', title: 'Backup duet', filename: 'duet.pdf', sheet: 'pdf', playable: false };
  const file = { name: entry.filename, type: 'application/pdf', lastModified: Date.now(),
    base64: await readFile('tests/fixtures/scan/duet.pdf', 'base64') };
  const fingers = { 'right/0/0/76': 5 };
  const body = [{ format: 'music-practice-studio', version: 1, created: new Date().toISOString() },
    { name: 'fingering-' + Buffer.from('fur-elise-full').toString('hex') + '.json', data: fingers },
    { name: '11-22-33-44.piece', data: { entry, file } }].map(row => JSON.stringify(row) + '\n').join('');
  const trailer = JSON.stringify({ sha256: createHash('sha256').update(body).digest('hex') }) + '\n';
  const archive = { name: 'test.mpsbackup', mimeType: 'application/octet-stream', buffer: Buffer.from(body + trailer) };
  await a.setInputFiles('#accountBackupFile', archive);
  await a.waitForSelector('#accountBackupReview');
  assert.match(await a.textContent('#backupCounts'), /1 piece/);
  assert.deepEqual(await list(b), []);
  await a.click('#cancelBackup');
  await a.setInputFiles('#accountBackupFile', archive);
  await a.click('#confirmBackup');
  await a.waitForSelector('#accountStatus:has-text("Copied"),#accountError:not(:empty)');
  assert.equal(await a.textContent('#accountError'), '');
  assert.equal((await list(b))[0].title, 'Backup duet');
  const editions = await b.evaluate(async path => {
    const lib = await import(path);
    return [await lib.fingering('fur-elise'), await lib.fingering('fur-elise-full')];
  }, library);
  assert.deepEqual(editions, [{}, fingers]);
  // A network interruption right after a round must survive a page close.
  await a.route(url + '/rest/v1/**', route => route.abort());
  await a.evaluate(async path => {
    const { createPracticeLog } = await import(path);
    const journal = createPracticeLog();
    journal.record('first-steps', { from: 0, to: 0, hand: 'both', mode: 'manual',
      bpm: 75, hints: false, seconds: 30, total: 1, correct: 1, hardest: null, bars: [], rating: 'clean' });
    if (!journal.location('first-steps').includes('waiting')) throw new Error('Missing retry status');
  }, base + 'js/practice-log.js');
  await a.unroute(url + '/rest/v1/**');
  await a.reload();
  await a.waitForSelector('#accountLabel:has-text("Account")');
  assert.equal((await log(a)).length, 4);
  assert.equal((await log(b)).length, 4);
  await c.evaluate(async path => (await import(path)).clearHistory('first-steps'), library);
  assert.deepEqual(await log(c), []);
  assert.equal((await log(a)).length, 4);
  const sibling = await a.context().newPage();
  await sibling.goto(home);
  await sibling.waitForSelector('#accountLabel:has-text("Account")');
  await a.click('#account');
  // Leaving a shared device never waits for the account service.
  await a.route(url + '/**', route => route.abort());
  await a.click('#signOut');
  await a.waitForSelector('#accountLabel:has-text("Sign in")');
  assert.equal(await a.textContent('#accountError'), '');
  await sibling.waitForSelector('#accountLabel:has-text("Sign in")');
  assert.equal((await list(sibling))[0].title, 'Guest duet');
  assert.deepEqual(errors, []);
});
