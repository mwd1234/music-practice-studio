import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, outputMeter } from './open.mjs';
import { guitarPitch, lessons } from '../../app/js/music/guitar.js';

/** @type {Awaited<ReturnType<typeof launch>>} */
let app;
before(async () => { app = await launch(); });
after(() => app?.close());

/** Install the substitute before the guitar page loads, so even an accidental
 * permission request on startup cannot reach a real microphone.
 * @param {import('node:test').TestContext} t
 * @param {{size?: 'phone'|'desktop', deny?: boolean}} [options] */
async function guitar(t, { size = 'phone', deny = false } = {}) {
  const { page, context, errors } = await app.open(size);
  t.after(() => context.close());
  page.setDefaultTimeout(5000);
  await page.addInitScript(deny => {
    const input = new AudioContext();
    const sink = input.createMediaStreamDestination();
    const gain = input.createGain();
    gain.gain.value = 0.25;
    gain.connect(sink);
    let requests = 0;
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      requests++;
      if (deny) throw new DOMException('Declined', 'NotAllowedError');
      await input.resume();
      return sink.stream;
    } });
    Object.assign(window, { testMic: {
      requests: () => requests,
      ended: () => sink.stream.getTracks().every(track => track.readyState === 'ended'),
      async play(...pitches) {
        // Decode before scheduling so network timing cannot change the sweep.
        const sources = await Promise.all(pitches.map(async midi => {
          const recording = await fetch('/sound/guitar/' + midi + '.mp3');
          const source = input.createBufferSource();
          source.buffer = await input.decodeAudioData(await recording.arrayBuffer());
          source.connect(gain);
          return source;
        }));
        const end = new Promise(resolve => { sources.at(-1).onended = resolve; });
        const start = input.currentTime + 0.03;
        sources.forEach((source, i) => source.start(start + i * 0.018, 0, 0.46));
        await end;
        // Leave enough silence for the analyser to release the previous
        // attack, especially when re-plucking E2 after closing the tuner.
        await new Promise(resolve => setTimeout(resolve, 200));
      },
    } });
  }, deny);
  await page.goto(new URL('/guitar/', page.url()).href);
  await page.waitForSelector('#practice[data-index="0"]');
  const mic = await page.evaluateHandle(() => /** @type {any} */ (window).testMic);
  assert.equal(await mic.evaluate(m => m.requests()), 0);
  return { page, errors, mic };
}

test('tuning checks low E without grading it, then the mic follows E2 and A2 until the page hides', async t => {
  const { page, errors, mic } = await guitar(t);
  const output = await outputMeter(page);
  await page.tap('#mic');
  await page.waitForSelector('#mic[aria-pressed="true"]');
  await page.tap('#tuner');
  await page.waitForSelector('#tuning[open]');
  await Promise.all([
    page.waitForSelector('#tuningStatus:text("In tune")'),
    mic.evaluate(m => m.play(40)),
  ]);
  assert.equal(await page.getAttribute('#practice', 'data-index'), '0');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#tuning', { state: 'hidden' });
  await Promise.all([
    mic.evaluate(m => m.play(40)),
    page.waitForSelector('#practice[data-index="1"]').then(async () => {
      assert.equal(await output.evaluate(playing => playing()), false, 'mic input stays off the speakers');
    }),
  ]);
  await mic.evaluate(m => m.play(45));
  await page.waitForSelector('#practice[data-index="2"]');
  assert.equal(await mic.evaluate(m => m.requests()), 1);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForSelector('#mic[aria-pressed="false"]');
  assert.equal(await mic.evaluate(m => m.ended()), true);
  assert.deepEqual(errors, []);
});

test('declined mic access leaves the guitar fretboard usable', async t => {
  const { page, errors } = await guitar(t, { deny: true });
  await page.tap('#mic');
  await page.waitForSelector('#micStatus:text("blocked")');
  await page.tap('button[data-string="6"][data-fret="0"]');
  await page.waitForSelector('#practice[data-index="1"]');
  assert.deepEqual(errors, []);
});

test('lead guitar checks recorded pitches, leaving the physical technique to the player', async t => {
  const { page, errors, mic } = await guitar(t);
  await page.goto(new URL('#slides', page.url()).href);
  await page.waitForSelector('#leadKey');
  await page.tap('#mic');
  await page.waitForSelector('#feedback:text("pitch only")');
  await mic.evaluate(m => m.play(57));
  assert.equal(await page.textContent('#target'), 'Slide up to B');
  await mic.evaluate(m => m.play(58));
  assert.equal(await page.getAttribute('#practice', 'data-index'), '1', 'passing fret');
  await mic.evaluate(m => m.play(59));
  assert.equal(await page.textContent('#target'), 'Pick B');
  assert.equal(await page.textContent('#streak b'), '2 streak');
  await page.tap('#mic');
  assert.equal(await mic.evaluate(m => m.ended()), true);
  assert.deepEqual(errors, []);
});

test('a strum checks the whole shape, ignores the reference and can switch back to picking', async t => {
  const { page, errors, mic } = await guitar(t, { size: 'desktop' });
  const voicing = name => lessons.find(l => l.chord === name).steps.map(s => guitarPitch(s.string, s.fret));
  const em = voicing('Em'), am = voicing('Am');
  await page.getByRole('button', { name: /Lesson \d+, E minor$/ }).click();
  await page.click('#mic');
  await page.waitForSelector('#strumMode[aria-pressed="true"]');
  assert.equal(await page.getAttribute('#pickMode', 'aria-pressed'), 'false');

  // Simulate hearing the same chord through the room during the demo.
  await page.click('#hear');
  await page.waitForSelector('#micStatus:text("paused")');
  await mic.evaluate((m, pitches) => m.play(...pitches), em);
  await page.waitForSelector('#micStatus:text("Listening")', { timeout: 8000 });
  assert.equal(await page.isVisible('#result'), false);
  assert.equal(await page.getAttribute('#practice', 'data-index'), '0');

  await mic.evaluate((m, pitches) => m.play(...pitches), am);
  await page.waitForSelector('#feedback:text("Am")');
  assert.equal(await page.getAttribute('#practice', 'data-index'), '0');
  assert.equal(await page.isVisible('#result'), false);
  await mic.evaluate((m, pitches) => m.play(...pitches), em);
  await page.waitForSelector('#result[open]');
  assert.match(await page.textContent('#stats'), /Heard Em after 2 tries/);
  assert.equal(await page.textContent('#compactTotal'), '1/' + lessons.length);
  await page.keyboard.press('Escape');
  await page.click('#pickMode');
  await page.waitForSelector('#pickMode[aria-pressed="true"]');
  assert.equal(await page.getAttribute('#strumMode', 'aria-pressed'), 'false');
  await mic.evaluate(m => m.play(40));
  await page.waitForSelector('#practice[data-index="1"]');
  assert.equal(await mic.evaluate(m => m.requests()), 1, 'changing modes reuses the microphone');
  await page.reload();
  await page.waitForSelector('#pickMode[aria-pressed="true"]');
  assert.equal(await page.textContent('#compactTotal'), '1/' + lessons.length);
  assert.deepEqual(errors, []);
});

test('the mic checks the new chord on a switch and reports changes separately from total strums', async t => {
  const { page, mic, errors } = await guitar(t, { size: 'desktop' });
  await page.click('#changeLink');
  await page.selectOption('#firstChord', 'G');
  await page.selectOption('#secondChord', 'C');
  await page.fill('#changeSpeed', '60');
  await page.click('#mic');
  await page.waitForSelector('#changeStatus:text("Mic on")');
  // Hold the output clock at the decision time while real microphone frames
  // arrive. The matcher subtracts the analysis delay before judging the beat.
  const clock = await page.evaluateHandle(() => {
    const state = { now: 0, entry: null };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (args[0] > 0 && state.entry === null) {
        state.entry = args[0] + 4;
        Object.defineProperties(this.context, {
          currentTime: { get: () => state.now }, outputLatency: { value: 0 }, baseLatency: { value: 0 },
        });
        AudioBufferSourceNode.prototype.start = start;
      }
      return Reflect.apply(start, this, args);
    };
    return state;
  });
  const seek = seconds => clock.evaluate((c, offset) => { c.now = c.entry + offset; }, seconds);
  const play = chord => mic.evaluate((m, pitches) => m.play(...pitches),
    lessons.find(l => l.chord === chord).steps.map(s => guitarPitch(s.string, s.fret)));
  await page.click('#startChanges');
  await page.waitForSelector('#changeCue:text("Count in")');
  await seek(0.28);
  await play('G');
  await page.waitForSelector('#changeBars b[data-state=clean]');
  await seek(4.28);
  await play('C');
  await page.waitForSelector('#changeBars b[data-state=clean]:text("C")');
  await seek(8.28);
  await play('C');
  await page.waitForSelector('#changeStatus:text("Heard C")');
  await seek(16);
  await page.waitForSelector('#changeResult[open]');
  assert.match(await page.textContent('#changeTitle'), /1 of 3 changes/);
  assert.match(await page.textContent('#changeStats'), /2 of 16 strums on time.*14 missed.*1 wrong/);
  assert.equal(await page.textContent('#percent'), '0%');
  await page.click('#editChanges');
  await page.click('#startChanges');
  await page.click('#mic');
  await page.waitForSelector('#changePractice[data-running=false]');
  assert.equal(await page.isVisible('#changeResult'), false);
  assert.deepEqual(errors, []);
});
