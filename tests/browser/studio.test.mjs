import assert from 'node:assert/strict';
import test from 'node:test';
import { sharedApp } from './shared-app.mjs';
import { SIZES } from './open.mjs';
import { fileURLToPath } from 'node:url';

test('opening Pieces before the laptop responds fills the same dialog with saved sheets', async t => {
  const app = await sharedApp(t);
  const { page, errors } = await app.open('tablet');
  await page.click('#library');
  await page.setInputFiles('#sheetFile', fileURLToPath(new URL('../fixtures/scan/duet.pdf', import.meta.url)));
  await page.fill('#sheetName', 'Saved exercise');
  await page.click('#saveSheet');
  await page.locator('.savedSong', { hasText: 'Saved exercise' }).waitFor();

  let release;
  const pending = new Promise(resolve => { release = () => resolve(undefined); });
  await page.route('**/api/library', async route => { await pending; await route.continue(); });
  try {
    await page.reload();
    await page.click('#library');
    await page.waitForSelector('#libraryDialog[open] #libraryLoading');
    assert.equal(await page.isVisible('#addSheet'), false);
  } finally { release(); }
  await page.locator('.savedSong', { hasText: 'Saved exercise' }).locator('.song').click();
  await page.waitForSelector('#sheetDialog[open] #sheetWindow canvas');
  await page.click('#readerMode');
  assert.equal(await page.getAttribute('#readerMode', 'aria-pressed'), 'true');
  assert.deepEqual(errors, []);
});

test('Studio starts at the chooser and opens both instruments at usable screen sizes', async t => {
  const app = await sharedApp(t);
  const { page, errors } = await app.open();
  await page.goto(new URL('/', page.url()).href);
  await page.waitForSelector('#studioBackup');
  await page.evaluate(() => document.fonts.ready);
  for (const size of [SIZES.desktop, SIZES.phone, SIZES.smallLandscape]) {
    await page.setViewportSize(size);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
      [...document.images].every(img => img.naturalWidth > 0) &&
      [...document.querySelectorAll('.instruments a')].every(a => a.getBoundingClientRect().bottom <= innerHeight)), true);
    await page.click('#help');
    await page.waitForSelector('#welcome[open]');
    await page.click('#welcome button');
  }
  await page.setViewportSize(SIZES.desktop);
  await page.click('#openPiano');
  await page.waitForSelector('.bar');
  await page.click('a.studio-link');
  await page.click('#openGuitar');
  await page.waitForSelector('#board');
  await page.click('a[href="/studio/"]');
  await page.waitForSelector('#openPiano');
  assert.deepEqual(errors, []);
});
