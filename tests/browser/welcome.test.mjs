import assert from 'node:assert/strict';
import test from 'node:test';
import { sharedApp } from './shared-app.mjs';

test('portable Studio guides a first session, remembers the instrument and only checks for updates by choice', async t => {
  const app = await sharedApp(t);
  const { page, errors } = await app.open('phone');
  const home = new URL('/studio/', page.url()).href;
  const requests = [];
  await page.route('https://**/*', route => {
    requests.push(route.request().url());
    return route.fulfill({
      json: { tag_name: 'v99.0.0', draft: false, prerelease: false },
      headers: { 'access-control-allow-origin': '*' },
    });
  });
  await page.goto(home);
  await page.click('#updates');
  assert.deepEqual(requests, []);
  assert.equal(await page.isChecked('#autoCheck'), false);
  await page.click('#checkUpdates');
  await page.waitForSelector('#updateOffer');
  assert.equal(await page.getAttribute('#updateLink', 'href'), 'https://github.com/mwd1234/music-practice-studio/releases/tag/v99.0.0');
  await page.check('#autoCheck');
  await page.reload();
  await page.waitForSelector('#updates.available');
  assert.deepEqual(requests, ['https://api.github.com/repos/mwd1234/music-practice-studio/releases/latest']);
  await page.click('#ipadHelp');
  await page.waitForSelector('#ipadGuide[open]');
  await page.click('#ipadGuide button');
  await page.click('#help');
  await page.click('#startGuide');
  await page.waitForSelector('#startLesson');
  assert.equal(await page.getAttribute('#connectMic', 'aria-pressed'), 'false');

  await page.goto(home);
  await page.waitForSelector('#resume');
  assert.match(await page.textContent('#resume'), /Piano/);
  await page.click('#help');
  await page.click('#setupGuitar + span');
  await page.click('#setupMic + span');
  assert.match(await page.textContent('#lessonSteps'), /Tuner/);
  await page.click('#startGuide');
  await page.waitForSelector('#board .target');
  assert.equal(await page.textContent('#title'), 'Meet the strings');
  assert.equal(await page.getAttribute('#mic', 'aria-pressed'), 'false');
  await page.goto(home);
  await page.waitForSelector('#resume');
  assert.match(await page.textContent('#resume'), /Guitar/);
  assert.equal(requests.length, 1);
  assert.deepEqual(errors, []);
});
