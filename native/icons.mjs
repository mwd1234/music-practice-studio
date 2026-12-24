// Rebuild the desktop resources from the same vector mark as the browser tab.
// Run on a Mac with the developer dependencies and Chrome installed.
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const here = fileURLToPath(new URL('.', import.meta.url));
const svg = (await readFile(join(here, '../app/studio/mark.svg'))).toString('base64');
const dir = await mkdtemp(join(await realpath(tmpdir()), 'Studio-'));
const info = await lstat(dir);
console.log('Rendering icons in', dir);
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage();
  const iconset = join(dir, 'Studio.iconset');
  await mkdir(iconset);
  const pngs = new Map();
  for (const size of [16, 32, 48, 64, 128, 256, 512, 1024]) {
    const png = await page.evaluate(async ({svg, size}) => {
      const mark = new Image();
      mark.src = 'data:image/svg+xml;base64,' + svg;
      await mark.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const pad = size < 64 ? 0 : Math.round(size / 12);
      canvas.getContext('2d').drawImage(mark, pad, pad, size - 2 * pad, size - 2 * pad);
      return canvas.toDataURL().split(',')[1];
    }, {svg, size});
    pngs.set(size, Buffer.from(png, 'base64'));
  }
  for (const size of [16, 32, 128, 256, 512]) {
    const file = join(iconset, 'icon_' + size + 'x' + size);
    await writeFile(file + '.png', pngs.get(size));
    await writeFile(file + '@2x.png', pngs.get(size * 2));
  }
  execFileSync('iconutil', ['--convert', 'icns', iconset, '-o', join(here, 'Studio.icns')]);

  const sizes = [16, 32, 48, 64, 128, 256];
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let start = header.length;
  sizes.forEach((size, index) => {
    const i = 6 + index * 16;
    header[i] = header[i + 1] = size % 256;
    header.writeUInt16LE(1, i + 4);
    header.writeUInt16LE(32, i + 6);
    header.writeUInt32LE(pngs.get(size).length, i + 8);
    header.writeUInt32LE(start, i + 12);
    start += pngs.get(size).length;
  });
  await writeFile(join(here, 'studio.ico'), Buffer.concat([header, ...sizes.map(size => pngs.get(size))]));
} finally {
  await browser?.close();
  if ((await lstat(dir)).ino === info.ino && await realpath(dir) === dir) await rm(dir, { recursive: true });
}
