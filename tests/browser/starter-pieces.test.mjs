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

test('every starter title and composer is shown in full, clear of the buttons and the music, on computers, tablets and phones', async t => {
  const app = await launch();
  t.after(() => app.close());
  const { page, errors } = await app.open();
  const titles = (await page.evaluate(async () => (await fetch('songs/index.json')).json())).map(piece => piece.title);
  const sizes = [[1920, 1080], [1280, 800], [1180, 820], [1024, 768], [834, 1194], [768, 1024], [430, 932], [375, 812], [375, 667], [320, 568]];
  for (const title of titles) {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.click('#library');
    await page.locator('#songs .song').getByText(title, { exact: true }).click();
    await page.waitForSelector('#libraryDialog', { state: 'hidden' });
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      // Fitting runs with the resize event, before the frame is painted.
      const heading = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
        const h1 = document.getElementById('title');
        const text = document.createRange();
        text.selectNodeContents(h1);
        const { left, bottom } = document.querySelector('.headActions').getBoundingClientRect();
        const box = h1.getBoundingClientRect();
        const byline = document.querySelector('.byline'), words = [...byline.children].filter(span => span.textContent);
        resolve({ bylineCut: [byline, ...words].some(line => line.scrollWidth > line.clientWidth + 1),
          bylineClear: Math.max(...words.map(span => span.getBoundingClientRect().bottom)) <= document.querySelector('.paper').getBoundingClientRect().top,
          cut: h1.scrollWidth > h1.clientWidth, size: parseFloat(getComputedStyle(h1).fontSize), shrunk: !!h1.style.fontSize,
          clear: box.top >= bottom - 1 || text.getBoundingClientRect().right <= left });
      }))));
      const where = `${title} at ${width} × ${height}`;
      assert.equal(heading.cut, false, where);
      assert.ok(heading.clear, where + ' runs into the buttons');
      assert.equal(heading.bylineCut, false, where + ' cuts off the composer');
      assert.ok(heading.bylineClear, where + ' runs into the music');
      if (width > 600) assert.ok(heading.size >= 40, where + ' is too small');
      if (title === 'First Steps') assert.equal(heading.shrunk, false, where);
    }
  }
  assert.deepEqual(errors, []);
});
