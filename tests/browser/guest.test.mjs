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
