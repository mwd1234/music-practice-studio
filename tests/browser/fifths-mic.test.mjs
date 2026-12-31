import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, outputMeter } from './open.mjs';
import { sharedApp } from './shared-app.mjs';

/** @type {Awaited<ReturnType<typeof launch>>} */
let app;
before(async () => { app = await launch(); });
after(() => app?.close());

/** Pre-render the app's isolated piano samples with and without the middle
 * note. The simulated input stream never connects to the speakers.
 * @param {import('playwright-core').Page} page
 * @param {{onsetMs:number, durationMs:number}} [timedChord] One strike on Playwright's clock. */
function pianoInput(page, timedChord) {
  return page.evaluateHandle(async timedChord => {
    const NativeContext = window.AudioContext;
    const input = new NativeContext();
    let sink = input.createMediaStreamDestination();
    let requests = 0, bus, strikeSamples = 0;
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      requests++;
      await input.resume();
      return sink.stream;
    } });
    // Keep the real stream and track lifetime, but play the chord on the
    // analyser's clock. Passing the attack between two AudioContexts can
    // repeat or drop a block of samples and add a phantom note.
    const createSource = AudioContext.prototype.createMediaStreamSource;
    AudioContext.prototype.createMediaStreamSource = function (stream) {
      const source = createSource.call(this, stream);
      if (stream !== sink.stream) return source;
      bus = this.createGain();
      source.connect(bus);
      if (timedChord) {
        const connect = bus.connect.bind(bus);
        bus.connect = meter => {
          useCaptureClock(meter);
          return connect(meter);
        };
      }
      return bus;
    };
    const { files } = (await (await fetch('/sound/piano.json')).json()).samples;
    const available = Object.keys(files).map(Number);
    const notes = await Promise.all([60, 64, 67].map(async midi => {
      const key = available.reduce((a, b) => Math.abs(midi - a) <= Math.abs(midi - b) ? a : b);
      const bytes = await (await fetch('/sound/' + files[key])).arrayBuffer();
      return { midi, buffer: await input.decodeAudioData(bytes), rate: 2 ** ((midi - key) / 12) };
    }));
    function render(omitThird, sampleRate = input.sampleRate) {
      // Half a second of silence at the end lets the recognizer release.
      const ctx = new OfflineAudioContext(1, sampleRate, sampleRate);
      const gain = ctx.createGain();
      gain.gain.value = 1 / 3;
      gain.gain.setValueAtTime(1 / 3, 0.4);
      gain.gain.linearRampToValueAtTime(0, 0.5);
      gain.connect(ctx.destination);
      for (const { midi, buffer, rate } of notes) {
        if (omitThird && midi === 64) continue;
        const note = ctx.createBufferSource();
        note.buffer = buffer;
        note.playbackRate.value = rate;
        note.connect(gain);
        note.start();
      }
      return ctx.startRendering();
    }
    let full = await render(false);
    const partial = await render(true);
    function checkInput() {
      const [track] = sink.stream.getAudioTracks();
      if (!track?.enabled || track.readyState !== 'live' || bus?.context.state !== 'running') {
        throw new Error('Piano test mic is disabled or disconnected.');
      }
    }
    // Playwright advances setInterval, but Web Audio has its own clock.
    // Give this analyser the matching window of the recorded piano samples,
    // padded with silence before and after the single strike.
    /** @param {AnalyserNode} meter */
    function useCaptureClock(meter) {
      const { context, fftSize } = meter;
      const rate = context.sampleRate;
      const onset = fftSize + Math.round(rate * timedChord.onsetMs / 1000);
      const length = Math.round(rate * Math.min(full.duration, timedChord.durationMs / 1000));
      const signal = new Float32Array(onset + length);
      // Reading PCM directly bypasses Web Audio's resampling. Interpolate
      // the rendered chord at each capture time to keep its pitch and length.
      const pcm = full.getChannelData(0);
      for (let i = 0; i < length; i++) {
        const position = i * full.sampleRate / rate;
        const left = Math.floor(position);
        const right = pcm[left + 1] ?? pcm[left];
        signal[onset + i] = pcm[left] + (position - left) * (right - pcm[left]);
      }
      // Exclude the analyser's leading silence. Overlapping reads repeat samples.
      strikeSamples = signal.length - onset;
      const start = performance.now();
      Object.defineProperty(context, 'currentTime', { get: () => (performance.now() - start) / 1000 });
      meter.getFloatTimeDomainData = samples => {
        checkInput();
        const offset = Math.round(context.currentTime * rate);
        samples.fill(0);
        samples.set(signal.subarray(offset, offset + samples.length));
      };
    }
    return {
      requests: () => requests,
      ended: () => sink.stream.getTracks().every(track => track.readyState === 'ended'),
      rates: () => [full.sampleRate, bus.context.sampleRate],
      strikeSamples: () => strikeSamples,
      async nextStrike(renderRate, captureRate) {
        full = await render(false, renderRate);
        sink = input.createMediaStreamDestination();
        // Only the next mic connection should use the requested device rate.
        window.AudioContext = class extends NativeContext {
          constructor(options = {}) {
            window.AudioContext = NativeContext;
            super({ ...options, sampleRate: captureRate });
          }
        };
      },
      play(omitThird = false) {
        checkInput();
        return new Promise((resolve, reject) => {
          const source = bus.context.createBufferSource();
          source.buffer = omitThird ? partial : full;
          source.connect(bus);
          const timeout = setTimeout(() => reject(new Error('Piano test input did not finish')), 5000);
          source.onended = () => { clearTimeout(timeout); resolve(true); };
          // Leave silence for the recognizer to arm, measured in captured audio.
          source.start(bus.context.currentTime + 0.25);
        });
      },
    };
  }, timedChord);
}

test('fifths ignores its own preview, reports a missing third and hears a fresh C-major chord', async t => {
  const { page, context, errors } = await app.open('smallPhone');
  t.after(() => context.close());
  page.setDefaultTimeout(6500);
  const mic = await pianoInput(page);
  const output = await outputMeter(page);
  const state = value => page.waitForSelector('#chordFeedback[data-state="' + value + '"]');
  await page.tap('#learn');
  await page.tap('#openFifths');
  await page.tap('#fifthsWheel [aria-label^="C major"]');
  await page.tap('#fifthsTryPiano');
  await page.waitForSelector('#chordDialog[open]');
  const target = await page.textContent('#chordTarget');
  assert.match(target, /C major/);
  assert.deepEqual(await page.locator('#chordNotes span').allTextContents(), ['C4', 'E4', 'G4']);
  await page.tap('#chordHints');
  assert.deepEqual(await page.locator('#chordNotes span').allTextContents(), ['Lowest', 'Middle', 'Top']);
  await page.tap('#chordHints');
  assert.equal(await mic.evaluate(m => m.requests()), 0, 'opening the exercise must not request capture');
  await page.tap('#chordMic');
  await state('listening');
  assert.equal(await mic.evaluate(m => m.requests()), 1);
  // Simulate the laptop microphone picking up the preview itself.
  await page.tap('#chordHear');
  await state('preview');
  await page.waitForFunction(playing => playing(), output);
  await mic.evaluate(m => m.play());
  await state('listening');
  await page.waitForTimeout(250);
  assert.equal(await page.getAttribute('#chordFeedback', 'data-state'), 'listening');

  await Promise.all([
    mic.evaluate(m => m.play(true)),
    state('retry').then(async () => {
      assert.equal(await output.evaluate(playing => playing()), false, 'input is never monitored');
    }),
  ]);
  assert.match(await page.textContent('#chordFeedback'), /\bE4\b/);
  assert.deepEqual(await page.locator('#chordNotes [data-note]').evaluateAll(chips => chips.map(chip => chip.getAttribute('data-note'))),
    ['heard', 'missing', 'heard']);
  await mic.evaluate(m => m.play());
  await state('correct');
  assert.equal(await page.locator('#chordNotes [data-note=heard]').count(), 3);
  await page.tap('#chordNext');
  await state('listening');
  assert.match(await page.textContent('#chordTarget'), /G major/);
  assert.match(await page.textContent('#chordCount'), /2 of 12 · 1 matched/);
  await page.waitForTimeout(250);
  assert.equal(await page.getAttribute('#chordFeedback', 'data-state'), 'listening');
  assert.equal(await mic.evaluate(m => m.requests()), 1);
  await page.tap('#chordDialog .close');
  await page.waitForFunction(m => m.ended(), mic);
  assert.equal(await page.isVisible('#fifthsDialog'), true);
  assert.deepEqual(errors, []);
});

test('a played chord earns a lesson mark independent of the written check', async t => {
  const { page, context, errors } = await app.open();
  t.after(() => context.close());
  page.setDefaultTimeout(6500);
  const mic = await pianoInput(page);
  const lesson = async () => {
    await page.click('#learn');
    await page.click('#openFifths');
    await page.locator('.fifthsTabs button', { hasText: 'Lessons' }).click();
  };
  await lesson();
  await page.click('#fifthsLessonPlay');
  await page.click('#chordMic');
  await page.waitForSelector('#chordFeedback[data-state="listening"]');
  await mic.evaluate(m => m.play());
  await page.waitForSelector('#chordFeedback[data-state="correct"]');
  await page.keyboard.press('Escape');
  await page.waitForFunction(m => m.ended(), mic);
  assert.match(await page.textContent('#fifthsLessonPlay'), /Played on piano/);
  await page.reload();
  await page.waitForSelector('.bar');
  await lesson();
  assert.match(await page.textContent('#fifthsLessonPlay'), /Played on piano/);
  assert.match(await page.textContent('.fifthsCount'), /^0 of 13/);
  assert.equal(await page.isVisible('#fifthsNext'), false);
  assert.deepEqual(errors, []);
});

test('a fifths lesson opens chord practice and leaves the lesson usable after permission denial', async t => {
  const { page, context, errors } = await app.open('smallLandscape');
  t.after(() => context.close());
  page.setDefaultTimeout(6500);
  await page.evaluate(() => Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
    value: async () => { throw new DOMException('Declined', 'NotAllowedError'); },
  }));
  await page.tap('#learn');
  await page.tap('#openFifths');
  await page.locator('.fifthsTabs button', { hasText: 'Lessons' }).tap();
  const chapter = await page.textContent('#fifthsChapter');
  await page.tap('#fifthsLessonPlay');
  await page.waitForSelector('#chordDialog[open]');
  await page.tap('#chordMic');
  await page.waitForSelector('#chordFeedback[data-state="denied"]');
  assert.match(await page.textContent('#chordFeedback'), /mic|access|permission/i);
  await page.tap('#chordDialog .close');
  assert.equal(await page.textContent('#fifthsChapter'), chapter);
  await page.locator('.fifthsReplies button', { hasText: 'C major and A minor' }).tap();
  assert.match(await page.textContent('.fifthsFeedback'), /^Correct/);
  assert.deepEqual(errors, []);
});

test('hands-free practice advances once, returns a borrowed mic and shares the played mark', async t => {
  const shared = await sharedApp(t);
  const { page, errors } = await shared.open();
  const { page: second, errors: other } = await shared.open('phone');
  for (const tab of [page, second]) tab.setDefaultTimeout(9000);
  const mic = await pianoInput(page);
  await page.click('#learn');
  // The borrowed mic connects in Learn, before the lesson opens.
  await page.waitForSelector('#calibrateMic:enabled', { state: 'attached' });
  await Promise.all([
    page.waitForResponse('**/api/library/calibration'),
    page.click('#connectMic'),
  ]);
  await page.waitForSelector('#micTest:visible');
  await page.waitForSelector('#calibrateMic:enabled');
  assert.equal(await page.textContent('#profileNotice'), '');
  await page.click('#openFifths');
  await page.locator('.fifthsTabs button', { hasText: 'Lessons' }).click();
  await page.click('#fifthsLessonPlay');
  await page.waitForSelector('#chordFeedback[data-state=listening]');
  await page.click('#chordHints');
  assert.doesNotMatch(await page.textContent('#chordNotes'), /C4/);
  await page.check('#chordAuto');
  await Promise.all([
    mic.evaluate(m => m.play()),
    page.waitForSelector('#chordFeedback:not([data-state=listening])').then(async feedback => {
      assert.equal(await feedback.getAttribute('data-state'), 'correct', await feedback.innerText());
    }),
  ]);
  await page.waitForSelector('#chordTarget:text("G major")');
  assert.match(await page.textContent('#chordCount'), /2 of 12 · 1 matched/);
  assert.equal(await mic.evaluate(m => m.requests()), 1);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#fifthsStorage:text("Shared on this computer")');
  await page.keyboard.press('Escape');
  assert.equal(await page.getAttribute('#connectMic', 'aria-pressed'), 'true');
  assert.equal(await mic.evaluate(m => m.ended()), false);
  await page.click('#connectMic');
  await page.waitForFunction(m => m.ended(), mic);
  await second.tap('#learn');
  await second.tap('#openFifths');
  await second.locator('.fifthsTabs button', { hasText: 'Lessons' }).tap();
  await second.locator('#fifthsLessonPlay', { hasText: 'Played on piano' }).waitFor();
  assert.equal(await second.isVisible('#fifthsNext'), false);
  assert.deepEqual([...errors, ...other], []);

  // Reuse the phone's loaded lesson and one paused clock across fresh connections.
  const chord = { onsetMs: 240, durationMs: 235 };
  const input = await pianoInput(second, chord);
  await second.clock.pauseAt(new Date());
  /** @param {import('node:test').TestContext} trial
   * @param {number[]} [rates] Render and capture rates, respectively. */
  async function checkFirstChord(trial, rates) {
    await second.tap('#fifthsLessonPlay');
    await second.waitForSelector('#chordDialog[open]');
    trial.after(() => second.tap('#chordDialog .close'));
    await second.waitForSelector('#calibrateMic:enabled', { state: 'attached' });
    if (rates) await input.evaluate((m, [from, to]) => m.nextStrike(from, to), rates);

    // Hold the real reply after parsing so the request's timeout can't
    // interrupt the strike while the browser clock is paused.
    const reply = await second.evaluateHandle(() => {
      const json = Response.prototype.json;
      let held = false, resume;
      const gate = new Promise(resolve => { resume = resolve; });
      Response.prototype.json = async function () {
        const data = await json.call(this);
        if (!this.url.endsWith('/api/library/calibration')) return data;
        held = true;
        await gate;
        return data;
      };
      return {
        held: () => held,
        release() { Response.prototype.json = json; resume(true); },
      };
    });
    const level = () => second.locator('#chordMic b').evaluate(bar =>
      bar.getBoundingClientRect().width / bar.parentElement.clientWidth);
    try {
      await second.tap('#chordMic');
      await second.waitForSelector('#chordFeedback[data-state=listening]');
      await second.waitForFunction(r => r.held(), reply);
      if (rates) assert.deepEqual(await input.evaluate(m => m.rates()), rates);
      await second.clock.runFor(chord.onsetMs);
      assert.equal(await level(), 0, 'the meter starts silent');
      await second.clock.runFor(60);
      assert.ok(await level() > 0.1, 'the Fifths meter rises during the attack');
      assert.equal(await second.isVisible('#chordMic b'), true);
      assert.equal(await second.isDisabled('#calibrateMic'), true);
      assert.equal(await second.getAttribute('#chordFeedback', 'data-state'), 'listening');
    } finally {
      await reply.evaluate(r => r.release());
    }
    await second.waitForSelector('#calibrateMic:enabled', { state: 'attached' });
    assert.equal(await second.textContent('#profileNotice'), '');
    const levelAfterReply = await level();
    // Finish the same strike and let it decay. A reset at 60 ms would
    // leave too little of the chord for the detector to recognize it.
    await second.clock.runFor(chord.durationMs + 120);
    assert.equal(await second.getAttribute('#chordFeedback', 'data-state'), 'correct');
    assert.equal(await second.locator('#chordNotes [data-note=heard]').count(), 3);
    assert.ok(levelAfterReply > 0.1, 'the reply leaves the meter active');
    assert.equal(await level(), 0, 'the meter falls back to silence');
    await second.tap('#chordMic');
    assert.equal(await input.evaluate(m => m.ended()), true);
    assert.deepEqual(other, []);
  }
  await t.test('the Fifths meter follows a short first chord through a late calibration reply',
    trial => checkFirstChord(trial));
  // A 235 ms strike spans 10,363.5 samples at 44.1 kHz, rounded to 10,364.
  for (const [renderRate, captureRate, expectedSamples] of [
    [44100, 48000, 11_280],
    [48000, 44100, 10_364],
  ]) {
    await t.test(`Fifths recognizes a ${renderRate} Hz chord captured at ${captureRate} Hz`, async trial => {
      await checkFirstChord(trial, [renderRate, captureRate]);
      assert.equal(await input.evaluate(m => m.strikeSamples()), expectedSamples,
        `235 ms at ${captureRate} Hz`);
    });
  }
});
