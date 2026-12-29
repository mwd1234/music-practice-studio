// What a signed-in player sees when the account service stalls or cannot be
// reached. The real SDK runs in the page. Its requests are answered here, so
// no account service, network or Docker stack is needed. The page clock is
// moved by hand so the real time limits are exercised without waiting.
import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { buildWeb } from '../../scripts/build-web.mjs';
import { previewWeb } from '../../scripts/preview-web.mjs';

const project = 'http://127.0.0.1:58321';
const owner = '2b0d7b3d-45d2-4f4a-9a9e-6a5f0c1d2e3f';
const email = 'player@example.com';
const piece = { id: 'local:1-2-3-4', title: 'Account duet', filename: 'duet.pdf', sheet: 'pdf', playable: false };
const tune = { id: 'local:5-6-7-8', title: 'Account tune', filename: 'tune.musicxml' };
const rows = [piece, tune].map((entry, i) => ({ record_id: entry.id, revision: 1,
  data: { entry, path: owner + '/00000000-0000-4000-8000-00000000000' + i } }));
// A saved file as the app stores it: a length, a small header, then the original.
const header = Buffer.from(JSON.stringify({ type: 'application/xml', lastModified: 1 }));
const length = Buffer.alloc(4);
length.writeUInt32BE(header.length);
const xml = `<score-partwise><work><work-title>Account tune</work-title></work>
  <part-list/><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats>
  <beat-type>4</beat-type></time></attributes><note><pitch><step>C</step><octave>4</octave></pitch>
  <duration>4</duration><type>whole</type></note></measure></part></score-partwise>`;
const saved = Buffer.concat([length, header, Buffer.from(xml)]);
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*',
  'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };

function issue() {
  const part = data => Buffer.from(JSON.stringify(data)).toString('base64url');
  const expires = Math.floor(Date.now() / 1000) + 3600;
  return {
    access_token: [part({ alg: 'HS256', typ: 'JWT' }), part({ sub: owner, email, role: 'authenticated', exp: expires }), 'unsigned'].join('.'),
    token_type: 'bearer', expires_in: 3600, expires_at: expires, refresh_token: crypto.randomUUID(),
    user: { id: owner, aud: 'authenticated', role: 'authenticated', email, app_metadata: {}, user_metadata: {},
      created_at: new Date().toISOString() },
  };
}

let site, siteStat, server, browser, base, home;
test.before(async t => {
  site = await mkdtemp(join(await realpath(tmpdir()), 'studio-connection-'));
  siteStat = await lstat(site);
  t.diagnostic('Temporary build: ' + site);
  await buildWeb(site, { url: project, key: 'sb_publishable_browser_connection_test' });
  server = await previewWeb(site);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (server.address()).port + '/play/';
  home = base + 'studio/';
  browser = await chromium.launch({ channel: 'chrome' });
});
test.after(async () => {
  await browser?.close();
  if (server?.listening) {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
  if (siteStat) {
    const current = await lstat(site);
    assert.ok(current.isDirectory() && current.ino === siteStat.ino && current.dev === siteStat.dev);
    assert.equal(await realpath(site), site);
    await rm(site, { recursive: true });
  }
});

/** One signed-in browser profile and the account service it talks to. */
async function studio(t) {
  const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1280, height: 860 } });
  t.after(() => context.close());
  await context.clock.install();
  const service = { state: 'up', /** @type {string[]} */ requests: [] };
  const delays = new Map();
  function hold(path) {
    let release;
    delays.set(path, new Promise(resolve => { release = () => resolve(undefined); }));
    return { sent: page.waitForRequest(req => req.url().startsWith(project + path)), release };
  }
  await context.route(project + '/**', async route => {
    const request = route.request(), address = new URL(request.url());
    service.requests.push(request.method() + ' ' + address.pathname);
    if (service.state === 'down') return route.abort('connectionrefused');
    if (service.state === 'stalled') return undefined; // Never answered.
    const delay = delays.get(address.pathname);
    if (delay) {
      delays.delete(address.pathname);
      await delay;
    }
    const json = (body, status = 200) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    if (request.method() === 'OPTIONS' || address.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers: cors });
    if (address.pathname === '/auth/v1/token') return json(issue());
    if (address.pathname === '/storage/v1/object/studio-scores/' + rows[1].data.path) {
      return route.fulfill({ status: 200, headers: cors, contentType: 'application/octet-stream', body: saved });
    }
    if (address.pathname !== '/rest/v1/studio_records') return json({ message: 'Not found' }, 404);
    if (request.method() !== 'GET') return json([{ revision: 1 }], 201);
    if (address.searchParams.get('kind') !== 'eq.piece') return json([]);
    const id = address.searchParams.get('record_id');
    return json(rows.filter(row => !id || id === 'eq.' + row.record_id));
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10000);

  // Move the page clock until the page shows `selector`, to a limit.
  async function advance(selector, seconds) {
    for (let i = 0; i < seconds * 2 && !await page.locator(selector).count(); i++) await page.clock.runFor(500);
    await page.waitForSelector(selector);
  }
  async function signIn(tab = page) {
    service.state = 'up';
    await tab.goto(home);
    await tab.click('#account');
    await tab.fill('#accountEmail', email);
    await tab.fill('#accountPassword', crypto.randomUUID());
    await tab.click('#accountSubmit');
    await tab.waitForSelector('#accountAddress:visible');
    assert.equal(await tab.textContent('#accountAddress'), email);
  }
  const sessions = () => page.evaluate(() => Object.keys(localStorage).filter(name => name.startsWith('studio.session.')).length);
  // The access token has run out, so only the service can renew this session.
  const expire = () => page.evaluate(() => {
    for (const name of Object.keys(localStorage)) {
      if (!name.startsWith('studio.session.')) continue;
      const data = JSON.parse(localStorage.getItem(name));
      if (!data?.expires_at) continue;
      localStorage.setItem(name, JSON.stringify({ ...data, expires_at: Math.floor(Date.now() / 1000) - 60, expires_in: 0 }));
    }
  });
  const synced = () => page.evaluate(async path => (await import(path)).synced, base + 'js/library.js');
  return { page, service, errors, advance, signIn, sessions, expire, synced, hold };
}

test('a stalled account connection shows progress, reports once and is never sent again', async t => {
  const { page, service, errors, advance, signIn } = await studio(t);
  await signIn();
  await page.goto(base);
  await page.waitForSelector('.bar');
  await page.click('#library');
  await page.waitForSelector('.savedSong');
  await page.click('#libraryDialog .close');

  service.state = 'stalled';
  service.requests.length = 0;
  await page.click('#library');
  await advance('#libraryStatus:not([hidden])', 2);
  assert.equal(await page.textContent('#libraryStatus'), 'Checking for changes…');
  assert.equal(await page.isHidden('#fileError'), true);
  await advance('#fileError:not([hidden])', 16);
  assert.match(await page.textContent('#fileError'), /Couldn’t sync your account/);
  assert.equal(await page.isHidden('#libraryStatus'), true);
  await page.clock.runFor(30000);
  assert.deepEqual(service.requests.filter(name => name.startsWith('GET')), ['GET /rest/v1/studio_records']);

  // Opening a saved piece says so, and stops other taps while it waits.
  service.requests.length = 0;
  await page.locator('.savedSong .song', { hasText: piece.title }).click();
  await advance('#songs[aria-busy]', 2);
  assert.equal(await page.textContent('#libraryStatus'), 'Opening “Account duet”…');
  await advance('#songs:not([aria-busy])', 16);
  assert.match(await page.textContent('#fileError'), /Couldn’t sync your account/);
  assert.equal(await page.isHidden('#libraryStatus'), true);
  await page.clock.runFor(30000);
  assert.deepEqual(service.requests.filter(name => name.startsWith('GET')), ['GET /rest/v1/studio_records']);
  assert.deepEqual(errors, []);
});

test('an expired session still opens practice when the account service is out of reach', async t => {
  const { page, service, errors, advance, signIn, expire, synced } = await studio(t);
  await signIn();
  await expire();

  service.state = 'down';
  await page.goto(base, { waitUntil: 'commit' });
  await advance('.bar', 3);
  assert.equal(new URL(page.url()).pathname, '/play/');
  assert.equal(await page.isEnabled('#learn'), true);
  // Still this account, so nothing played now can land in the guest library.
  assert.equal(await synced(), true);
  await page.click('#library');
  await advance('#fileError:not([hidden])', 10);
  assert.match(await page.textContent('#fileError'), /Couldn’t sync your account/);
  // The bundled lesson is listed and playable. Saved pieces wait for the service.
  assert.deepEqual(await page.locator('#songs .song strong').allTextContents(), ['First Steps']);

  service.state = 'stalled';
  await page.goto(base, { waitUntil: 'commit' });
  await advance('.bar', 6);
  assert.equal(new URL(page.url()).pathname, '/play/');
  assert.equal(await synced(), true);

  await page.goto(home, { waitUntil: 'commit' });
  await advance('#accountLabel:has-text("Account")', 6);
  assert.equal(await page.locator('#accountDialog[open]').count(), 0);
  await page.click('#account');
  assert.equal(await page.textContent('#accountAddress'), email);
  assert.equal(await page.textContent('#accountError'), '');

  // The same device picks the account up again once the service answers.
  service.state = 'up';
  await page.goto(base);
  await page.waitForSelector('.bar');
  await page.click('#library');
  await page.waitForSelector('.savedSong');
  assert.equal(await page.isHidden('#fileError'), true);
  assert.deepEqual(errors, []);
});

test('signing out forgets this device whether or not the account service answers', async t => {
  const { page, service, errors, advance, signIn, sessions, expire, synced } = await studio(t);
  await signIn();
  assert.equal(await sessions(), 1);
  service.state = 'down';
  await page.click('#signOut');
  await advance('#accountLabel:has-text("Sign in")', 6);
  assert.equal(await sessions(), 0);
  assert.equal(await page.textContent('#accountError'), '');
  assert.equal(await synced(), false);

  // Even while a renewal of an expired session is still waiting for an answer.
  await signIn();
  await expire();
  service.state = 'stalled';
  await page.goto(home, { waitUntil: 'commit' });
  await advance('#accountLabel:has-text("Account")', 6);
  await page.click('#account');
  await page.click('#signOut');
  await advance('#accountLabel:has-text("Sign in")', 6);
  assert.equal(await sessions(), 0);
  assert.equal(await page.textContent('#accountError'), '');
  await page.goto(base, { waitUntil: 'commit' });
  await advance('.bar', 3);
  assert.equal(await synced(), false);
  assert.deepEqual(errors, []);
});

test('a saved piece that can’t be fetched leaves practice open and is tried again next time', async t => {
  const { page, service, errors, advance, signIn } = await studio(t);
  await signIn();
  await page.goto(base);
  await page.waitForSelector('.bar');
  await page.click('#library');
  await page.locator('.savedSong .song', { hasText: tune.title }).click();
  await page.waitForSelector('#title:text("Account tune")');

  service.state = 'stalled';
  await page.goto(base, { waitUntil: 'commit' });
  await advance('#opening:not([hidden])', 3);
  assert.equal(await page.textContent('#opening'), 'Opening your saved piece…');
  await advance('#title:text("First Steps")', 20);
  assert.equal(await page.isHidden('#opening'), true);
  assert.match(await page.textContent('#warning'), /Could not reopen your saved piece\. Couldn’t sync your account/);
  assert.equal(await page.isEnabled('#learn'), true);

  service.state = 'up';
  await page.goto(base);
  await page.waitForSelector('#title:text("Account tune")');
  assert.equal(await page.isHidden('#warning'), true);
  assert.deepEqual(errors, []);
});

test('sign-out warns when browser storage cannot be read or cleared', async t => {
  const { page, signIn, sessions, errors } = await studio(t);
  await signIn();
  await page.evaluate(() => {
    // Storage access was revoked while this tab was open.
    const denied = () => { throw new DOMException('Storage unavailable', 'SecurityError'); };
    Storage.prototype.getItem = Storage.prototype.removeItem = denied;
  });
  await page.click('#signOut');
  await page.waitForSelector('#accountError:not(:empty)');
  assert.match(await page.textContent('#accountError'), /Couldn’t sign out/);
  assert.equal(await sessions(), 1);
  assert.equal(await page.isEnabled('#signOut'), true);
  assert.deepEqual(errors, []);
});

test('sign-out completes if the expired session renews during the action', async t => {
  const { page, signIn, sessions, expire, errors } = await studio(t);
  await signIn();
  await expire();
  await page.click('#signOut');
  await page.waitForSelector('#accountLabel:has-text("Sign in")');
  assert.equal(await sessions(), 0);
  assert.deepEqual(errors, []);
});

test('a delayed logout cannot erase another tab’s new sign-in, even for the same user', async t => {
  const { page, signIn, sessions, errors, hold } = await studio(t);
  await signIn();
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000));
  const logout = hold('/auth/v1/logout');
  const sibling = await page.context().newPage();
  const reloaded = page.waitForEvent('load');
  try {
    await page.click('#signOut');
    await logout.sent;
    assert.equal(await sessions(), 0);
    await signIn(sibling);
    assert.equal(await sessions(), 1);
  } finally { logout.release(); }
  await reloaded;
  await page.waitForSelector('#accountLabel:has-text("Account")');
  assert.equal(await sessions(), 1);
  assert.equal(await sibling.textContent('#accountLabel'), 'Account');
  assert.deepEqual(errors, []);
});

test('a failed download after a successful listing keeps the selected piece for the next visit', async t => {
  const { page, signIn, errors } = await studio(t);
  await signIn();
  await page.goto(base);
  await page.click('#library');
  await page.locator('.savedSong .song', { hasText: tune.title }).click();
  await page.waitForSelector('#title:text("Account tune")');
  await page.route(project + '/storage/**', route => route.abort('connectionrefused'), { times: 1 });
  await page.reload();
  await page.waitForSelector('#title:text("First Steps")');
  assert.match(await page.textContent('#warning'), /Could not reopen Account tune/);
  await page.reload();
  await page.waitForSelector('#title:text("Account tune")');
  assert.equal(await page.isHidden('#warning'), true);
  assert.deepEqual(errors, []);
});

test('guests can open a saved piece when the bundled score fails to load', async t => {
  const { page, errors } = await studio(t);
  await page.goto(base);
  await page.waitForSelector('.bar');
  await page.evaluate(async ({ path, tune, xml }) => {
    const library = await import(path);
    await library.add(tune, new File([xml], tune.filename, { type: 'application/xml' }));
  }, { path: base + 'js/library.js', tune, xml });
  await page.route('**/songs/first-steps.json', route => route.fulfill({ status: 503 }));
  await page.reload();
  await page.waitForSelector('#warning:not([hidden])');
  await page.click('#library');
  await page.locator('.savedSong .song', { hasText: tune.title }).click();
  await page.waitForSelector('#title:text("Account tune")');
  assert.equal(await page.isEnabled('#learn'), true);
  assert.deepEqual(errors, []);
});

test('a catalogue refresh cannot hide an unfinished score download in Pieces', async t => {
  const { page, signIn, advance, errors, hold } = await studio(t);
  await signIn();
  await page.goto(base);
  await page.click('#library');
  await page.waitForSelector('.savedSong');
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000));
  const download = hold('/storage/v1/object/studio-scores/' + rows[1].data.path);
  try {
    await page.locator('.savedSong .song', { hasText: tune.title }).click();
    await download.sent;
    await advance('#songs[aria-busy]', 2);
    await page.click('#libraryDialog .close');
    const refresh = hold('/rest/v1/studio_records');
    let row;
    try {
      await page.click('#library');
      await refresh.sent;
      row = await page.waitForSelector('#songs .savedSong');
      await page.clock.runFor(1000);
      assert.equal(await page.textContent('#libraryStatus'), 'Opening “Account tune”…');
    } finally { refresh.release(); }
    await row.waitForElementState('hidden'); // Refresh has replaced the rows.
    assert.equal(await page.getAttribute('#songs', 'aria-busy'), 'true');
    assert.equal(await page.isVisible('#libraryStatus'), true);
  } finally { download.release(); }
  await page.waitForSelector('#title:text("Account tune")');
  assert.equal(await page.getAttribute('#songs', 'aria-busy'), null);
  assert.equal(await page.isHidden('#libraryStatus'), true);
  assert.deepEqual(errors, []);
});

test('a 503 with a long Retry-After reports the sync error without resending the catalogue', async t => {
  const { page, signIn, advance, errors } = await studio(t);
  await signIn();
  await page.goto(base);
  await page.click('#library');
  await page.waitForSelector('.savedSong');
  await page.click('#libraryDialog .close');

  let reads = 0;
  await page.route(project + '/rest/v1/studio_records**', route => {
    const request = route.request();
    if (request.method() !== 'GET' || new URL(request.url()).searchParams.get('kind') !== 'eq.piece') return route.fallback();
    reads++;
    return route.fulfill({ status: 503, headers: { ...cors, 'retry-after': '120' }, json: { message: 'Unavailable' } });
  });
  await page.click('#library');
  await advance('#fileError:not([hidden])', 16);
  assert.match(await page.textContent('#fileError'), /Couldn’t sync your account/);
  assert.equal(await page.isHidden('#libraryStatus'), true);
  await page.clock.fastForward(121000);
  assert.equal(reads, 1);
  assert.deepEqual(errors, []);
});

test('a large practice history can take more than 15 seconds to upload as JSON', async t => {
  const { page, signIn, errors } = await studio(t);
  await signIn();
  const bars = Array.from({ length: 192 }, (_, measure) => ({ measure, total: 4, correct: 4, wrong: 0 }));
  const attempt = { id: 'local:1-2-3-0', at: Date.now(), from: 0, to: 191, hand: 'both', mode: 'learn',
    bpm: 96, hints: false, total: 768, correct: 768, hardest: null, seconds: 480, bars };
  const rounds = Array.from({ length: 10 }, (_, i) => ({
    ...attempt, id: 'local:1-2-3-' + (i + 1), at: attempt.at - (i + 1) * 86400000,
  }));
  let bytes = 0;
  await page.route(project + '/rest/v1/studio_records**', async route => {
    const request = route.request();
    if (new URL(request.url()).searchParams.get('kind') !== 'eq.history') return route.fallback();
    if (request.method() === 'GET') return route.fulfill({ headers: cors, json: [{ revision: 1, data: { rounds } }] });
    if (request.method() !== 'PATCH') return route.fallback();
    bytes = request.postDataBuffer().length;
    await page.clock.runFor(20000);
    await route.fulfill({ headers: cors, json: [{ revision: 2 }] });
  });
  const pending = await page.evaluate(async ({ path, attempt }) => {
    const library = await import(path);
    library.stageRound('long-study', attempt);
    await library.addAttempt('long-study', attempt);
    return library.pending('long-study').length;
  }, { path: base + 'js/library.js', attempt });
  assert.ok(bytes > 64 * 1024);
  assert.equal(pending, 0);
  assert.deepEqual(errors, []);
});
