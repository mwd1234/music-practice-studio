import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './open.mjs';

/** @type {Awaited<ReturnType<typeof launch>>} */
let app;
before(async () => { app = await launch(); });
after(() => app?.close());

test('the lesson drawer opens chord changes, swaps duplicate chords and returns to lessons after a stop', async t => {
  const { page, context, errors } = await app.open('phone');
  t.after(() => context.close());
  await page.goto(new URL('/guitar/', page.url()).href);
  await page.click('#menu');
  await page.click('#changeLink');
  await page.waitForSelector('#changePractice');
  assert.equal(await page.isVisible('#drawer'), false);
  assert.equal(await page.isVisible('#practice'), false);
  assert.equal(await page.inputValue('#firstChord'), 'Em');
  assert.equal(await page.inputValue('#secondChord'), 'E');
  assert.equal(await page.inputValue('#changeSpeed'), '50');
  assert.equal(await page.inputValue('#hold'), '4');

  await page.selectOption('#firstChord', 'E');
  assert.equal(await page.inputValue('#secondChord'), 'Em');
  await page.selectOption('#secondChord', 'E');
  assert.equal(await page.inputValue('#firstChord'), 'Em');
  const beats = page.locator('#changeBars b');
  assert.deepEqual(await beats.allTextContents(), Array(2).fill(['Em', 'Em', 'Em', 'Em', 'E', 'E', 'E', 'E']).flat());
  await page.selectOption('#firstChord', 'A');
  await page.selectOption('#hold', '1');
  assert.deepEqual(await beats.allTextContents(), Array(8).fill(['A', 'E']).flat());

  for (const stop of ['Escape', 'button']) {
    await page.click('#startChanges');
    await page.waitForSelector('#changePractice[data-running="true"]');
    if (stop === 'Escape') await page.keyboard.press('Escape');
    else await page.click('#startChanges');
    await page.waitForSelector('#changePractice:not([data-running="true"])');
    assert.ok(await page.isEnabled('#firstChord'));
    assert.equal(await page.isVisible('#changeResult'), false);
  }
  await page.click('#menu');
  await page.getByRole('button', { name: /Lesson 2,/ }).click();
  await page.waitForSelector('#practice');
  assert.equal(await page.isVisible('#changePractice'), false);
  assert.equal(await page.textContent('#title'), 'Your first fret');
  assert.deepEqual(errors, []);
});

test('a direct link counts in, cues each switch on the output clock and leaves playing without a mic ungraded', async t => {
  const { page, context, errors } = await app.open('desktop');
  t.after(() => context.close());
  await page.goto(new URL('/guitar/#changes', page.url()).href);
  await page.waitForSelector('#changePractice');
  assert.equal(await page.isVisible('#practice'), false);
  await page.selectOption('#firstChord', 'G');
  await page.selectOption('#secondChord', 'C');
  await page.selectOption('#hold', '2');
  await page.fill('#changeSpeed', '60');
  assert.deepEqual(await page.locator('#changeBars b').allTextContents(), Array(4).fill(['G', 'G', 'C', 'C']).flat());

  // At 60 BPM the first scheduled click is four seconds before the first strum.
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
  const seek = seconds => clock.evaluate((c, offset) => { c.now = c.entry + offset; }, seconds);
  await page.click('#startChanges');
  await page.waitForSelector('#changeCue:text("Count in · 1 of 4")');
  await seek(-0.2);
  await page.waitForSelector('#changeCue:text("Count in · 4 of 4")');
  await seek(0.1);
  await page.waitForSelector('#changeCue:text("Strum G")');
  assert.ok(await page.isVisible('#firstShape.active'));
  await seek(2.1);
  await page.waitForSelector('#changeCue:text("Strum C")');
  assert.ok(await page.isVisible('#secondShape.active'));
  assert.equal(await page.isVisible('#firstShape.active'), false);
  await seek(4.1);
  await page.waitForSelector('#changeCue:text("Strum G")');
  assert.ok(await page.isVisible('#firstShape.active'));
  await seek(16.1);
  await page.waitForSelector('#changeResult[open]');
  assert.equal(await page.textContent('#changeTitle'), 'Play-along complete');
  assert.equal(await page.textContent('#percent'), '0%');
  await page.click('#editChanges');
  assert.ok(await page.isEnabled('#changeSpeed'));
  assert.equal(await page.inputValue('#hold'), '2');
  assert.equal(await page.inputValue('#firstChord'), 'G');
  assert.equal(await page.inputValue('#secondChord'), 'C');
  assert.deepEqual(errors, []);
});
