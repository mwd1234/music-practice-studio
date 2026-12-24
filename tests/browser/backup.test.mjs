import test from 'node:test';
import assert from 'node:assert/strict';
import { sharedApp } from './shared-app.mjs';
import { SIZES } from './open.mjs';

test('Studio previews and restores a real download, keeping the old library recoverable', async t => {
  const app = await sharedApp(t);
  const { page, errors } = await app.open('desktop');
  const home = new URL('/studio/', page.url()).href;
  await page.goto(home);
  await page.evaluate(() => document.fonts.ready);
  const folders = (change = null) => page.evaluate(async data => {
    const response = await fetch('/api/library/folders', {
      method: data ? 'POST' : 'GET',
      headers: { 'X-Piano-Library': '1', 'Content-Type': 'application/json' },
      body: data ? JSON.stringify(data) : undefined,
    });
    return (await response.json()).folders.map(folder => folder.name);
  }, change);
  const initial = await folders({ type: 'create', folder: 'test', name: 'New studies' });
  const click = id => page.locator('#' + id).click();
  const choose = path => page.locator('#backupFile').setInputFiles(path);
  const modal = page.locator('#backupDialog');
  const status = page.locator('#backupStatus');
  async function download(id) {
    const pending = page.waitForEvent('download');
    await click(id);
    const file = await pending;
    assert.match(file.suggestedFilename(), /\.mpsbackup$/);
    return file.path();
  }
  async function checkLayout() {
    for (const size of [SIZES.phone, SIZES.smallLandscape, SIZES.desktop]) {
      await page.setViewportSize(size);
      const box = await modal.boundingBox();
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height);
      assert.ok(await modal.evaluate(element => element.scrollWidth <= element.clientWidth));
    }
  }
  await click('studioBackup');
  await checkLayout();
  const original = await download('backupDownload');
  const changed = await folders({ type: 'rename', folder: 'test', name: 'Repertoire' });
  assert.notDeepEqual(changed, initial);
  await choose(original);
  await page.locator('#backupReplace').waitFor();
  await checkLayout();
  await click('backupCancel');
  assert.deepEqual(await folders(), changed);
  await choose(original);
  await click('backupReplace');
  await status.filter({ hasText: 'Library restored' }).waitFor();
  assert.deepEqual(await folders(), initial);
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
  await page.reload();
  await click('studioBackup');
  const recovery = await download('backupPrevious');
  await choose(recovery);
  await click('backupReplace');
  await status.filter({ hasText: 'Library restored' }).waitFor();
  assert.deepEqual(await folders(), changed);
  await click('backupClose');
  assert.deepEqual(errors, []);
});
