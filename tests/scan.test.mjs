import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { Readable } from 'node:stream';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createScanner } from '../scripts/scan.mjs';

// Simulate the HTTP streams so npm test doesn't need a port, a JVM or Audiveris.
const host = 'localhost:8000', origin = 'http://' + host;
const headers = { host, origin, 'content-type': 'application/pdf' };
const pdf = Buffer.from('%PDF-1.7\nExample fixture\n%%EOF');
const music = '<score-partwise><part/></score-partwise>';
const command = process.execPath; // Existing executable, replaced by the fake runner below.

function call(scan, { method = 'POST', body = pdf, overrides = {}, complete = true } = {}) {
  const request = Object.assign(Readable.from([body]), {
    method, complete, headers: { ...headers, ...overrides }, socket: { localPort: 8000 },
  });
  const response = Object.assign(new EventEmitter(), {
    status: 0, body: null, destroyed: false,
    setHeader() {},
    writeHead(status) { response.status = status; return response; },
    end(bytes) { response.body = bytes; },
  });
  const done = scan(request, response);
  return { response, done };
}

async function request(scan, options = {}) {
  const { response, done } = call(scan, options);
  await done;
  return response;
}

test('the scanner only accepts same-origin local uploads and reports missing setup separately', async () => {
  const scan = createScanner({ command: join(command, 'missing') });
  assert.deepEqual(JSON.parse((await request(scan, { method: 'GET', overrides: { origin: undefined } })).body), { available: false });
  assert.equal((await request(scan)).status, 503);
  assert.equal((await request(scan, { method: 'PUT' })).status, 405);
  for (const overrides of [{ origin: undefined }, { origin: 'null' }, { origin: 'http://localhost:9000' },
    { host: 'example.com:8000', origin: 'http://example.com:8000' }]) {
    assert.equal((await request(scan, { overrides })).status, 403);
  }
});

test('reject malformed, oversized and incomplete scans before starting the reader', async () => {
  let started = false;
  const scan = createScanner({ command, run: async () => { started = true; } });
  assert.equal((await request(scan, { overrides: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await request(scan, { overrides: { 'content-length': '22000000' } })).status, 413);
  assert.equal((await request(scan, { body: Buffer.alloc(20 * 1024 * 1024 + 1) })).status, 413);
  assert.equal((await request(scan, { overrides: { 'content-length': '1024' } })).status, 400);
  assert.equal((await request(scan, { complete: false })).status, 400);
  assert.equal((await request(scan, { body: pdf.subarray(0, -3) })).status, 422);
  assert.equal((await request(scan, { overrides: { 'content-type': 'image/jpeg' } })).status, 422);
  const body = await readFile(new URL('fixtures/scan/duet.png', import.meta.url));
  const overrides = { 'content-type': 'image/png' };
  assert.equal((await request(scan, { body: body.subarray(0, -20), overrides })).status, 422);
  body.writeUInt32BE(1_000_000, 16);
  assert.equal((await request(scan, { body, overrides })).status, 413);
  assert.equal(started, false);
});

test('each scan uses a fresh fixed filename and removes all files before sending the score', async () => {
  const dirs = new Set();
  const scan = createScanner({ command, run: async (_, input, output, cwd) => {
    dirs.add(cwd);
    assert.equal(input, join(cwd, 'sheet.pdf'));
    assert.deepEqual(await readFile(input), pdf);
    await writeFile(join(output, 'sheet.xml'), music);
    await writeFile(join(output, 'sheet.omr'), 'working data');
  } });
  for (let attempt = 0; attempt < 2; attempt++) {
    const { status, body } = await request(scan, { overrides: { 'content-disposition': 'attachment; filename="../wrong.pdf"' } });
    assert.equal(status, 200);
    assert.equal(body.toString(), music);
  }
  assert.equal(dirs.size, 2);
  for (const dir of dirs) await assert.rejects(stat(dir), { code: 'ENOENT' });
});

test('remove temporary paths from MusicXML before the library gets a copy', async () => {
  const scan = createScanner({ command, run: async (_, input, output) => {
    const fields = `<source>${input}</source><miscellaneous-field name="source-file">${input}</miscellaneous-field>`;
    await writeFile(join(output, 'sheet.musicxml'), `<score-partwise>${fields}</score-partwise>`);
  } });
  const { status, body } = await request(scan);
  assert.equal(status, 200);
  assert.ok(!body.includes('piano-scan-'));
  assert.equal(body.toString().match(/Sheet music/g)?.length, 2);
});

test('errors, partial output and multiple movements never silently return an incomplete result', async () => {
  for (const outputs of [null, [], ['<score-partwise>'], [music, music]]) {
    let directory;
    const scan = createScanner({ command, run: async (_, input, output, cwd) => {
      directory = cwd;
      if (!outputs) throw new Error('private file path');
      for (const [index, score] of outputs.entries()) await writeFile(join(output, index + '.xml'), score);
    } });
    const { status, body } = await request(scan);
    assert.equal(status, outputs ? 422 : 500);
    assert.ok(JSON.parse(body).error && !body.includes('private file path'));
    await assert.rejects(stat(directory), { code: 'ENOENT' });
  }
});

test('cancellation and timeout release the single scanner slot after cleanup', async () => {
  for (const timeout of [false, true]) {
    const log = new EventEmitter();
    const scan = createScanner({ command, timeoutMs: timeout ? 150 : 4000, run: async (_, input, output, cwd, signal) => {
      // Disk setup can use up the deadline before the fake reader starts.
      // Mirror the real reader and never wait for an already delivered event.
      signal.throwIfAborted();
      const cancelled = once(signal, 'abort');
      log.emit('running', cwd);
      await cancelled;
    } });
    const started = once(log, 'running');
    const { response, done } = call(scan);
    const [dir] = await Promise.race([started, done.then(() => {
      throw new Error('Scanner finished before the fake reader started (status ' + response.status + ')');
    })]);
    assert.equal((await request(scan)).status, 409);
    if (!timeout) {
      response.destroyed = true;
      response.emit('close');
    }
    await done;
    assert.equal(response.status, timeout ? 504 : 0);
    await assert.rejects(stat(dir), { code: 'ENOENT' });
    assert.equal((await request(scan, { body: Buffer.alloc(0) })).status, 422);
  }
});
