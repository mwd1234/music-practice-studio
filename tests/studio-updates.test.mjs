import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseChecks } from '../app/js/studio-updates.js';

const stable = { tag_name: 'v1.10.0', draft: false, prerelease: false };

function fixture() {
  let current = Date.now(), response = stable;
  const saved = new Map();
  const requests = [];
  const options = {
    now: () => current,
    storage: () => ({ getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) }),
    request: async (url, config) => {
      requests.push({ url, config });
      if (!response) throw new Error('Offline');
      return Response.json(response);
    },
  };
  return {
    open: (installed = '1.2.0') => releaseChecks(installed, options),
    advance(ms) { current += ms; }, respond(data) { response = data; }, requests,
  };
}

test('a manual release check uses a fixed public endpoint, sends no user data and preserves opt-out', async () => {
  const app = fixture();
  const checks = app.open();
  assert.equal(checks.enabled, false);
  assert.equal(checks.due, false);
  assert.equal(app.requests.length, 0);
  assert.equal(await checks.check(), true);
  assert.equal(app.requests.length, 1);
  const { url, config } = app.requests[0];
  assert.equal(url, 'https://api.github.com/repos/mwd1234/music-practice-studio/releases/latest');
  assert.equal(config.credentials, 'omit');
  assert.equal(config.referrerPolicy, 'no-referrer');
  assert.equal(config.redirect, 'error');
  assert.equal(config.body, undefined);
  assert.equal(app.open().enabled, false);
  assert.deepEqual(app.open().offer, {
    version: '1.10.0', url: 'https://github.com/mwd1234/music-practice-studio/releases/tag/v1.10.0',
  });
  assert.equal(app.open('1.10.0').offer, null);
  assert.equal(app.open('2.0.0').offer, null);
});

test('automatic checks require opt-in and wait a day even after a failed request', async () => {
  const app = fixture();
  const day = 24 * 60 * 60 * 1000;
  assert.ok(app.open().enable(true));
  assert.ok(app.open().due);
  await app.open().check();
  app.advance(day - 1);
  assert.equal(app.open().due, false);
  app.advance(1);
  assert.ok(app.open().due);
  app.respond(null);
  assert.equal(await app.open().check(), false);
  assert.equal(app.open().due, false);
  assert.equal(app.open().offer.version, '1.10.0');
  const olderTab = app.open();
  assert.ok(app.open().enable(false));
  await olderTab.check();
  app.advance(day);
  assert.equal(app.open().due, false);
});

test('only stable numeric tags can produce links to the Studio release page', async () => {
  const app = fixture();
  for (const override of [
    { draft: true }, { prerelease: true }, { tag_name: 'v2.1.0-beta' }, { tag_name: 'v01.2.0' },
    { tag_name: 'v9.9.9/../../other' }, { tag_name: 12 }, { tag_name: 'v2.0' },
  ]) {
    app.respond({ ...stable, ...override });
    assert.equal(await app.open().check(), false);
    assert.equal(app.open().offer, null);
  }
  app.respond({ ...stable, html_url: 'https://example.org' });
  assert.ok(await app.open().check());
  assert.equal(app.open().offer.url, 'https://github.com/mwd1234/music-practice-studio/releases/tag/v1.10.0');
});

test('blocked browser storage still supports manual update checks', async () => {
  const checks = releaseChecks('1.2.0', {
    storage: () => { throw new Error('Blocked'); }, request: async () => Response.json(stable),
  });
  assert.equal(checks.enable(true), false);
  assert.equal(checks.due, false);
  assert.ok(await checks.check());
  assert.equal(checks.offer.version, '1.10.0');
});
