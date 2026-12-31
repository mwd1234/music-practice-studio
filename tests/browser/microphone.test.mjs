import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, realpath, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch } from './open.mjs';

// Chrome loops this mono PCM file through its own virtual capture device.
// One second of A4 followed by one second of silence.
function testTone() {
  const rate = 48000;
  const wav = Buffer.alloc(44 + 2 * rate * 2);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  for (let i = 0; i < rate; i++) {
    wav.writeInt16LE(Math.round(8192 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + 2 * i);
  }
  return wav;
}

test('Chrome microphone capture hears A4 and silence, stays private and releases the track', async t => {
  const wav = join(await realpath(tmpdir()), 'studio-mic-' + randomUUID() + '.wav');
  let app, owner;
  t.after(async () => {
    await app?.close();
    if (!owner) return;
    const current = await lstat(wav);
    assert.ok(current.isFile() && current.ino === owner.ino && current.dev === owner.dev);
    assert.equal(await realpath(wav), wav);
    await unlink(wav);
  });
  await writeFile(wav, testTone(), { flag: 'wx', mode: 0o600 });
  owner = await lstat(wav);
  t.diagnostic('Temporary microphone input: ' + wav);
  app = await launch(undefined, [
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--use-file-for-fake-audio-capture=' + wav,
  ]);
  const { page, errors } = await app.open();
  page.setDefaultTimeout(9000);
  // Observe connections without replacing getUserMedia, its source or the analyser.
  const capture = await page.evaluateHandle(() => {
    const connect = AudioNode.prototype.connect;
    const outputs = new Set();
    let source;
    AudioNode.prototype.connect = function (...args) {
      if (this instanceof MediaStreamAudioSourceNode) source = this;
      if (args[0] === this.context.destination) outputs.add(this.context);
      return Reflect.apply(connect, this, args);
    };
    return () => {
      const [track] = source.mediaStream.getAudioTracks();
      return { state: track.readyState, enabled: track.enabled, monitored: outputs.has(source.context) };
    };
  });
  await page.click('#learn');
  await page.click('#connectMic');
  await page.waitForSelector('#micTest:visible');
  await page.waitForFunction(() => document.getElementById('micNote').textContent === 'A4' &&
    parseFloat(document.getElementById('micLevel').style.transform.slice(7)) > 0.1);
  assert.deepEqual(await capture.evaluate(read => read()), { state: 'live', enabled: true, monitored: false });
  await page.waitForFunction(() => document.getElementById('micLevel').style.transform === 'scaleX(0)');
  await page.click('#connectMic');
  const stopped = await capture.evaluate(read => read());
  assert.equal(stopped.state, 'ended');
  assert.equal(stopped.monitored, false);
  assert.deepEqual(errors, []);
});
