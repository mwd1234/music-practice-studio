import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, lstat, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { buildWeb } from '../../scripts/build-web.mjs';
import { previewWeb } from '../../scripts/preview-web.mjs';
import { SIZES } from './open.mjs';

test('public site teaches both instruments and reopens a PDF without a server library', async t => {
  let directory, owner, server, browser;
  t.after(async () => {
    await browser?.close();
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    }
    if (!owner) return;
    const current = await lstat(directory);
    assert.ok(current.isDirectory() && current.dev === owner.dev && current.ino === owner.ino);
    assert.equal(await realpath(directory), directory);
    await rm(directory, { recursive: true, maxRetries: 3 });
  });
  directory = await mkdtemp(join(await realpath(tmpdir()), 'studio-website-'));
  owner = await lstat(directory);
  t.diagnostic('Temporary build: ' + directory);
  const site = await buildWeb(directory);
  server = await previewWeb(site, '/music/');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/music/';
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const failures = [];
  page.on('pageerror', e => failures.push(e.message));
  page.on('response', res => { if (res.status() >= 400) failures.push(res.url()); });
  await page.route('**/*', route => {
    const address = route.request().url();
    if (address.startsWith(url) && !address.includes('/api/')) return route.continue();
    failures.push(address);
    return route.abort();
  });
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready);
  for (const size of [SIZES.desktop, SIZES.tablet, SIZES.smallLandscape, { width: 320, height: 660 }, SIZES.phone]) {
    await page.setViewportSize(size);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth), JSON.stringify(size));
    assert.equal(await page.isVisible('#menu'), size.width <= 720);
  }
  await page.click('#menu');
  await page.click('#navigation a[href="#tour"]');
  assert.equal(await page.getAttribute('#menu', 'aria-expanded'), 'false');
  const hrefs = await page.locator('#downloads a').evaluateAll(links => links.map(link => link.href));
  assert.deepEqual(hrefs.sort(), ['Mac-Apple-Silicon', 'Mac-Intel', 'Windows-x64'].map(name =>
    'https://github.com/mwd1234/music-practice-studio/releases/latest/download/Music-Practice-Studio-' + name + '.zip'));
  await page.click('[data-view="guitar"]');
  assert.equal(await page.isVisible('#tour-piano'), false);
  await page.click('#tour-guitar .text-link');
  await page.waitForSelector('#board .target');
  assert.equal(await page.textContent('#title'), 'Meet the strings');
  assert.equal(await page.getAttribute('#mic','aria-pressed'), 'false');
  await page.goto(url);
  await page.click('#try');
  await page.waitForSelector('#webLinks');
  assert.equal(await page.isVisible('#studioBackup'), false);
  assert.equal(await page.isVisible('#updates'), false);
  assert.equal(await page.isVisible('#ipadHelp'), false);
  await page.click('#help');
  await page.click('#startGuide');
  await page.waitForSelector('#learnDialog[open]');
  assert.equal(await page.getAttribute('#connectMic','aria-pressed'), 'false');
  await page.keyboard.press('Escape');
  await page.waitForSelector('html[data-sound="ready"]', { state: 'attached' });
  await page.click('#library');
  await page.setInputFiles('#sheetFile', fileURLToPath(new URL('../fixtures/scan/duet.pdf', import.meta.url)));
  await page.waitForSelector('#sheetDialog[open] #sheetWindow canvas');
  assert.equal(await page.isVisible('#scanNotes'), false);
  assert.ok(await page.isVisible('#attachOptions'));
  assert.equal(await page.locator('#onlineScanner a').evaluate(link => link.href), url + '#download');
  await page.fill('#sheetName','Browser exercise');
  await page.click('#saveSheet');
  await page.waitForSelector('.savedSong');
  await page.reload();
  await page.waitForSelector('.bar');
  await page.click('#library');
  await page.locator('.savedSong', { hasText: 'Browser exercise' }).locator('.song').click();
  await page.waitForSelector('#sheetDialog[open] #sheetWindow canvas');
  assert.deepEqual(failures, []);
});
