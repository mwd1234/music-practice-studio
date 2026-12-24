import assert from 'node:assert/strict';
import test from 'node:test';
import { sharedApp } from './shared-app.mjs';
import { SIZES } from './open.mjs';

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
