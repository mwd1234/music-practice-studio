// Publish the site and the same browser modules used by the portable edition.
// No launcher, API, runtime, local library or user-supplied score is deployed.
import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const stamp = '.studio-web';
const website = /^(?:index\.html|site\.(?:js|css)|favicon\.svg|assets\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:svg|webp|png|jpe?g))$/;
const app = [
  /^(?:index\.html|favicon\.svg|forest\.webp|[\w-]+\.css)$/,
  /^studio\/(?:index\.html|(?:home|account)\.css|(?:guitar|piano|mark)\.svg)$/,
  /^guitar\/(?:(?:coach|strum)\/)?(?:index\.html|[\w-]+\.(?:svg|css))$/,
  /^js\/(?:(?:audio|engine|input|music|notation|ui)\/)?[\w-]+\.js$/,
  /^fonts\/[\w-]+\.(?:woff|txt)$/,
  /^sound\/(?:CREDITS\.txt|(?:piano|guitar)\.json|(?:grand|guitar)\/\d+(?:-soft)?\.mp3)$/,
  /^vendor\/pdfjs\/(?:pdf(?:\.worker)?\.min\.js|LICENSE|README\.md|wasm\/(?:LICENSE_\w+|\w+\.wasm))$/,
];

// These are repository-relative names on every OS. Never follow a symlink
// from a build input or from an old output into the developer's files.
async function files(directory, prefix = '') {
  if (!(await lstat(directory)).isDirectory()) throw new Error('Expected a directory: ' + directory);
  const names = [];
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const name = prefix + item.name;
    if (item.isDirectory()) names.push(...await files(join(directory, item.name), name + '/'));
    else if (item.isFile()) names.push(name);
    else throw new Error('Unsupported file in web build: ' + name);
  }
  return names;
}

// Static hosts can serve Studio at any prefix. Keep module imports, existing
// relative links and fragment IDs intact.
function onlinePage(name, data, accountMeta) {
  const base = '../'.repeat(name.split('/').length - 1) || './';
  if (name.endsWith('.css')) return Buffer.from(data.toString().replace(/(url\(\s*["']?)\/(?!\/)/g, '$1' + base));
  if (!name.endsWith('.html')) return data;
  const page = data.toString();
  if (!page.includes('<head>') || /name="(?:piano-library|studio-beta|studio-online)"/.test(page)) {
    throw new Error('Expected an unmarked Studio page: ' + name);
  }
  return Buffer.from(page.replace('<head>', '<head>\n  <meta name="studio-online" content="true">' + accountMeta)
    .replace(/(\s(?:href|src|action)=["'])\/(?!\/)/g, '$1' + base));
}

function digest(entries) {
  const hash = createHash('sha256');
  for (const name of [...entries.keys()].sort()) {
    const data = entries.get(name);
    hash.update(name + '\0' + data.length + '\0').update(data);
  }
  return hash.digest('hex');
}

async function writeSite(output, entries) {
  await mkdir(output, { recursive: true });
  const blocked = new Error('Choose an empty web output directory. Existing files are unrecognized or modified.');
  if (!(await lstat(output)).isDirectory()) throw blocked;
  const topLevel = await readdir(output);
  if (topLevel.length) {
    if (!topLevel.includes(stamp)) throw blocked;
    const previous = await files(output);
    const old = new Map();
    for (const name of previous) {
      if (name !== stamp) old.set(name, await readFile(join(output, name)));
    }
    if (digest(old) !== await readFile(join(output, stamp), 'utf8')) throw blocked;
    // Replace only files from an unmodified previous build, never a tree.
    for (const name of previous) await unlink(join(output, name));
  }
  for (const [name, data] of entries) {
    const path = join(output, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data, { flag: 'wx' });
  }
  await writeFile(join(output, stamp), digest(entries), { flag: 'wx' });
}

/** @param {{url?: string, key?: string, provider?: string}} settings */
function accountSettings({ url, key, provider = 'email' }) {
  if (!url && !key) return '';
  if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url) && url !== 'http://127.0.0.1:58321') {
    throw new Error('Choose a dedicated Supabase project URL or the Studio local test stack.');
  }
  if (!/^sb_publishable_[a-zA-Z0-9_-]{16,180}$/.test(key)) {
    throw new Error('Use only a Supabase publishable key in the browser build.');
  }
  if (!['email', 'google', 'github', 'apple'].includes(provider)) throw new Error('Unknown sign-in provider.');
  return '\n  <meta name="studio-project" content="' + url + '">\n  <meta name="studio-key" content="' + key +
    '">\n  <meta name="studio-provider" content="' + provider + '">';
}

// The app catalogue is an input, never permission to publish another score.
export function checkStarterPieces(ids, catalogue, entries) {
  if (!Array.isArray(catalogue) || catalogue.length !== ids.length) throw new Error('Unexpected public song catalogue.');
  for (const [i, id] of ids.entries()) {
    const file = 'songs/' + id + '.json';
    const score = entries.get('play/' + file);
    if (catalogue[i]?.id !== id || catalogue[i].file !== file || !score || JSON.parse(score.toString())?.id !== id) {
      throw new Error('Expected public starter piece: ' + id);
    }
  }
}

export async function buildWeb(outputDir = join(root, 'web-dist'), settings = {}) {
  const output = resolve(outputDir);
  const entries = new Map();
  const accountMeta = accountSettings(settings);
  if (accountMeta) {
    const { build } = await import('esbuild');
    const sdk = await build({
      absWorkingDir: root, stdin: { contents: 'export { createClient } from "@supabase/supabase-js"', resolveDir: root },
      write: false, bundle: true, minify: true, format: 'esm', target: 'es2022', platform: 'browser', legalComments: 'inline',
    });
    entries.set('play/vendor/supabase.js', Buffer.from(sdk.outputFiles[0].contents));
    const notices = [];
    for (const dependency of ['supabase-js', 'auth-js', 'postgrest-js', 'functions-js', 'storage-js', 'realtime-js', 'phoenix']) {
      const file = dependency === 'phoenix' ? 'LICENSE.md' : 'LICENSE';
      notices.push('@supabase/' + dependency + '\n' + await readFile(join(root, 'node_modules/@supabase', dependency, file), 'utf8'));
    }
    entries.set('play/vendor/supabase-LICENSE.txt', Buffer.from(notices.join('\n')));
  }
  for (const name of await files(join(root, 'website'))) {
    if (!website.test(name)) continue;
    const asset = await readFile(join(root, 'website', name));
    entries.set(name, accountMeta && name === 'index.html'
      ? Buffer.from(asset.toString().replaceAll('data-account-link hidden', 'data-account-link')) : asset);
  }
  const allowlist = join(root, 'scripts', 'starter-pieces.json');
  if (!(await lstat(allowlist)).isFile()) throw new Error('Expected a starter pieces allowlist.');
  const ids = JSON.parse(await readFile(allowlist, 'utf8'));
  if (!Array.isArray(ids) || ids[0] !== 'first-steps' || new Set(ids).size !== ids.length
    || ids.some(id => typeof id !== 'string' || !/^[a-z0-9-]+$/.test(id) || id === 'index')) {
    throw new Error('Invalid starter pieces allowlist.');
  }
  const scores = new Set(['songs/index.json', ...ids.map(id => 'songs/' + id + '.json')]);
  for (const name of await files(join(root, 'app'))) {
    if (name.startsWith('songs/') && name.endsWith('.json')) {
      if (!scores.has(name)) throw new Error('Unexpected web score: ' + name);
    } else if (!app.some(pattern => pattern.test(name))) continue;
    const data = await readFile(join(root, 'app', name));
    entries.set('play/' + name, onlinePage(name, data, accountMeta));
  }
  for (const required of ['index.html', 'site.css', 'site.js', 'play/index.html', 'play/studio/index.html',
    'play/guitar/index.html', 'play/songs/index.json']) {
    if (!entries.has(required)) throw new Error('Missing web input: ' + required);
  }
  checkStarterPieces(ids, JSON.parse(entries.get('play/songs/index.json').toString()), entries);
  await writeSite(output, entries);
  return output;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const url = process.env.STUDIO_SUPABASE_URL;
  if (process.env.VERCEL && url?.startsWith('http:')) throw new Error('Never deploy a development database URL.');
  console.log('Built Music Practice Studio in', await buildWeb(process.argv[2], {
    url, key: process.env.STUDIO_SUPABASE_PUBLISHABLE_KEY, provider: process.env.STUDIO_PROVIDER,
  }));
}
