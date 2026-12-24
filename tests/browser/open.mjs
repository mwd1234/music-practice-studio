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

/** @param {Parameters<typeof createApp>[0]} [options] */
export async function launch(options) {
  const server = createApp(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  const browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required'] }).catch(error => {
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
