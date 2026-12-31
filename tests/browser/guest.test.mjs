// The public website without an account, where everything lives only in this browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { lessons } from '../../app/js/music/guitar.js';
import { previewWeb } from '../../scripts/preview-web.mjs';
import { sharedApp } from './shared-app.mjs';

let server, browser, base;
test.before(async () => {
  server = await previewWeb(fileURLToPath(new URL('../../app/', import.meta.url)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port + '/';
  browser = await chromium.launch({ channel: 'chrome' });
});
test.after(async () => {
  await browser?.close();
  server?.close();
  server?.closeAllConnections();
});

test('a guest keeps every finished lesson with two tabs open or after pressing Back', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const errors = [];
  async function open() {
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base + 'guitar/');
    await page.waitForSelector('#board button.target');
    return page;
  }
  /** @param {import('playwright-core').Page} page */
  const finish = (page, index) => page.evaluate(count => {
    for (let i = 0; i < count; i++) /** @type {HTMLElement} */ (document.querySelector('#board button.target')).click();
  }, lessons[index].steps.length);
  const total = page => page.textContent('#compactTotal');

  const older = await open(), newer = await open();
  await finish(newer, 0);
  await newer.click('#next');
  await finish(newer, 1);
  assert.equal(await total(newer), '2/' + lessons.length);
  // The older tab only chooses a lesson. It used to write back its own empty list.
  await older.bringToFront();
  await older.click('#lessons button:nth-of-type(3)');
  assert.equal(await total(older), '2/' + lessons.length);
  await newer.reload();
  await newer.waitForSelector('#board button.target');
  assert.equal(await total(newer), '2/' + lessons.length);
  assert.equal(await newer.textContent('#title'), lessons[2].title);

  // Back can restore a page from memory exactly as it was left.
  await Promise.all([
    newer.waitForEvent('load'),
    newer.evaluate(() => { dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); }),
  ]);
  await newer.waitForSelector('#board button.target');
  assert.equal(await total(newer), '2/' + lessons.length);
  assert.deepEqual(errors, []);
});

test('an older window cannot save over notes corrected in another one, with or without the local library', async t => {
  const app = await sharedApp(t);
  const { page: installed, context } = await app.open();
  const guest = await browser.newContext(), website = await guest.newPage();
  await website.goto(base + 'index.html');
  for (const [first, second] of [[website, await guest.newPage()], [installed, await context.newPage()]]) {
    await second.goto(first.url());
    /** @param {import('playwright-core').Page} page @param {'read'|'add'|'save'} action */
    const library = (page, action, title = '') => page.evaluate(async ({ action, title }) => {
      const path = '/js/library.js', { read, store } = await import(path);
      const entry = { id: 'local:4-3-2-1', title, filename: 'tune.pdf', sheet: 'pdf', playable: true };
      const music = { song: { title, measures: [{ number: '1' }] }, warnings: [] };
      if (action === 'read') return (await read(entry.id)).music.song.title;
      return store(entry, new File(['%PDF'], entry.filename, { type: 'application/pdf' }), music, action === 'save')
        .then(() => 'saved', error => error.message);
    }, { action, title });
    assert.equal(await library(first, 'add', 'Scanned'), 'saved');
    assert.match(await library(second, 'add', 'Again'), /already|exists|constraint/i);
    assert.equal(await library(second, 'read'), 'Scanned');
    assert.equal(await library(first, 'save', 'Corrected'), 'saved');
    assert.match(await library(second, 'save', 'Stale'), /changed in another window. Reopen it/);
    assert.equal(await library(first, 'save', 'Corrected twice'), 'saved');
    assert.equal(await library(second, 'read'), 'Corrected twice');
    assert.equal(await library(second, 'save', 'Reopened'), 'saved');
    assert.equal(await library(first, 'read'), 'Reopened');
  }
});

test('an older window cannot save over a correction to a piece kept by an earlier version', async () => {
  const context = await browser.newContext(), first = await context.newPage(), second = await context.newPage();
  for (const page of [first, second]) await page.goto(base + 'index.html');
  await first.evaluate(async () => {
    const path = '/js/library.js', { store } = await import(path);
    const entry = { id: 'local:4-3-2-1', title: 'Older', filename: 'tune.pdf', sheet: 'pdf' };
    await store(entry, new File(['%PDF'], entry.filename));
    const db = await new Promise(resolve => { const open = indexedDB.open('piano-practice-library', 2); open.onsuccess = () => resolve(open.result); });
    await new Promise(resolve => {
      const tx = db.transaction('files', 'readwrite'), files = tx.objectStore('files'), get = files.get(entry.id);
      get.onsuccess = () => { delete get.result.revision; files.put(get.result, entry.id); };
      tx.oncomplete = resolve;
    });
    db.close();
  });
  const read = page => page.evaluate(async () => {
    const path = '/js/library.js', { read } = await import(path);
    return (await read('local:4-3-2-1')).file.text();
  });
  const save = (page, text) => page.evaluate(async text => {
    const path = '/js/library.js', { store } = await import(path);
    const entry = { id: 'local:4-3-2-1', title: 'Older', filename: 'tune.pdf', sheet: 'pdf' };
    return store(entry, new File([text], entry.filename), undefined, true).then(() => 'saved', error => error.message);
  }, text);
  for (const page of [first, second]) assert.equal(await read(page), '%PDF');
  assert.equal(await save(first, 'corrected'), 'saved');
  assert.match(await save(second, 'stale'), /changed in another window/);
  assert.equal(await read(second), 'corrected');
});

test('trying again after the library’s reply is lost keeps later edits and makes no second copy', async t => {
  const app = await sharedApp(t);
  const { page } = await app.open();
  let lose = true;
  await page.route('**/api/library/local*', async route => {
    if (!lose || route.request().method() !== 'POST') return route.continue();
    lose = false;
    await route.fetch();
    await route.abort();
  });
  const pieces = () => page.evaluate(async () => (await (await fetch('/api/library', { headers: { 'X-Piano-Library': '1' } })).json()).entries);
  await page.click('#library');
  const image = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 60; c.getContext('2d').fillRect(9, 9, 9, 9); return c.toDataURL('image/png').split(',')[1]; });
  await page.setInputFiles('#file', { name: 'tune.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64') });
  await page.waitForSelector('#saveSheet:not([disabled])');
  await page.click('#saveSheet');
  await page.waitForFunction(() => /Could not reach/.test(document.body.innerText));
  assert.equal((await pieces()).length, 1);
  await page.fill('#sheetName', 'Renamed');
  await page.click('#saveSheet');
  await page.waitForSelector('#sheetDialog', { state: 'hidden' });
  const [saved, ...others] = await pieces();
  assert.deepEqual([saved.title, others.length], ['Renamed', 0]);

  // The same goes for corrections to a piece that is already saved.
  const save = title => page.evaluate(async ({ title, id }) => {
    const path = '/js/library.js', { read, store } = await import(path);
    globalThis.opened ??= await read(id);
    return store({ id, title, filename: 'tune.png', sheet: 'image' }, globalThis.opened.file, undefined, true).then(() => 'saved', error => error.message);
  }, { title, id: saved.id });
  lose = true;
  assert.match(await save('Corrected'), /Could not reach/);
  assert.equal(await save('Corrected again'), 'saved');
  assert.equal((await pieces())[0].title, 'Corrected again');
});
