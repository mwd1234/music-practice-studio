// A player using speakers instead of headphones. The app's own sound is fed back
// into its microphone, and nobody touches the piano.
import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './open.mjs';

test('the lesson never grades the sound the app makes itself', async t => {
  const app = await launch();
  t.after(() => app.close());
  const { page, errors } = await app.open();
  page.setDefaultTimeout(15_000);
  await page.evaluate(() => {
    const connect = AudioNode.prototype.connect;
    let stream;
    const waiting = [];
    AudioNode.prototype.connect = function (...args) {
      if (args[0] === this.context.destination && !stream) {
        const speakers = /** @type {AudioContext} */ (this.context);
        const air = speakers.createGain(), room = speakers.createMediaStreamDestination();
        air.gain.value = 0.5;
        Reflect.apply(connect, this, [air]);
        Reflect.apply(connect, air, [room]);
        stream = room.stream;
        for (const ready of waiting) ready();
      }
      return Reflect.apply(connect, this, args);
    };
    navigator.mediaDevices.getUserMedia = async () => {
      if (!stream) await new Promise(resolve => waiting.push(() => resolve(undefined)));
      return stream.clone();
    };
  });
  await page.click('#learn');
  await page.click('#connectMic');
  await page.waitForSelector('#micTest:visible');
  await page.selectOption('#passage', { index: 1 });
  await page.click('#startLesson');
  const start = await page.textContent('#cue');
  const listening = () => page.waitForFunction(() => document.getElementById('micPitch').textContent !== 'Wait');
  const unmoved = async when => {
    await listening();
    await page.waitForTimeout(500);
    assert.equal(await page.textContent('#cue'), start, when);
    assert.match(await page.textContent('#stepCount'), /^Step 1 of/, when);
  };
  await listening();

  await page.click('#listen'); // to the end, while the last notes ring on
  await page.waitForFunction(() => document.getElementById('listen').textContent.trim() === 'Stop');
  await page.waitForFunction(() => document.getElementById('listen').textContent.trim() === 'Listen');
  assert.equal(await page.textContent('#micPitch'), 'Wait');
  await unmoved('after Listen ends');

  await page.click('#listen');
  await page.waitForTimeout(1200);
  await page.click('#listen');
  await unmoved('after Listen is stopped');

  // A short tap must not reopen the microphone while Hear is still ringing.
  await page.click('#hear');
  await page.waitForTimeout(300);
  await page.locator('#keys .pkey[data-midi="62"]').click();
  await listening();
  await page.waitForTimeout(500);
  assert.match(await page.textContent('#stepCount'), /^Step 1 of/, 'after Hear and a tap');
  assert.deepEqual(errors, []);
});
