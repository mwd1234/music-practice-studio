import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, outputMeter, SIZES } from './open.mjs';
import { lessons } from '../../app/js/music/guitar.js';

/** @type {Awaited<ReturnType<typeof launch>>} */
let app;
before(async () => { app = await launch(); });
after(() => app?.close());

test('piano links through Studio to the guitar path, with reachable strings, matching tab and progress across reloads', async t => {
  const { page, context, errors } = await app.open('desktop');
  t.after(() => context.close());
  const instruments = [];
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/sound/')) instruments.push(pathname);
  });
  await page.click('a.studio-link');
  await page.click('#openGuitar');
  await page.waitForSelector('#practice[data-index="0"]');
  await page.waitForFunction(() => document.documentElement.dataset.sound === 'ready');
  assert.ok(instruments.includes('/sound/guitar.json'));
  assert.ok(instruments.includes('/sound/guitar/40.mp3'));
  assert.ok(instruments.every(path => path.startsWith('/sound/guitar')));
  const output = await outputMeter(page);
  await page.click('#hear');
  await page.waitForFunction(playing => playing(), output);
  assert.equal(await page.getAttribute('#practice', 'data-index'), '0', 'hearing a reference never scores');
  for (const size of [SIZES.desktop, SIZES.landscape, SIZES.smallLandscape, SIZES.phone, SIZES.smallPhone]) {
    await page.setViewportSize(size);
    const fit = await page.evaluate(() => {
      const visible = [...document.querySelectorAll('#board button, #tuner, #mic')].every(button => {
        const rect = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
      });
      return visible && document.documentElement.scrollWidth <= innerWidth;
    });
    assert.ok(fit, 'fretboard and input controls at ' + size.width + ' × ' + size.height);
  }
  await page.click('[data-string="1"][data-fret="0"]');
  assert.equal(await page.textContent('#step'), 'Note 1 of 6');
  assert.match(await page.textContent('#feedback'), /Try string 6/);
  await page.click('[data-string="6"][data-fret="0"]');
  assert.equal(await page.textContent('#target'), 'Play A');
  assert.equal(await page.getAttribute('.column', 'data-state'), 'corrected');
  await page.evaluate(() => {
    for (let string = 5; string >= 1; string--) {
      const button = /** @type {HTMLButtonElement} */ (document.querySelector('#board .target'));
      if (+button.dataset.string !== string || button.dataset.fret !== '0') throw new Error('Incorrect position');
      button.click();
    }
  });
  assert.match(await page.textContent('#stats'), /83% first try/);
  await page.click('#next');
  assert.equal(await page.textContent('#title'), 'Your first fret');
  await page.click('#board .target');
  assert.equal(await page.textContent('.column[data-state=current]'), '1');
  assert.match(await page.textContent('#position'), /Index/);
  await page.reload();
  await page.waitForSelector('#practice[data-index="0"]');
  assert.equal(await page.textContent('#title'), 'Your first fret');
  assert.equal(await page.textContent('#compactTotal'), '1/' + lessons.length);
  await page.click('#menu');
  await page.getByRole('button', { name: /Lesson 9,/ }).click();
  assert.equal(await page.locator('#board .hold').count(), 3);
  assert.equal(await page.locator('#board .skip').count(), 2);
  await page.click('#strumMode');
  assert.equal(await page.textContent('#target'), 'Strum D');
  assert.equal(await page.locator('#board .target').count(), 4);
  assert.equal(await page.locator('#tab .column').count(), 1);
  assert.equal(await page.locator('#tab .column b').count(), 4);
  assert.ok(await page.isDisabled('#pace'));
  await page.click('#hear');
  await page.click('#board .target');
  assert.equal(await page.getAttribute('#practice', 'data-index'), '0');
  assert.equal(await page.isVisible('#result'), false);
  await page.click('#restart');
  await page.click('.mobileHead .tips');
  assert.match(await page.textContent('#tips'), /open D/);
  await page.keyboard.press('Escape');
  await page.click('a[aria-label="Piano practice"]');
  await page.waitForSelector('#keys .pkey');
  assert.deepEqual(errors, []);
});

test('every lesson can be finished, retried and selected without losing the best score', async t => {
  const { page, context, errors } = await app.open();
  t.after(() => context.close());
  await page.goto(new URL('/guitar/', page.url()).href);
  await page.waitForSelector('#board button.target');
  for (const [i, lesson] of lessons.entries()) {
    assert.equal(await page.textContent('#title'), lesson.title);
    await page.evaluate(steps => {
      for (const { string, fret } of steps) {
        const cell = /** @type {HTMLButtonElement} */ (document.querySelector('#board button.target'));
        if (+cell.dataset.string !== string || +cell.dataset.fret !== fret) throw new Error('Wrong fretboard prompt');
        cell.click();
      }
    }, lesson.steps);
    assert.match(await page.textContent('#stats'), /100% first try/);
    if (i < lessons.length - 1) await page.click('#next');
  }
  assert.equal(await page.textContent('#resultTitle'), 'Guitar 101 complete');
  await page.click('#retry');
  await page.click('#lessons button');
  assert.equal(await page.textContent('#percent'), '100%');
  await page.click('#board .target');
  await page.click('#pace');
  await page.click('#begin');
  await page.waitForSelector('#timing');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#timing', { state: 'hidden' });
  assert.equal(await page.textContent('#step'), 'Note 2 of 6');
  assert.deepEqual(errors, []);
});

test('a lead lesson link opens the correct tab, cues each move and saves progress across lessons', async t => {
  const { page, context, errors } = await app.open('phone');
  t.after(() => context.close());
  await page.goto(new URL('/guitar/#riff-drill', page.url()).href);
  await page.waitForSelector('#leadKey');
  assert.equal(await page.textContent('#title'), 'Riff drill');
  assert.deepEqual(await page.locator('#leadKey b').allTextContents(), ['h', '/', '\\', 'p']);
  assert.match(await page.getAttribute('#tab', 'aria-label'), /Hammer-on.*Slide up.*Slide down.*Pull-off/);
  assert.match(await page.textContent('#leadKey'), /mic checks pitches/);
  assert.equal(await page.textContent('#target'), 'Pick G');
  await page.focus('#board .target');
  await page.keyboard.press('Enter');
  for (const [from, prompt] of ['Hammer on to A', 'Slide up to B', 'Slide down to A', 'Pull off to G'].entries()) {
    assert.equal(await page.textContent('#target'), prompt);
    assert.equal(await page.getAttribute('#board .origin', 'data-fret'), ['0', '2', '4', '2'][from]);
    await page.tap('#board .target');
  }
  assert.match(await page.textContent('#stats'), /100% first try/);
  const state = await page.evaluate(() => ({
    best: JSON.parse(localStorage.getItem('guitar-practice:v1')).best,
    days: JSON.parse(localStorage.getItem('guitar-history:v1')).days,
  }));
  assert.equal(state.best['riff-drill'], 100);
  assert.equal(state.days.length, 1);
  await page.tap('#next');
  await page.reload();
  await page.waitForSelector('#practice[data-index="0"]');
  assert.equal(await page.textContent('#title'), lessons[0].title);
  assert.equal(await page.isVisible('#leadKey'), false);
  assert.deepEqual(errors, []);
});

test('rhythm has a four-click lead-in and grades separately from the waiting lesson', async t => {
  const { page, context, errors } = await app.open('smallLandscape');
  t.after(() => context.close());
  await page.goto(new URL('/guitar/', page.url()).href);
  await page.click('#pace');
  // Advance only the output clock. No live mic or real-time polling is needed.
  const clock = await page.evaluateHandle(() => {
    const state = { now: 0, entry: null };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (args[0] > 0 && state.entry === null) {
        state.entry = args[0] + 4;
        Object.defineProperties(this.context, {
          currentTime: { get: () => state.now }, outputLatency: { value: 0 }, baseLatency: { value: 0 },
        });
      }
      return Reflect.apply(start, this, args);
    };
    return state;
  });
  await page.click('#begin');
  await page.waitForSelector('#feedback:text("Count in")');
  await page.click('#board .target');
  assert.equal(await page.getAttribute('#practice', 'data-index'), '0');
  await clock.evaluate(c => { c.now = c.entry; });
  await page.click('#board .target');
  assert.equal(await page.getAttribute('#practice', 'data-index'), '1');
  await clock.evaluate(c => { c.now = c.entry + 6; });
  await page.waitForSelector('#result[open]');
  assert.match(await page.textContent('#stats'), /1 of 6 on time.*5 missed/);
  await page.click('#next');
  assert.equal(await page.textContent('#compactTotal'), '0/' + lessons.length);
  assert.equal(await page.getAttribute('#practice', 'data-index'), '0');
  assert.deepEqual(errors, []);
});
