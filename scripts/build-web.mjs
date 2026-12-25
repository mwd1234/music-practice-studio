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
  /^studio\/(?:index\.html|home\.css|(?:guitar|piano|mark)\.svg)$/,
  /^guitar\/(?:(?:coach|strum)\/)?(?:index\.html|[\w-]+\.(?:svg|css))$/,
  /^js\/(?:(?:audio|engine|input|music|notation|ui)\/)?[\w-]+\.js$/,
  /^fonts\/[\w-]+\.(?:woff|txt)$/,
  /^songs\/(?:index|first-steps)\.json$/,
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
function onlinePage(name, data) {
  const base = '../'.repeat(name.split('/').length - 1) || './';
  if (name.endsWith('.css')) return Buffer.from(data.toString().replace(/(url\(\s*["']?)\/(?!\/)/g, '$1' + base));
  if (!name.endsWith('.html')) return data;
  const page = data.toString();
  if (!page.includes('<head>') || /name="(?:piano-library|studio-beta|studio-online)"/.test(page)) {
    throw new Error('Expected an unmarked Studio page: ' + name);
  }
  return Buffer.from(page.replace('<head>', '<head>\n  <meta name="studio-online" content="true">')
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

export async function buildWeb(outputDir = join(root, 'web-dist')) {
  const output = resolve(outputDir);
  const entries = new Map();
  for (const name of await files(join(root, 'website'))) {
    if (website.test(name)) entries.set(name, await readFile(join(root, 'website', name)));
  }
  for (const name of await files(join(root, 'app'))) {
    if (!app.some(pattern => pattern.test(name))) continue;
    const data = await readFile(join(root, 'app', name));
    entries.set('play/' + name, onlinePage(name, data));
  }
  for (const required of ['index.html', 'site.css', 'site.js', 'play/index.html', 'play/studio/index.html',
    'play/guitar/index.html', 'play/songs/index.json', 'play/songs/first-steps.json']) {
    if (!entries.has(required)) throw new Error('Missing web input: ' + required);
  }
  const songs = JSON.parse(entries.get('play/songs/index.json').toString());
  if (!Array.isArray(songs) || songs.length !== 1 || songs[0]?.id !== 'first-steps' || songs[0].file !== 'songs/first-steps.json') {
    throw new Error('Only the public First Steps catalogue belongs on the website.');
  }
  await writeSite(output, entries);
  return output;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  console.log('Built Music Practice Studio in', await buildWeb(process.argv[2]));
}
