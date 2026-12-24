import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, outputMeter, SIZES } from './open.mjs';
import { sharedApp } from './shared-app.mjs';
import { fifthsLessonCount } from '../../app/js/fifths-progress.js';

/** @type {Awaited<ReturnType<typeof launch>>} */
let app;
before(async () => { app = await launch(); });
after(() => app?.close());

async function open(t, size) {
  const { page, context, errors } = await app.open(size);
  t.after(() => context.close());
  page.setDefaultTimeout(6500);
  const playing = await outputMeter(page);
  async function study() {
    await page.click('#learn');
    await page.click('#openFifths');
    await page.waitForSelector('#fifthsDialog[open]');
  }
  await study();
  return { page, errors, study, playing };
}

test('the fifths wheel connects score signatures with relative keys, piano shapes and isolated chord sound', async t => {
  const { page, errors, playing } = await open(t, 'desktop');
  const original = await page.textContent('#fifthsKey');
  assert.equal(await page.locator('#fifthsWheel g').count(), 24);
  await page.click('#fifthsWheel [aria-label^="C major"]');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.textContent('#fifthsKey'), 'G major');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.textContent('#fifthsKey'), 'E minor');
  await page.click('#fifthsRelative');
  assert.equal(await page.textContent('#fifthsKey'), 'G major');
  await page.click('#fifthsDegree4');
  assert.equal(await page.textContent('.fifthsTones span'), 'D · F♯ · A');
  await page.click('#fifthsInvert');
  assert.equal(await page.textContent('.fifthsTones span'), 'F♯ · A · D');
  await page.click('#fifthsHear');
  await page.waitForFunction(playing => playing(), playing);
  await page.click('#fifthsWheel [aria-label^="F♯ major"]');
  await page.click('#fifthsScale');
  assert.match(await page.getAttribute('.fifthsKeys', 'aria-label'), /F♯, G♯, A♯, B, C♯, D♯, E♯, F♯/);
  await page.click('#fifthsRespelled');
  assert.match(await page.getAttribute('.fifthsKeys', 'aria-label'), /G♭, A♭, B♭, C♭, D♭, E♭, F, G♭/);
  await page.click('#fifthsSource');
  assert.equal(await page.textContent('#fifthsKey'), original);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#fifthsDialog', { state: 'hidden' });
  assert.equal(await page.isVisible('#learnDialog'), true);
  assert.deepEqual(errors, []);
});

test('fifths lessons keep completed checks and the ear quiz waits for a deliberate listen', async t => {
  const { page, errors, study } = await open(t, 'phone');
  const tab = name => page.locator('.fifthsTabs button', { hasText: name }).tap();
  await tab('Lessons');
  assert.equal(await page.locator('#fifthsJump option').count(), fifthsLessonCount);
  await page.locator('.fifthsReplies button', { hasText: 'G major and D minor' }).tap();
  assert.equal(await page.isVisible('#fifthsNext'), false);
  await page.locator('.fifthsReplies button', { hasText: 'C major and A minor' }).tap();
  await page.tap('#fifthsNext');
  assert.equal(await page.textContent('#fifthsChapter'), 'Hear a perfect fifth');
  await page.reload();
  await page.waitForSelector('.bar');
  await study();
  await tab('Lessons');
  assert.match(await page.textContent('.fifthsCount'), /^1 of 13/);
  await page.selectOption('#fifthsJump', '7');
  await page.tap('.fifthsTry button');
  assert.equal(await page.textContent('#fifthsKey'), 'F♯ major');
  await page.setViewportSize(SIZES.smallLandscape);
  await tab('Quiz');
  await page.locator('.fifthsTopics button', { hasText: 'By ear' }).tap();
  for (let i = 0; i < 5; i++) {
    const answers = page.locator('.fifthsReplies button');
    assert.equal(await answers.first().isEnabled(), false);
    await page.tap('#fifthsHearQuiz');
    await answers.first().tap();
    assert.equal(await page.locator('[data-answer=correct]').count(), 1);
    assert.equal(await answers.last().isEnabled(), false);
    await page.tap('#fifthsNext');
  }
  assert.match(await page.textContent('.fifthsTask h3'), /of 5 correct/);
  assert.equal(await page.locator('#fifthsDialog').evaluate(d => d.scrollWidth <= d.clientWidth), true);
  assert.deepEqual(errors, []);
});

test('circle progress survives delayed reads, migrates browser marks and retries a missed save on reopening', async t => {
  const server = await sharedApp(t);
  const { page: first, errors } = await server.open('desktop');
  const { page: second, errors: other } = await server.open('phone');
  for (const page of [first, second]) {
    page.setDefaultTimeout(7000);
    await page.click('#learn');
  }
  const endpoint = '**/api/library/fifths';
  const tab = (page, name) => page.locator('.fifthsTabs button', { hasText: name }).click();
  const shared = page => page.locator('#fifthsStorage', { hasText: 'Shared on this computer' }).waitFor();
  const reopen = async page => {
    await page.keyboard.press('Escape');
    await page.click('#openFifths');
    await tab(page, 'Lessons');
    await shared(page);
  };

  // Release an old response after the learner has answered. The new mark
  // must survive and feedback must stay on the same chapter.
  let release;
  const pending = new Promise(resolve => { release = () => resolve(true); });
  await first.route(endpoint, async route => {
    const response = await route.fetch();
    await pending;
    await route.fulfill({ response });
  }, { times: 1 });
  const delayed = first.waitForResponse(response => response.url().endsWith('/fifths') && response.request().method() === 'GET');
  try {
    await first.click('#openFifths');
    await tab(first, 'Lessons');
    await first.locator('.fifthsReplies button', { hasText: 'C major and A minor' }).click();
    await shared(first);
  } finally { release(); }
  await delayed;
  assert.match(await first.textContent('.fifthsCount'), /^1 of 13/);
  assert.match(await first.textContent('.fifthsFeedback'), /^Correct/);
  await tab(first, 'Quiz');
  for (let i = 0; i < 5; i++) {
    await first.locator('.fifthsReplies button').first().click();
    await first.click('#fifthsNext');
  }
  await shared(first);
  const high = parseInt(await first.textContent('.fifthsTask h3'));

  // This independent profile already earned a lesson and a different quiz.
  await second.evaluate(() => localStorage.setItem('piano.fifths.v1', JSON.stringify({ completed: [2], best: [null, 4] })));
  await second.click('#openFifths');
  await tab(second, 'Quiz');
  await shared(second);
  assert.equal(await second.textContent('.fifthsBest h4'), 'Best · ' + high + '/5');
  await tab(second, 'Lessons');
  assert.match(await second.textContent('.fifthsCount'), /^2 of 13/);
  assert.equal(await second.textContent('#fifthsChapter'), 'Hear a perfect fifth');
  await second.route(endpoint, route => route.fulfill({ json: {} }), { times: 1 });
  await second.locator('.fifthsReplies button', { hasText: /^B$/ }).click();
  await second.locator('#fifthsStorage', { hasText: 'Saved in this browser' }).waitFor();
  assert.match(await second.textContent('.fifthsCount'), /^3 of 13/);
  await reopen(second);
  await reopen(first);
  assert.match(await first.textContent('.fifthsCount'), /^3 of 13/);
  await tab(first, 'Quiz');
  await first.locator('.fifthsTopics button', { hasText: 'Neighbors' }).click();
  assert.equal(await first.textContent('.fifthsBest h4'), 'Best · 4/5');
  assert.deepEqual([...errors, ...other], []);
});
