import test from 'node:test';
import assert from 'node:assert/strict';
import { sharedApp } from './shared-app.mjs';

function music(title) {
  const xml = `<score-partwise><work><work-title>${title}</work-title></work><part-list/><part id="P1">
    <measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
    <note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure></part></score-partwise>`;
  return { name: 'lesson.musicxml', mimeType: 'application/xml', buffer: Buffer.from(xml) };
}

/** @param {import('playwright-core').Page} page */
async function pieces(page) {
  page.setDefaultTimeout(7000);
  await page.waitForSelector('.bar');
  await page.click('#library');
  await page.waitForSelector('#songs .song');
}

test('My songs reads saved chord labels across profiles and reviews local charts before a run', async t => {
  const app = await sharedApp(t);
  const { page: piano, errors } = await app.open();
  const { page, errors: other } = await app.open('smallPhone');
  const score = music('Shape check');
  const label = '<harmony><root><root-step>E</root-step></root><kind>minor</kind></harmony>';
  score.buffer = Buffer.from(score.buffer.toString().replace('<note>', label + '<note>'));
  await pieces(piano);
  await piano.setChecked('#keepFile', true);
  await piano.setInputFiles('#file', score);
  await piano.waitForSelector('#libraryDialog', { state: 'hidden' });

  page.setDefaultTimeout(7000);
  await page.goto(new URL('/guitar/strum/#songs', page.url()).href);
  await page.click('#songLoad:enabled');
  await page.waitForSelector('#songUse:enabled');
  assert.equal(await page.inputValue('#songTitle'), 'Shape check');
  assert.equal(await page.inputValue('#songChords'), 'Em');
  assert.ok(await page.locator('#songPicker').evaluate(d => d.scrollWidth <= d.clientWidth));
  await page.click('#songUse');
  assert.equal(await page.textContent('#now'), 'Em');
  assert.equal(await page.textContent('#barCount'), 'Bar 1 / 1');
  await page.click('#songs');
  await page.setInputFiles('#songFile', {
    name: 'review.cho', mimeType: 'text/plain', buffer: Buffer.from('{title: <b>Local chart</b>}\n[G] [F#m]'),
  });
  await page.waitForSelector('#songStatus:has-text("F#m")');
  assert.ok(await page.isDisabled('#songUse'));
  await page.click('#songSection');
  assert.equal(await page.inputValue('#songChords'), 'G');
  assert.ok(await page.isEnabled('#songUse'));
  await page.click('#songSection');
  assert.equal(await page.inputValue('#songChords'), 'G F#m');
  await page.getByRole('button', { name: 'Add G', exact: true }).click();
  assert.equal(await page.inputValue('#songChords'), 'G G');
  await page.click('#songUse');
  assert.equal(await page.textContent('#progression option:checked'), '<b>Local chart</b>');
  assert.equal(await page.textContent('#barCount'), 'Bar 1 / 2');
  assert.equal(await page.locator('#listen button').count(), 1);
  await page.selectOption('#mode', 'follow');
  await page.click('#play');
  await page.waitForSelector('#run[data-state="playing"]');
  await page.click('#stop');
  await pieces(piano);
  assert.equal(await piano.locator('#songs .savedSong').count(), 1);
  assert.deepEqual([...errors, ...other], []);
});

test('course, scores, runs and calibration move between profiles without restoring a cleared profile', async t => {
  const app = await sharedApp(t);
  const { page: first, errors } = await app.open();
  const { page: second, errors: more } = await app.open();
  const url = path => new URL('/guitar/' + path, first.url()).href;
  const ready = page => page.waitForSelector('.studio-footer [data-guitar-storage]:has-text("shared across browsers")');
  function legacyProfile() {
    localStorage.setItem('strum-run:calibration:v1', JSON.stringify({
      down: { gap: 16, brightness: -.25 }, up: { gap: 19, brightness: .4 },
    }));
  }
  await first.evaluate(legacyProfile);
  await first.evaluate(() => {
    localStorage.setItem('guitar-practice:v1', JSON.stringify({
      lesson: 'first-fret', best: { 'open-strings': 75 }, strummed: [],
    }));
    localStorage.setItem('strum-run:v1/g-c-d/lift/2/50/tap', '700');
    localStorage.setItem('guitar-history:v1', JSON.stringify({
      days: ['2026-11-20'], stars: {}, pairs: {}, speeds: {}, daily: null, runs: [
        { day: '2026-11-20', mode: 'mic', pattern: 'basic', bpm: 50, seconds: 30, total: 24, clean: 22, changes: 5 },
      ],
    }));
  });
  await first.goto(url(''));
  await ready(first);
  assert.equal(await first.textContent('#title'), 'Your first fret');
  await first.evaluate(() => {
    for (let n = 0; n < 4; n++) /** @type {HTMLButtonElement} */ (document.querySelector('#board .target')).click();
  });
  await first.click('#next');
  await ready(first);

  await second.goto(url(''));
  await ready(second);
  assert.equal(await second.textContent('#title'), 'Four fingers');
  assert.match(await second.textContent('#total'), /^2 of /);
  await second.goto(url('coach/#progress'));
  await ready(second);
  assert.match(await second.textContent('#detail'), /1 guitar run /);
  await second.goto(url('strum/'));
  await ready(second);
  assert.equal(await second.textContent('#calibrationStatus'), 'Calibrated');
  await second.selectOption('#mode', 'tap');
  assert.equal(await second.textContent('#record'), 'Best 700');
  await second.selectOption('#mode', 'mic');
  await second.click('#calibrate');
  await second.click('#calReset');
  await second.click('#calClose');
  await ready(second);

  const { page: third } = await app.open();
  await third.evaluate(legacyProfile);
  await third.goto(url('strum/'));
  await ready(third);
  assert.equal(await third.textContent('#calibrationStatus'), 'Calibrate guitar');
  assert.deepEqual([...errors, ...more], []);
});

test('guitar keeps a failed save locally and retries it on reopening', async t => {
  const app = await sharedApp(t);
  const { page } = await app.open();
  const api = '**/api/library/guitar';
  await page.route(api, route => route.abort());
  await page.goto(new URL('/guitar/#first-fret', page.url()).href);
  await page.waitForSelector('[data-guitar-storage]:has-text("Sharing unavailable")');
  assert.equal(await page.textContent('#title'), 'Your first fret');
  await page.unroute(api);
  await page.reload();
  await page.waitForSelector('[data-guitar-storage]:has-text("shared across browsers")');
  const { page: other } = await app.open();
  await other.goto(new URL('/guitar/', page.url()).href);
  await other.waitForSelector('#title:text("Your first fret")');
  assert.ok(await other.isVisible('a[href="/studio/"]'));
});
