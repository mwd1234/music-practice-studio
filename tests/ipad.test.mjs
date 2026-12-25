import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../scripts/serve.mjs';
import { dashboard, isStudio, pairingImage, setupHelp, studioCheck } from '../scripts/ipad.mjs';
import { createGateway, createPairing } from '../scripts/pairing.mjs';

const host = 'studio.example', origin = 'https://' + host;
const library = '/api/library', folders = library + '/folders';
const minute = 60_000;

test('iPad setup explains how to connect ngrok without echoing account details', () => {
  assert.match(setupHelp('ENOENT', 'darwin'), /macOS.*ngrok\.com\/download[\s\S]*Terminal/);
  assert.match(setupHelp('ENOENT', 'win32'), /Windows.*ngrok\.com\/download[\s\S]*PowerShell/);
  assert.match(setupHelp('ERR_NGROK_4018'), /dashboard\.ngrok\.com\/get-started/);
  assert.match(setupHelp('ERR_NGROK_105'), /Keep your token private/);
  for (const code of ['ERR_NGROK_334', 'ERR_NGROK_108']) assert.match(setupHelp(code), /Stop sharing/);
  assert.doesNotMatch(setupHelp('ERR_NGROK_105 account details'), /account details/);
});

test('a wake-up rechecks Studio before serving, shares a retry, and refuses a different server', async () => {
  let now = 0;
  let calls = 0;
  const check = studioCheck(async () => {
    calls++;
    if (calls === 2) throw new Error('Temporary timeout');
    return calls !== 4;
  }, () => now);
  assert.ok(await check());
  now = 14999;
  assert.ok(await check());
  assert.equal(calls, 1);
  now = 30 * minute;
  assert.deepEqual(await Promise.all([check(), check()]), [true, true]);
  assert.equal(calls, 3);
  now += 15000;
  assert.equal(await check(), false);
  assert.equal(calls, 4);
});

test('the Mac idle sleep hold starts only on successful pairing and follows the session lifetime', () => {
  const signals = [];
  const pairing = createPairing({ onPaired: signal => signals.push(signal) });
  assert.equal(pairing.pair(''), null);
  assert.equal(signals.length, 0);
  assert.ok(pairing.pair(pairing.status().code));
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false);
  pairing.reset();
  assert.equal(signals[0].aborted, true);
  assert.ok(pairing.pair(pairing.status().code));
  assert.equal(signals[1].aborted, false);
  pairing.reset();
  assert.equal(signals[1].aborted, true);
});

// The two endpoints listen on temporary loopback ports. Only the HTTP headers
// represent a remote device. No tunnel, actual library or system clock changes.
async function fixture(t) {
  let root, owner, now = Date.now();
  const servers = [];
  t.after(async () => {
    for (const server of servers.reverse()) {
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
    if (!owner) return;
    const current = await lstat(root);
    assert.ok(current.isDirectory() && current.dev === owner.dev && current.ino === owner.ino);
    assert.equal(await realpath(root), root);
    await rm(root, { recursive: true, maxRetries: 3 });
  });
  root = await mkdtemp(join(await realpath(tmpdir()), 'studio-ipad-'));
  t.diagnostic('Temporary library: ' + root);
  owner = await lstat(root);
  async function listen(server) {
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return server.address().port;
  }
  const port = await listen(createApp({ libraryDir: join(root, 'Library') }));
  const pairing = createPairing({ now: () => now });
  const gateway = await listen(createGateway({ pairing, origin, port }));

  /** @returns {Promise<{status:number, headers:import('node:http').IncomingHttpHeaders, body:string}>} */
  function call(path, cookie = '', method = 'GET', body = '', extra = {}) {
    const headers = {
      host, 'x-forwarded-proto': 'https', ...(cookie && { cookie }),
      ...(path.startsWith(library) && { 'x-piano-library': '1' }),
      ...(method !== 'GET' && { origin, 'content-length': Buffer.byteLength(body),
        'content-type': path === '/pair' ? 'application/x-www-form-urlencoded' : 'application/json' }),
      ...extra,
    };
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: gateway, path, headers, method, agent: false }, res => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.setTimeout(10000, () => req.destroy(new Error('Gateway did not respond to ' + path)));
      req.end(body);
    });
  }
  const pair = (code, extra = {}) => call('/pair', '', 'POST', new URLSearchParams({ code }).toString(), extra);
  async function connect() {
    const { code } = pairing.status();
    assert.match(code, /^\d{8}$/);
    const response = await pair(code.slice(0, 4) + ' ' + code.slice(4));
    assert.equal(response.status, 303);
    assert.equal(response.headers.location, '/studio/');
    const [cookie] = response.headers['set-cookie'];
    for (const attribute of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) {
      assert.ok(cookie.split(/;\s*/).includes(attribute), 'Missing cookie attribute ' + attribute);
    }
    assert.equal(pairing.status().paired, true);
    assert.equal(pairing.status().code, '');
    return cookie.split(';')[0];
  }
  return { call, pair, connect, pairing, port, advance(ms) { now += ms; } };
}

test('iPad opens the pairing screen before it can read any music', async t => {
  const { call, pair, connect, pairing, port } = await fixture(t);
  assert.ok(await isStudio(port));
  const { code } = pairing.status();
  const page = await call('/pair');
  assert.equal(page.status, 200);
  assert.match(page.body, /name="code"/);
  assert.match(page.body, /role="alert"><\/p>/);
  assert.match(page.headers['cache-control'], /no-store/);
  assert.ok(!page.body.includes(code));
  assert.equal((await call('/studio/pair.css')).status, 200);
  assert.equal((await call(library)).status, 401);
  assert.equal((await call('/songs/index.json')).status, 401);
  const cookie = await connect();
  for (const path of ['/status', '/qr.svg', '/screen.js']) assert.equal((await call(path, cookie)).status, 404);
  for (const path of ['/studio/', '/index.html', '/guitar/']) {
    const response = await call(path, cookie);
    assert.equal(response.status, 200);
    assert.match(response.body, /name="piano-library" content="paired"/);
    assert.doesNotMatch(response.body, /name="piano-library" content="local"/);
  }
  const reused = await pair(code);
  assert.equal(reused.status, 401);
  assert.equal(reused.headers['set-cookie'], undefined);
  assert.equal((await call(library, cookie)).status, 200);
  const disconnect = await call('/disconnect', cookie, 'POST');
  assert.equal(disconnect.status, 303);
  assert.equal(disconnect.headers.location, '/pair');
  assert.match(disconnect.headers['set-cookie'][0], /Max-Age=0/);
  assert.equal(pairing.status().paired, false);
  assert.equal((await call(library, cookie)).status, 401);
});

test('iPad shares folder changes but cannot download or replace the laptop backup', async t => {
  const { call, connect } = await fixture(t);
  const cookie = await connect();
  const change = JSON.stringify({ type: 'create', folder: 'new-folder', name: 'Practice' });
  assert.equal((await call(folders, cookie, 'POST', change)).status, 200);
  const read = await call(folders, cookie);
  assert.equal(read.status, 200);
  assert.deepEqual(JSON.parse(read.body).folders.at(-1), { id: 'new-folder', name: 'Practice', pieces: [] });
  const backup = library + '/backup';
  assert.equal((await call(backup, cookie)).status, 403);
  assert.equal((await call(backup, cookie, 'POST', '', { 'content-type': 'application/octet-stream' })).status, 403);
});

test('only the configured HTTPS host and matching write origin are accepted', async t => {
  const { call, pair, pairing, connect } = await fixture(t);
  const { code } = pairing.status();
  const mismatches = [{ host: 'other.example' }, { 'x-forwarded-proto': 'http' }, { origin: 'https://other.example' }];
  for (const extra of mismatches) assert.equal((await pair(code, extra)).status, 403);
  assert.equal(pairing.status().paired, false);
  const cookie = await connect();
  for (const extra of mismatches) {
    assert.equal((await call('/disconnect', cookie, 'POST', '', extra)).status, 403);
  }
  assert.equal((await call(library, cookie)).status, 200);
});

test('five incorrect entries or ten minutes lock a code until the laptop resets it', async t => {
  const { pairing, connect, pair, advance } = await fixture(t);
  const { code } = pairing.status();
  const wrong = code === '00000000' ? '11111111' : '00000000';
  for (let i = 1; i <= 5; i++) {
    const response = await pair(wrong);
    assert.equal(response.status, 401);
    assert.match(response.body, /role="alert">[^<]+<\/p>/);
    assert.equal(pairing.status().locked, i === 5);
  }
  assert.equal(pairing.status().code, '');
  assert.equal((await pair(code)).status, 401);
  pairing.reset();
  const next = pairing.status().code;
  assert.match(next, /^\d{8}$/);
  assert.notEqual(next, code);
  advance(10 * minute - 1);
  assert.equal(pairing.status().code, next);
  advance(1);
  assert.equal(pairing.status().code, '');
  assert.equal((await pair(next)).status, 401);
  pairing.reset();
  await connect();
});

test('reset revokes access immediately and paired sessions expire after four hours', async t => {
  const { pairing, call, connect, advance } = await fixture(t);
  const first = await connect();
  pairing.reset();
  assert.equal((await call(library, first)).status, 401);
  const second = await connect();
  advance(4 * 60 * minute - 1);
  assert.equal((await call(library, second)).status, 200);
  advance(1);
  assert.equal((await call(library, second)).status, 401);
  assert.equal(pairing.status().paired, false);
});

test('laptop dashboard keeps the code separate from the link and manages pairing locally', async t => {
  const pairing = createPairing();
  let stopped = false;
  const panel = dashboard(pairing, origin, pairingImage(origin), () => { stopped = true; });
  t.after(() => new Promise(resolve => panel.close(resolve)));
  panel.listen(0, '127.0.0.1');
  await once(panel, 'listening');
  const address = panel.address();
  assert.ok(address && typeof address === 'object');
  const local = 'http://127.0.0.1:' + address.port;
  const info = async () => (await fetch(local + '/status')).json();
  const post = (path, from) => fetch(local + path, { method: 'POST', redirect: 'manual', headers: { origin: from } });
  const before = await info();
  assert.equal(before.url, origin + '/pair');
  assert.equal(before.code, pairing.status().code);
  assert.equal(before.qr, true);
  const qr = await fetch(local + '/qr.svg');
  assert.equal(qr.headers.get('content-type'), 'image/svg+xml');
  assert.match(qr.headers.get('cache-control'), /no-store/);
  const svg = await qr.text();
  assert.equal(svg, pairingImage(origin));
  assert.match(svg, /viewBox="0 0 37 37"/);
  assert.ok(!svg.includes(before.code));
  assert.throws(() => pairingImage(origin + '/pair?code=' + before.code));
  assert.throws(() => pairingImage('http://' + host));
  assert.equal((await fetch(local + '/status', { headers: { origin } })).status, 403);
  assert.equal((await post('/stop', origin)).status, 403);
  assert.equal(stopped, false);
  assert.ok(pairing.pair(before.code));
  assert.equal((await info()).code, '');
  assert.equal((await post('/reset', local)).status, 303);
  assert.equal(pairing.status().paired, false);
  assert.notEqual((await info()).code, before.code);
  assert.equal(await (await fetch(local + '/qr.svg')).text(), svg);
  assert.equal((await post('/stop', local)).status, 200);
  assert.equal(stopped, true);
});
