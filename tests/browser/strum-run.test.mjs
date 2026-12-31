import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { installGuitarMic, launch, SIZES } from './open.mjs';
import { guitarPitch, lessons } from '../../app/js/music/guitar.js';
import { micPollMs } from '../../app/js/input/chords.js';

/** @type {Awaited<ReturnType<typeof launch>>} */
let app;
before(async () => { app = await launch(); });
after(() => app?.close());

// Control only the output clock. At 60 BPM the first click is four seconds
// before entry, so offsets in seconds also give zero-based beat positions.
/** @param {import('playwright-core').Page} page */
async function startRun(page, bpm = 60) {
  if (await page.isEnabled('#tempo')) await page.fill('#tempo', String(bpm));
  assert.equal(await page.inputValue('#tempo'), String(bpm));
  const clock = await page.evaluateHandle(countIn => {
    const state = { now: 0, entry: null };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (args[0] > 0 && state.entry === null) {
        state.entry = args[0] + countIn;
        Object.defineProperties(this.context, {
          currentTime: { get: () => state.now }, outputLatency: { value: 0 }, baseLatency: { value: 0 },
        });
        AudioBufferSourceNode.prototype.start = start;
      }
      return Reflect.apply(start, this, args);
    };
    return state;
  }, 4 * 60 / bpm);
  await page.click('#play');
  await page.waitForSelector('#run[data-state="playing"]');
  await page.waitForFunction(state => state.entry !== null, clock);
  return (seconds, beforePaint = null) => clock.evaluate(async (state, { offset, beforePaint }) => {
    state.now = state.entry + offset;
    beforePaint?.(offset);
    await new Promise(resolve => requestAnimationFrame(resolve));
  }, { offset: seconds, beforePaint });
}

test('open the strum lane from a phone, tap the offbeat and stop without a result', async t => {
  const { page, context, errors } = await app.open('phone');
  t.after(() => context.close());
  await page.goto(new URL('/guitar/', page.url()).href);
  await page.tap('#menu');
  await page.tap('#strumLink');
  await page.waitForURL('**/guitar/strum/');
  await page.waitForSelector('#play');
  assert.equal(await page.inputValue('#progression'), 'g-c-d');
  assert.equal(await page.inputValue('#pattern'), 'lift');
  assert.equal(await page.inputValue('#mode'), 'mic');
  await page.selectOption('#mode', 'tap');
  await page.selectOption('#loops', '1');
  const seek = await startRun(page);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await seek(0);
  await page.tap('#down');
  await seek(1);
  await page.tap('#down');
  await seek(1.5);
  await page.tap('#up');
  assert.equal(Number(await page.textContent('#score')), 300);
  assert.equal(Number(await page.textContent('#combo')), 3);
  await page.setViewportSize(SIZES.smallLandscape);
  await seek(4.05);
  assert.equal(await page.textContent('#now'), 'C');
  assert.equal(await page.textContent('#upNext'), 'D');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.tap('#stop');
  await page.waitForSelector('#run[data-state="ready"]');
  assert.equal(await page.isVisible('#report'), false);
  assert.deepEqual(errors, []);
});

test('keyboard scoring checks direction, recovers after misses and follows four chords across two laps', async t => {
  const { page, context, errors } = await app.open();
  t.after(() => context.close());
  await page.goto(new URL('/guitar/strum/', page.url()).href);
  await page.selectOption('#progression', 'g-d-em-c');
  await page.selectOption('#mode', 'tap');
  await page.selectOption('#pattern', 'alternate');
  await page.selectOption('#loops', '2');
  const seek = await startRun(page);
  await seek(-1);
  await page.keyboard.press('ArrowDown');
  assert.equal(Number(await page.textContent('#score')), 0, 'ignore the count-in');
  await seek(0);
  await page.keyboard.press('ArrowDown');
  await seek(0.5);
  await page.keyboard.press('ArrowUp');
  assert.equal(Number(await page.textContent('#combo')), 2);
  await seek(1);
  await page.keyboard.press('ArrowUp');
  assert.equal(Number(await page.textContent('#score')), 200, 'wrong direction earns no points');
  assert.equal(Number(await page.textContent('#combo')), 0);
  for (const [beat, chord] of [[4, 'D'], [8, 'Em'], [12, 'C'], [16, 'G']]) {
    await seek(beat);
    assert.equal(await page.textContent('#now'), chord);
  }
  await page.keyboard.press('ArrowDown');
  assert.equal(Number(await page.textContent('#score')), 300);
  assert.equal(Number(await page.textContent('#combo')), 1);
  await seek(32.1);
  await page.waitForSelector('#report[open]');
  assert.match(await page.textContent('#summary'), /on time/i);
  await page.click('#retry');
  await page.waitForSelector('#run[data-state="playing"]');
  assert.equal(Number(await page.textContent('#score')), 0);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#run[data-state="ready"]');
  assert.equal(await page.inputValue('#progression'), 'g-d-em-c');
  assert.deepEqual(errors, []);
});

test('follow mode reaches the final bar without asking for a microphone or grading the player', async t => {
  const { page, context, errors } = await app.open();
  t.after(() => context.close());
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      console.error('Unexpected microphone request');
      throw new DOMException('Declined', 'NotAllowedError');
    } });
  });
  await page.goto(new URL('/guitar/strum/', page.url()).href);
  await page.selectOption('#mode', 'follow');
  await page.selectOption('#pattern', 'skip');
  await page.selectOption('#loops', '1');
  const seek = await startRun(page);
  await seek(11.8);
  assert.equal(await page.textContent('#now'), 'D');
  assert.equal(await page.isVisible('#report'), false);
  await seek(12.1);
  await page.waitForSelector('#report[open]');
  assert.match(await page.textContent('#summary'), /unscored/i);
  await page.click('#edit');
  await page.waitForSelector('#run[data-state="ready"]');
  assert.equal(await page.inputValue('#pattern'), 'skip');
  assert.deepEqual(errors, []);
});

const chordNotes = chord => lessons.find(l => l.chord === chord).steps.map(s => guitarPitch(s.string, s.fret));

/** Install a private stream before navigation. Only the input clock runs
 * in real time, and recordings never connect to the speaker destination.
 * @param {import('playwright-core').Page} page */
async function selectMic(page, deny = false) {
  await installGuitarMic(page, deny);
  await page.goto(new URL('/guitar/strum/', page.url()).href);
  await page.selectOption('#mode', 'mic');
  const mic = await page.evaluateHandle(() => /** @type {any} */ (window).testMic);
  assert.equal(await mic.evaluate(m => m.requests()), 0, 'selecting mic mode does not request access');
  return mic;
}

test('free play hears both directions without a target and keeps only the eight latest attacks', async t => {
  const { page, context, errors } = await app.open();
  t.after(() => context.close());
  const mic = await selectMic(page);
  await page.click('#freeLink');
  await page.waitForURL('**/guitar/strum/#free');
  await page.waitForSelector('#freePlay');
  assert.equal(await mic.evaluate(m => m.requests()), 0);
  assert.equal(await page.isVisible('#play'), false);
  await page.click('#freeMic');
  await page.waitForSelector('#freeMic:text("Stop listening")');
  assert.equal(await mic.evaluate(m => m.requests()), 1);
  const history = page.locator('#freeHistory > *');
  let attacks = 0;
  async function play(notes, gap = 0.018) {
    await mic.evaluate((m, args) => m.play(args.notes, args.gap), { notes, gap });
    // The same name can be displayed twice. Each input must add exactly
    // one reading, even once the history has reached its eight-item cap.
    attacks++;
    assert.equal(await page.textContent('#freeCount'), attacks + (attacks === 1 ? ' strum' : ' strums'));
  }
  await play(chordNotes('G'));
  assert.equal(await page.textContent('#freeChord'), 'G');
  assert.match(await page.textContent('#freeStroke'), /Down/i);
  assert.match(await page.textContent('#freeStandard'), /Down/i);
  assert.match(await page.textContent('#freePersonal'), /Not calibrated/i);
  await play(chordNotes('C').reverse());
  assert.equal(await page.textContent('#freeChord'), 'C');
  assert.match(await page.textContent('#freeStroke'), /Up/i);
  assert.equal(await history.count(), 2);
  assert.match(await history.first().textContent(), /C/);
  assert.match(await history.last().textContent(), /G/);
  await history.last().click();
  assert.equal(await page.textContent('#freeChord'), 'G');
  assert.match(await page.textContent('#freeStroke'), /Down/i);
  assert.match(await page.textContent('#freeStandard'), /Down/i);
  assert.equal(await mic.evaluate(m => m.ended()), false);
  await history.first().click();
  assert.equal(await page.textContent('#freeChord'), 'C');
  assert.match(await page.textContent('#freeStroke'), /Up/i);
  // Simultaneous plucks have no direction. A lone string has no chord.
  // Neither may leave a previous confident guess in the live readout.
  await play(chordNotes('C'), 0);
  assert.equal(await page.textContent('#freeChord'), 'C');
  assert.match(await page.textContent('#freeStroke'), /Unclear/i);
  await play([64]);
  assert.equal(await page.textContent('#freeChord'), 'Unknown');
  assert.match(await page.textContent('#freeStroke'), /Unclear/i);
  assert.equal(await history.first().getAttribute('aria-label'), 'Strum 4, unknown chord, Unclear');
  for (let i = 0; i < 5; i++) await play(chordNotes('Em'));
  assert.equal(await history.count(), 8);
  assert.match(await history.first().textContent(), /Em/);
  assert.match(await history.last().textContent(), /C/);
  await page.click('#freeClear');
  assert.equal(await history.count(), 0);
  assert.equal(await mic.evaluate(m => m.ended()), false);
  await page.click('#runLink');
  await page.waitForSelector('#play');
  await page.waitForFunction(m => m.ended(), mic);
  assert.equal(await page.isVisible('#report'), false);
  assert.deepEqual(errors, []);
});

test('free play compares the same stroke with saved calibration and releases the mic before recalibrating', async t => {
  const { page, context, errors } = await app.open('phone');
  t.after(() => context.close());
  await page.evaluate(() => localStorage.setItem('strum-run:calibration:v1', JSON.stringify({
    down: { gap: 16, brightness: -.25 }, up: { gap: 19, brightness: .4 },
  })));
  const mic = await selectMic(page);
  await page.selectOption('#mode', 'tap');
  await page.tap('#freeLink');
  await page.tap('#freeMic');
  await page.waitForSelector('#freeMic:text("Stop listening")');
  await mic.evaluate((m, notes) => m.play(notes), chordNotes('C').reverse());
  assert.match(await page.textContent('#freeStandard'), /Up/i);
  assert.match(await page.textContent('#freePersonal'), /Up/i);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize(SIZES.smallLandscape);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.tap('#calibrate');
  await page.waitForSelector('#calibration[open]');
  await page.waitForFunction(m => m.ended(), mic);
  await page.tap('#calReset');
  await page.tap('#calClose');
  await page.waitForSelector('#freeMic:text("Start listening")');
  await page.waitForSelector('#freePersonal:text("Not calibrated")');
  assert.equal(await page.textContent('#freeChord'), 'C', 'changing calibration preserves the selected attack');
  assert.match(await page.textContent('#freeStandard'), /Up/i);
  assert.equal(await page.locator('#freeHistory > *').count(), 1);
  await page.tap('#runLink');
  await page.waitForSelector('#play');
  assert.equal(await page.inputValue('#mode'), 'tap');
  assert.equal(await page.isVisible('#calibrate'), false);
  assert.equal(await mic.evaluate(m => m.requests()), 1);
  assert.deepEqual(errors, []);
});

test('the Guitar 101 drawer opens free play directly and mic denial leaves the run available', async t => {
  const { page, context, errors } = await app.open('phone');
  t.after(() => context.close());
  await selectMic(page, true);
  await page.goto(new URL('/guitar/', page.url()).href);
  await page.tap('#menu');
  await page.tap('#freeLink');
  await page.waitForURL('**/guitar/strum/#free');
  await page.waitForSelector('#freePlay');
  const requests = () => page.evaluate(() => /** @type {any} */ (window).testMic.requests());
  assert.equal(await requests(), 0);
  await page.tap('#freeMic');
  await page.waitForSelector('#freeStatus:text("blocked")');
  await page.tap('#runLink');
  await page.waitForSelector('#play');
  assert.equal(await requests(), 1);
  assert.deepEqual(errors, []);
});

test('calibration learns six alternating Em strokes, survives reload and can be cleared', async t => {
  const { page, context, errors } = await app.open();
  t.after(() => context.close());
  const mic = await selectMic(page);
  await page.click('#calibrate');
  await page.waitForSelector('#calibration[open]');
  assert.equal(await mic.evaluate(m => m.requests()), 0, 'opening the instructions does not connect the mic');
  await page.click('#calStart');
  await page.waitForSelector('#calListening');
  assert.match(await page.textContent('#calPrompt'), /Down/);
  assert.equal(await mic.evaluate(m => m.requests()), 1);
  await mic.evaluate((m, notes) => m.play(notes), chordNotes('G'));
  assert.match(await page.textContent('#calFeedback'), /Em/);
  assert.equal(await page.textContent('#calProgress'), '0 of 6 strums', 'a different chord cannot train the profile');
  for (let i = 0; i < 6; i++) {
    const up = i % 2 === 1;
    assert.match(await page.textContent('#calPrompt'), up ? /Up/i : /Down/i);
    const notes = chordNotes('Em');
    await mic.evaluate((m, pitches) => m.play(pitches), up ? notes.reverse() : notes);
    assert.equal(await page.textContent('#calProgress'), (i + 1) + ' of 6 strums');
  }
  assert.equal(await mic.evaluate(m => m.ended()), true, 'saving disconnects the microphone');
  await page.click('#calClose');
  await page.reload();
  await page.waitForSelector('#calibrationStatus:text("Calibrated")');
  const afterReload = await page.evaluateHandle(() => /** @type {any} */ (window).testMic);
  assert.equal(await afterReload.evaluate(m => m.requests()), 0);
  const seek = await startRun(page);
  await seek(.28);
  await afterReload.evaluate((m, notes) => m.play(notes), chordNotes('G'));
  assert.equal(Number(await page.textContent('#score')), 100, 'a calibrated run still grades the selected progression');
  await page.click('#stop');
  assert.equal(await afterReload.evaluate(m => m.ended()), true);
  await page.click('#calibrate');
  await page.click('#calReset');
  await page.reload();
  await page.waitForSelector('#calibrate');
  assert.doesNotMatch(await page.textContent('#calibrationStatus'), /Calibrated/);
  assert.deepEqual(errors, []);
});

test('closing an unfinished calibration disconnects the mic and leaves other modes playable', async t => {
  const { page, context, errors } = await app.open('phone');
  t.after(() => context.close());
  const mic = await selectMic(page);
  await page.tap('#calibrate');
  await page.tap('#calStart');
  await page.waitForSelector('#calListening');
  await mic.evaluate((m, notes) => m.play(notes), chordNotes('Em'));
  assert.equal(await page.textContent('#calProgress'), '1 of 6 strums');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#calibration', { state: 'hidden' });
  await page.waitForFunction(m => m.ended(), mic);
  assert.doesNotMatch(await page.textContent('#calibrationStatus'), /Calibrated/);
  await page.selectOption('#mode', 'tap');
  assert.equal(await page.isVisible('#calibrate'), false);
  await page.tap('#play');
  await page.waitForSelector('#run[data-state="playing"]');
  await page.tap('#stop');
  assert.equal(await mic.evaluate(m => m.requests()), 1);
  assert.deepEqual(errors, []);
});

test('blocked mic access during recalibration preserves the existing profile and releases the dialog', async t => {
  const { page, context, errors } = await app.open();
  t.after(() => context.close());
  await page.evaluate(() => localStorage.setItem('strum-run:calibration:v1', JSON.stringify({
    down: { gap: 16, brightness: -.25 }, up: { gap: 19, brightness: .4 },
  })));
  const mic = await selectMic(page, true);
  await page.click('#calibrate');
  await page.click('#calStart');
  await page.waitForSelector('#calFeedback:text("blocked")');
  assert.equal(await page.isVisible('#calListening'), false);
  assert.equal(await page.textContent('#calStart'), 'Recalibrate');
  await page.click('#calClose');
  assert.equal(await page.textContent('#calibrationStatus'), 'Calibrated');
  assert.equal(await mic.evaluate(m => m.requests()), 1);
  assert.deepEqual(errors, []);
});

test('mic mode checks each new chord at the attack time and releases the stream on stop', async t => {
  const { page, context, errors } = await app.open();
  t.after(() => context.close());
  const mic = await selectMic(page);
  const play = chord => mic.evaluate((m, pitches) => m.play(pitches), chordNotes(chord));
  const seek = await startRun(page);
  assert.equal(await mic.evaluate(m => m.requests()), 1);
  assert.equal(await page.isVisible('#pads'), false);
  // Hold the output clock at recognition time so the mic must subtract
  // analysis latency to award a hit rather than expiring the target.
  await seek(0.28);
  await play('G');
  assert.equal(Number(await page.textContent('#score')), 100);
  await seek(4.28);
  await play('C');
  assert.equal(Number(await page.textContent('#score')), 200);
  await seek(8.28);
  await play('C');
  assert.match(await page.textContent('#hit'), /Heard C.*Try D/);
  assert.equal(Number(await page.textContent('#score')), 200);
  await page.click('#stop');
  await page.waitForSelector('#run[data-state="ready"]');
  assert.equal(await mic.evaluate(m => m.ended()), true);
  assert.deepEqual(errors, []);
});

test('a delayed mic attack is graded once regardless of whether the lane updates first', async t => {
  for (const laneFirst of [false, true]) {
    const { page, context, errors } = await app.open();
    t.after(() => context.close());
    const mic = await selectMic(page);
    await page.selectOption('#pattern', 'basic');
    await page.selectOption('#loops', '1');
    // Drive just the microphone poll and its capture clock. A single string
    // 120 ms into beat one should be graded as one wrong chord.
    const poll = await page.evaluateHandle(pollMs => {
      let now = 0, capture, read;
      const source = AudioContext.prototype.createMediaStreamSource;
      AudioContext.prototype.createMediaStreamSource = function (stream) {
        capture = this;
        Object.defineProperty(this, 'currentTime', { get: () => now });
        return source.call(this, stream);
      };
      const samples = AnalyserNode.prototype.getFloatTimeDomainData;
      AnalyserNode.prototype.getFloatTimeDomainData = function (data) {
        if (this.context !== capture) return samples.call(this, data);
        const rate = this.context.sampleRate;
        for (let i = 0; i < data.length; i++) {
          const time = now - (data.length - i) / rate - 0.12;
          const gain = Math.max(0, Math.min(1, time / .004, (.5 - time) / .05));
          data[i] = .04 * gain * Math.sin(2 * Math.PI * 330 * time);
        }
      };
      const timers = /** @type {Window} */ (window);
      const interval = timers.setInterval.bind(timers);
      timers.setInterval = (fn, ms, ...args) => {
        if (ms !== pollMs) return interval(fn, ms, ...args);
        read = fn;
        return 0;
      };
      return seconds => { now = seconds; read(); };
    }, micPollMs);
    const seek = await startRun(page);
    await seek(.516);
    await poll.evaluate((run, step) => { for (let ms = 0; ms <= 516; ms += step) run(ms / 1000); }, micPollMs);
    // A 228 ms pause crosses the old expiry at 0.25 + 0.45 seconds.
    await seek(.744, laneFirst ? null : poll);
    if (laneFirst) await poll.evaluate(run => run(.744));
    assert.equal(await page.textContent('#hit'), 'Try G');
    // A frozen capture clock must still let the last beat expire.
    await seek(12.5);
    await page.waitForSelector('#report[open]');
    const summary = await page.textContent('#breakdown');
    assert.match(summary, /1Wrong chord/);
    assert.match(summary, /11Missed/);
    assert.match(summary, /0Extra/);
    assert.equal(await mic.evaluate(m => m.ended()), true);
    assert.deepEqual(errors, []);
  }
});

test('mic hears a reversed sweep at a switch and reports direction separately from chord mistakes', async t => {
  const { page, context, errors } = await app.open('phone');
  t.after(() => context.close());
  const mic = await selectMic(page);
  await page.selectOption('#loops', '1');
  const seek = await startRun(page);
  async function play(beat, chord, direction) {
    await seek(beat + .28);
    const notes = chordNotes(chord);
    if (direction === 'up') notes.reverse();
    await mic.evaluate((m, args) => m.play(args.notes, args.gap), { notes, gap: direction ? .018 : 0 });
  }
  await play(3, 'G', 'down');
  await play(3.5, 'G', 'up');
  assert.match(await page.textContent('#liveHint'), /G · ↑ Up/);
  assert.equal(Number(await page.textContent('#combo')), 2);
  await play(4, 'C', 'up');
  assert.match(await page.textContent('#hit'), /Heard Up · Try Down/);
  assert.match(await page.textContent('#liveHint'), /C · ↑ Up/);
  assert.equal(Number(await page.textContent('#score')), 200);
  assert.equal(Number(await page.textContent('#combo')), 0);
  await play(5, 'C', null);
  assert.match(await page.textContent('#hit'), /\+60 · Direction unclear/);
  await play(8, 'D', 'down');
  await seek(12.5);
  await page.waitForSelector('#report[open]');
  assert.match(await page.textContent('#resultTitle'), /360 points/);
  const breakdown = await page.textContent('#breakdown');
  assert.match(breakdown, /3\/4Direction/);
  assert.match(breakdown, /1Unclear/);
  assert.match(breakdown, /0Wrong chord/);
  assert.match(breakdown, /1Wrong way/);
  assert.match(breakdown, /1\/2Switches/);
  assert.match(await page.textContent('#advice'), /Bar 2 · C .*sweep down/);
  assert.equal(await mic.evaluate(m => m.ended()), true);
  assert.deepEqual(errors, []);
});

test('denied mic permission leaves follow mode playable without a second permission request', async t => {
  const { page, context, errors } = await app.open('phone');
  t.after(() => context.close());
  const mic = await selectMic(page, true);
  await page.tap('#play');
  await page.waitForSelector('#alert:text("blocked")');
  assert.equal(await page.getAttribute('#run', 'data-state'), 'ready');
  await page.selectOption('#mode', 'follow');
  await page.tap('#play');
  await page.waitForSelector('#run[data-state="playing"]');
  await page.tap('#stop');
  assert.equal(await mic.evaluate(m => m.requests()), 1);
  assert.deepEqual(errors, []);
});

test('reduced motion highlights one fixed bar and a clean run advances the pattern with its own best score', async t => {
  const { page, context, errors } = await app.open();
  t.after(() => context.close());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(new URL('/guitar/strum/', page.url()).href);
  await page.selectOption('#mode', 'tap');
  await page.selectOption('#pattern', 'basic');
  await page.selectOption('#loops', '1');
  await page.getByRole('button', { name: 'See and hear D major' }).click();
  assert.equal(await page.textContent('#now'), 'D');
  const seek = await startRun(page);
  const offset = () => page.locator('#rail').evaluate(el => el.style.transform);
  for (let i = 0; i < 12; i++) {
    await seek(i);
    assert.equal(await page.locator('.slot.due small').textContent(), String(i % 4 + 1));
    const before = await offset();
    await page.keyboard.press('d');
    await seek(i + .6);
    assert.equal(await offset(), before);
  }
  // Move past the finish. Subtracting a fractional start time from a
  // frozen clock can otherwise leave us just shy of the final beat.
  await seek(12.01);
  await page.waitForSelector('#report[open]');
  assert.match(await page.textContent('#summary'), /12 of 12 on time/);
  await page.click('#nextDrill');
  assert.equal(await page.inputValue('#pattern'), 'lift');
  assert.equal(await page.textContent('#record'), '');
  await page.selectOption('#pattern', 'basic');
  assert.equal(await page.textContent('#record'), 'Best 1200');
  assert.deepEqual(errors, []);
});

test('correct a recent hit, reuse the label in a mic run and forget it without clearing calibration', async t => {
  const { page, context, errors } = await app.open('phone');
  t.after(() => context.close());
  await page.evaluate(() => localStorage.setItem('strum-run:calibration:v1', JSON.stringify({
    down: { gap: 16, brightness: -.25 }, up: { gap: 19, brightness: .4 },
  })));
  const mic = await selectMic(page);
  await page.tap('#freeLink');
  await page.tap('#freeMic');
  await page.waitForSelector('#freeMic:text("Stop listening")');
  await mic.evaluate((m, notes) => m.play(notes), chordNotes('G'));
  await mic.evaluate((m, notes) => m.play(notes), chordNotes('Em'));
  await page.locator('#freeHistory button').last().tap();
  await page.tap('#correctStrum');
  assert.equal(await mic.evaluate(m => m.ended()), true, 'editing stops the mic and pins the example');
  assert.equal(await page.isDisabled('#saveCorrection'), true);
  await page.selectOption('#actualChord', 'C');
  await page.selectOption('#actualStroke', 'up');
  await page.tap('#saveCorrection');
  assert.equal(await page.textContent('#freeChord'), 'C');
  assert.equal(await page.textContent('#freeStroke'), 'Up');
  assert.equal(await page.textContent('#freePersonal'), 'Down');
  assert.equal(await page.textContent('#freeStandard'), 'Down');
  assert.match(await page.locator('#freeHistory button').first().textContent(), /Em/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize(SIZES.smallLandscape);
  await page.tap('#correctStrum');
  assert.equal(await page.inputValue('#actualChord'), 'C');
  assert.equal(await page.inputValue('#actualStroke'), 'up');
  await page.tap('#removeCorrection');
  assert.equal(await page.textContent('#freeChord'), 'G');
  assert.equal(await page.textContent('#freeStroke'), 'Down');
  assert.equal(await page.isVisible('#resetFeedback'), false);
  await page.tap('#correctStrum');
  await page.selectOption('#actualChord', 'C');
  await page.selectOption('#actualStroke', 'up');
  await page.tap('#saveCorrection');
  await page.tap('#freeClear');
  assert.equal(await page.isVisible('#resetFeedback'), true);
  await page.reload();
  await page.tap('#runLink');
  const nextMic = await page.evaluateHandle(() => /** @type {any} */ (window).testMic);
  const seek = await startRun(page);
  await seek(.28);
  await nextMic.evaluate((m, notes) => m.play(notes), chordNotes('G'));
  assert.match(await page.textContent('#liveHint'), /C · ↑ Up/);
  assert.equal(Number(await page.textContent('#score')), 0, 'the correction applies even against the expected answer');
  await page.tap('#stop');
  await page.tap('#freeLink');
  await page.tap('#resetFeedback');
  await page.tap('#forgetCorrections');
  assert.equal(await page.evaluate(() => localStorage.getItem('strum-run:corrections:v1')), null);
  assert.match(await page.textContent('#calibrationStatus'), /Calibrated/);
  assert.deepEqual(errors, []);
});

test('adaptive mic practice rewards three clean G and C switches, replays an error and remembers the new speed', async t => {
  const { page, context, errors } = await app.open();
  t.after(() => context.close());
  await selectMic(page);
  await page.goto(new URL('?focus=G-C', page.url()).href);
  await page.waitForSelector('#mission');
  assert.equal(await page.inputValue('#progression'), 'G-C');
  assert.equal(await page.inputValue('#mode'), 'mic');
  assert.ok(await page.isDisabled('#mode'));
  assert.ok(await page.isDisabled('#tempo'));
  const mic = await page.evaluateHandle(() => /** @type {any} */ (window).testMic);
  const seek = await startRun(page, 40);

  // At 40 BPM each four-beat bar lasts six seconds. Reverse just beat
  // two of bar one so the replay has a mistake away from the switches.
  for (const [seconds, chord] of [[0, 'G'], [1.5, 'G'], [6, 'C'], [12, 'G'], [18, 'C']]) {
    await seek(Number(seconds) + .28);
    const notes = chordNotes(chord);
    if (seconds === 1.5) notes.reverse();
    await mic.evaluate((m, pitches) => m.play(pitches), notes);
  }
  await seek(24.5);
  await page.waitForSelector('#report[open]');
  assert.equal(await mic.evaluate(m => m.ended()), true);
  assert.match(await page.textContent('#breakdown'), /3\/3Switches/);
  assert.match(await page.textContent('#reward'), /3 of 3 clean changes.*Speed unlocked/);
  assert.match(await page.textContent('#continue'), /45 BPM/);
  await page.click('#review');
  assert.equal(await page.textContent('#replayTitle'), 'Bar 1 · Beat 2');
  assert.equal(await page.textContent('#expected'), 'G ↓ Down');
  assert.equal(await page.textContent('#observed'), 'G ↑ Up');
  assert.match(await page.textContent('#judgment'), /Wrong direction/);
  await page.fill('#scrub', '4');
  assert.equal(await page.textContent('#replayTitle'), 'Bar 2 · Beat 1');
  assert.equal(await page.textContent('#observed'), 'C ↓ Down');
  assert.match(await page.textContent('#judgment'), /Clean hit/);
  await page.keyboard.press('Escape');
  await page.click('#continue');
  await page.waitForSelector('#mission');
  assert.equal(await page.inputValue('#tempo'), '45');
  await page.reload();
  await page.waitForSelector('#mission');
  assert.equal(await page.inputValue('#tempo'), '45');
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).testMic.requests()), 0);
  assert.deepEqual(errors, []);
});

test('career awards best stars, unlocks the next challenge and keeps tap scores separate', async t => {
  const { page, context, errors } = await app.open('phone');
  t.after(() => context.close());
  page.setDefaultTimeout(8000);
  await page.goto(new URL('/guitar/coach/#career', page.url()).href);
  assert.equal(await page.locator('.row.locked').count(), 5);
  await page.click('#begin');
  await page.waitForSelector('#mission');
  await page.selectOption('#mode', 'tap');
  const seek = await startRun(page, 40);
  for (let i = 0; i < 12; i++) {
    await seek(i * 1.5);
    await page.keyboard.press('ArrowDown');
  }
  await seek(18.1);
  await page.waitForSelector('#report[open]');
  assert.match(await page.textContent('#reward'), /★★★.*Level 2/);
  await page.click('#review');
  assert.match(await page.textContent('#observed'), /Down/);
  await page.click('#nextBeat');
  assert.match(await page.textContent('#replayTitle'), /Beat 2/);
  await page.click('#animate');
  assert.equal(await page.textContent('#animate'), 'Pause');
  await page.keyboard.press('Escape');
  await page.click('#toHub');
  await page.waitForSelector('.row.done');
  assert.equal(await page.locator('.row.locked').count(), 4);
  assert.match(await page.textContent('#headline'), /Catch the offbeat/);
  await page.click('a[href="#progress"]');
  await page.waitForSelector('.metrics');
  assert.match(await page.textContent('.list'), /Keys or taps · 100%/);
  assert.equal(await page.locator('.metrics b').first().textContent(), '—');
  assert.equal(await page.locator('.accuracy').count(), 0);
  assert.equal(await page.textContent('#streak'), '1-day streak');
  assert.deepEqual(errors, []);
});

test('a daily workout resumes at the next two-minute block, counts repeats once and skips stopped runs', async t => {
  const { page, context, errors } = await app.open('smallLandscape');
  t.after(() => context.close());
  page.setDefaultTimeout(8000);
  await page.goto(new URL('/guitar/coach/', page.url()).href);
  await page.click('#begin');
  await page.waitForSelector('#mission');
  await page.selectOption('#mode', 'follow');
  await page.click('#play');
  await page.click('#stop');
  await page.click('.tools a');
  await page.waitForSelector('.row');
  assert.equal(await page.locator('.row.done').count(), 0);
  await page.click('#begin');
  await page.waitForSelector('#mission');
  await page.selectOption('#mode', 'follow');
  for (const block of [1, 1, 2, 3, 4, 5]) {
    await page.waitForSelector('#mission');
    assert.match(await page.textContent('#missionTitle'), new RegExp('Daily ' + block + '/5'));
    assert.equal(await page.inputValue('#mode'), 'follow');
    const seek = await startRun(page, 40);
    await seek(119);
    assert.equal(await page.isVisible('#report'), false);
    await seek(120.1);
    await page.waitForSelector('#report[open]');
    assert.match(await page.textContent('#reward'), new RegExp((block * 2) + (block < 5 ? ' of 10 minutes' : ' minutes today')));
    if (block === 1 && !page.url().includes('mode=follow')) {
      await page.goto(new URL('?daily=1&mode=follow', page.url()).href);
    } else await page.click('#continue');
  }
  await page.waitForSelector('.week');
  await page.click('a[href="#today"]');
  await page.waitForSelector('.row.done');
  assert.equal(await page.locator('.row.done').count(), 5);
  assert.equal(await page.textContent('#headline'), 'Workout complete');
  assert.deepEqual(errors, []);
});
