// Starts the app and a real browser for the tests in this folder. Uses the Chrome that is
// already installed, so nothing is downloaded.
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { createApp } from '../../scripts/serve.mjs';

export const SIZES = {
  desktop: { width: 1280, height: 860 },
  tablet: { width: 768, height: 1024 },
  phone: { width: 375, height: 812 },
  smallPhone: { width: 375, height: 667 },
  landscape: { width: 812, height: 375 },
  smallLandscape: { width: 667, height: 375 },
};

/** Observe the signal going to the speakers after master volume and limiting.
 * Install before the first user gesture that builds the Web Audio graph.
 * @param {import('playwright-core').Page} page */
export function outputMeter(page) {
  return page.evaluateHandle(() => {
    const connect = AudioNode.prototype.connect;
    let meter;
    AudioNode.prototype.connect = function (...args) {
      if (args[0] === this.context.destination && this.context instanceof AudioContext) {
        meter = this.context.createAnalyser();
        this.connect(meter);
      }
      return Reflect.apply(connect, this, args);
    };
    const samples = new Float32Array(2048);
    return () => {
      meter?.getFloatTimeDomainData(samples);
      return samples.some(sample => Math.abs(sample) > 0.02);
    };
  });
}

/** @param {Parameters<typeof createApp>[0]} [options]
 * @param {string[]} [browserArgs] */
export async function launch(options, browserArgs = []) {
  const server = createApp(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  const browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required', ...browserArgs] }).catch(error => {
    server.close();
    throw error;
  });
  return {
    /** @param {keyof typeof SIZES} size @param {object} [options] */
    async open(size = 'desktop', options = {}) {
      const touch = size !== 'desktop';
      const context = await browser.newContext({ viewport: SIZES[size], hasTouch: touch, isMobile: touch, deviceScaleFactor: 2, ...options });
      const page = await context.newPage();
      /** @type {string[]} */
      const errors = [];
      page.on('pageerror', e => errors.push(String(e)));
      page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
      await page.goto(`http://127.0.0.1:${port}/index.html`);
      await page.waitForSelector('.bar');
      await page.waitForFunction(() => document.documentElement.dataset.sound === 'ready');
      await page.evaluate(() => document.fonts.ready);
      return { page, errors, context };
    },
    async close() {
      try { await browser.close(); }
      finally {
        const closed = once(server, 'close');
        server.close();
        await closed;
      }
    },
  };
}

/** Install a synthetic guitar microphone before navigation. Use the capture
 * context's clock for sample-accurate string spacing. Bridging two clocks
 * with MediaStreamDestination can insert/drop frames under CPU load, changing
 * an 18 ms sweep into a block chord. Keep the real stream track, analyser,
 * browser scheduling, permission handling and release checks.
 * @param {import('playwright-core').Page} page */
export function installGuitarMic(page, deny = false) {
  return page.addInitScript(deny => {
    const device = new AudioContext();
    const sink = device.createMediaStreamDestination();
    let requests = 0, capture, gain;
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      requests++;
      if (deny) throw new DOMException('Declined', 'NotAllowedError');
      await device.resume();
      return sink.stream;
    } });
    const createSource = AudioContext.prototype.createMediaStreamSource;
    AudioContext.prototype.createMediaStreamSource = function (stream) {
      const source = createSource.call(this, stream);
      if (stream !== sink.stream) return source;
      capture = this;
      gain = capture.createGain();
      gain.gain.value = 0.25;
      source.connect(gain);
      return gain;
    };
    Object.assign(window, { testMic: {
      requests: () => requests,
      ended: () => sink.stream.getTracks().every(track => track.readyState === 'ended'),
      async play(pitches, gap = 0.018) {
        if (!capture || !sink.stream.active) throw new Error('The test microphone is disconnected.');
        const sources = await Promise.all(pitches.map(async midi => {
          const recording = await fetch('/sound/guitar/' + midi + '.mp3');
          const source = capture.createBufferSource();
          source.buffer = await capture.decodeAudioData(await recording.arrayBuffer());
          source.connect(gain);
          return source;
        }));
        // Completing calibration closes the context while the last pluck is
        // still ringing. Closed contexts need not dispatch a source's ended event.
        const clock = capture;
        await new Promise((resolve, reject) => {
          const listener = () => { if (clock.state === 'closed') finish(); };
          const finish = () => {
            clearTimeout(timeout);
            clock.removeEventListener('statechange', listener);
            resolve(true);
          };
          const timeout = setTimeout(() => reject(new Error('Guitar test input did not finish')), 5000);
          clock.addEventListener('statechange', listener);
          sources.at(-1).onended = finish;
          const start = clock.currentTime + 0.03;
          sources.forEach((source, i) => source.start(start + i * gap, 0, 0.46));
        });
        // Leave silence so the analyser releases the previous attack.
        await new Promise(resolve => setTimeout(resolve, 200));
      },
    } });
  }, deny);
}
