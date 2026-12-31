import assert from 'node:assert/strict';
import test from 'node:test';
import { launch } from './open.mjs';

test('Pieces opens all ten starters and keeps playing when switching to the full score', async t => {
  const app = await launch();
  t.after(() => app.close());
  const { page, errors } = await app.open('phone');
  assert.equal(await page.textContent('#title'), 'First Steps');

  async function choose(title, measures = 0) {
    await page.click('#library');
    const pieces = page.locator('#songs .song');
    await pieces.first().waitFor();
    assert.equal(await pieces.count(), 10);
    await pieces.getByText(title, { exact: true }).click();
    await page.waitForSelector('#libraryDialog', { state: 'hidden' });
    assert.equal(await page.textContent('#title'), title);
    if (measures) assert.equal(await page.textContent('#measureCount'), `/ ${measures}`);
  }

  await choose('Ode to Joy');
  await choose('Twinkle, Twinkle, Little Star');
  await choose('Minuet in G');
  await choose('Prelude in C major');
  await choose('Gymnopédie No. 1');
  await choose('The Entertainer', 20);
  await choose('The Entertainer · Full piece', 152);
  await choose('First Steps');
  await choose('Für Elise', 45);

  await page.click('#play');
  await page.waitForSelector('#play[aria-label="Pause"]');
  await choose('Für Elise · Full piece', 126);
  await page.waitForSelector('#play[aria-label="Pause"]');
  await page.reload();
  await page.waitForSelector('.bar');
  assert.equal(await page.textContent('#title'), 'Für Elise · Full piece');
  assert.deepEqual(errors, []);
});
