// Optional, local-only optical music recognition. The browser keeps the original.
// Audiveris only sees a fixed filename in an isolated working directory.
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { scannerPath } from './launcher-paths.mjs';

const LIMIT = 20 * 1024 * 1024;
const UNREADABLE = 'No playable score was found. Try a clear, straight photo or the original PDF.';

class ScanError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** @param {Buffer} bytes */
function jpegSize(bytes) {
  if (bytes.readUInt16BE(0) !== 0xffd8 || bytes.lastIndexOf(Buffer.from([0xff, 0xd9])) < 2) return null;
  // Skip metadata until the frame header gives us the dimensions.
  for (let i = 2; i + 9 < bytes.length && bytes[i] === 0xff;) {
    while (bytes[i + 1] === 0xff) i++;
    if (i + 9 >= bytes.length) break;
    const marker = bytes[i + 1], length = bytes.readUInt16BE(i + 2);
    if (length < 2 || i + 2 + length > bytes.length) break;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) return [bytes.readUInt16BE(i + 7), bytes.readUInt16BE(i + 5)];
    i += length + 2;
  }
  return null;
}

/** @param {Buffer} bytes @param {string} type */
function extension(bytes, type) {
  const invalid = new ScanError(422, 'This file looks incomplete or damaged. Try the original PDF, JPEG or PNG.');
  if (bytes.length < 16) throw invalid;
  if (type === 'application/pdf') {
    if (bytes.indexOf('%PDF-') !== 0 || bytes.lastIndexOf('%%EOF') < Math.max(5, bytes.length - 1024)) throw invalid;
    return 'pdf';
  }
  const png = type === 'image/png';
  if (png && (bytes.length < 45 || bytes.readBigUInt64BE() !== 0x89504e470d0a1a0an
    || bytes.indexOf('IHDR') !== 12 || bytes.lastIndexOf('IEND') < 37)) throw invalid;
  const [w, h] = png ? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)] : jpegSize(bytes) ?? [];
  if (!w || !h) throw invalid;
  if (w * h > 32_000_000) throw new ScanError(413, 'Reduce the photo to 32 megapixels or less and try again.');
  return png ? 'png' : 'jpg';
}

/** @param {import('node:http').IncomingMessage} request */
async function upload(request) {
  const type = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (!['image/png', 'image/jpeg', 'application/pdf'].includes(type)) throw new ScanError(415, 'Choose a PDF, JPEG or PNG.');
  const large = new ScanError(413, 'Choose a file no larger than 20 MB.');
  const length = Number(request.headers['content-length']);
  if (length > LIMIT) throw large;
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > LIMIT) throw large;
    chunks.push(chunk);
  }
  if (!request.complete || (Number.isFinite(length) && length !== size)) throw new ScanError(400, 'Incomplete upload. Please try again.');
  const bytes = Buffer.concat(chunks);
  return { bytes, ext: extension(bytes, type) };
}

/** @param {string} command @param {string} input @param {string} output @param {string} cwd @param {AbortSignal} signal */
async function audiveris(command, input, output, cwd, signal) {
  signal.throwIfAborted();
  const args = ['-batch', '-export', '-constant', 'org.audiveris.omr.sheet.BookManager.useCompression=false',
    '-output', output, '--', input];
  // POSIX launch scripts can start a JVM child, so give each scan its own
  // process group to stop as one unit on disconnect.
  const group = process.platform !== 'win32';
  const child = spawn(command, args, {
    cwd, stdio: 'ignore', windowsHide: true, detached: group,
    env: {
      PATH: process.env.PATH, LANG: process.env.LANG, HOME: cwd, TMPDIR: cwd,
      // The Windows installer uses a native launcher. Keep its configuration
      // and the JVM's caches in the same short-lived folder as the upload.
      ...(!group && {
        SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
        USERPROFILE: cwd, APPDATA: cwd, LOCALAPPDATA: cwd, TEMP: cwd, TMP: cwd,
      }),
      JAVA_TOOL_OPTIONS: `-Duser.home="${cwd}" -Djava.io.tmpdir="${cwd}" -Djava.awt.headless=true -Xmx1536m -XX:ActiveProcessorCount=3`,
    },
  });
  const cancel = () => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    if (group) {
      try { process.kill(-child.pid, 'SIGKILL'); return; }
      catch { /* The child may have exited before cancellation. */ }
    }
    child.kill('SIGKILL');
  };
  signal.addEventListener('abort', cancel, { once: true });
  // Wait for close even on cancellation. Never remove a folder still in use.
  try {
    const code = await new Promise(resolve => {
      child.on('error', () => {}); // A failed launch also emits close.
      child.once('close', resolve);
    });
    signal.throwIfAborted();
    if (!child.pid) throw new ScanError(503, 'Could not start Audiveris. Check the local scanner installation.');
    if (code !== 0) throw new ScanError(422, UNREADABLE);
  } finally { signal.removeEventListener('abort', cancel); }
}

/** @param {string} output */
async function exportedScore(output) {
  if (await realpath(output) !== output) throw new ScanError(422, UNREADABLE);
  const scores = [];
  for (const entry of await readdir(output, { withFileTypes: true })) {
    if (entry.isFile() && /\.(mxl|musicxml|xml)$/i.test(entry.name)) scores.push(entry.name);
  }
  if (scores.length === 0) throw new ScanError(422, UNREADABLE);
  if (scores.length > 1) throw new ScanError(422, 'Several separate scores were found. Scan one piece at a time.');
  const path = join(output, scores[0]);
  const { size } = await stat(path);
  if (!size || size > LIMIT) throw new ScanError(422, 'Try scanning a shorter passage.');
  const data = await readFile(path);
  if (/\.mxl$/i.test(path)) {
    if (data.indexOf('PK') !== 0 || !data.includes('PK\x05\x06')) throw new ScanError(422, UNREADABLE);
    return { data, type: 'application/vnd.recordare.musicxml' };
  }
  if (!data.includes('<score-partwise') || !data.includes('</score-partwise>')) throw new ScanError(422, UNREADABLE);
  // Omit the temporary server path from the score saved in the library.
  const xml = data.toString().replace(/(<source>|<miscellaneous-field name="source-file">)[^<]*/g, '$1Sheet music');
  return { data: Buffer.from(xml), type: 'application/vnd.recordare.musicxml+xml' };
}

/** @param {typeof audiveris} run @param {string} command @param {{bytes: Buffer, ext: string}} source @param {AbortSignal} signal */
async function convert(run, command, { bytes, ext }, signal) {
  signal.throwIfAborted();
  const cwd = await mkdtemp(join(await realpath(tmpdir()), 'piano-scan-'));
  const created = await lstat(cwd);
  try {
    const input = join(cwd, 'sheet.' + ext), output = join(cwd, 'out');
    await mkdir(output);
    await writeFile(input, bytes, { mode: 0o600 });
    await run(command, input, output, cwd, signal);
    signal.throwIfAborted();
    return await exportedScore(output);
  } finally {
    const current = await lstat(cwd);
    if (current.isDirectory() && created.ino === current.ino && created.dev === current.dev && await realpath(cwd) === cwd) {
      await rm(cwd, { recursive: true });
    }
  }
}

/** @param {{command?: string, run?: typeof audiveris, timeoutMs?: number, shutdown?: AbortSignal}} [options] */
export function createScanner({ command = scannerPath(), run = audiveris, timeoutMs = 180_000, shutdown } = {}) {
  command = resolve(command);
  let busy = false;
  async function available() {
    try { await access(command, constants.X_OK); return (await stat(command)).isFile(); }
    catch { return false; }
  }
  /** @param {import('node:http').IncomingMessage} request @param {import('node:http').ServerResponse} response */
  return async function scan(request, response) {
    const json = (status, value) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    response.setHeader('cache-control', 'no-store');
    response.setHeader('x-content-type-options', 'nosniff');
    const { host, origin } = request.headers;
    if (!['localhost', '127.0.0.1'].some(h => host === h + ':' + request.socket.localPort)
      || ((origin || request.method === 'POST') && origin !== 'http://' + host)) {
      return json(403, { error: 'Use the local Piano Practice page to scan music.' });
    }
    if (request.method === 'GET') return json(200, { available: await available() });
    if (request.method !== 'POST') return json(405, { error: 'Use POST to scan music.' });
    if (shutdown?.aborted) return json(503, { error: 'The local server is shutting down.' });
    if (busy) return json(409, { error: 'Another page is being scanned. Wait for it to finish.' });
    busy = true;
    const controller = new AbortController();
    const cancel = () => {
      controller.abort();
      if (!request.complete) request.destroy();
    };
    const timer = setTimeout(cancel, timeoutMs);
    shutdown?.addEventListener('abort', cancel, { once: true });
    response.once('close', cancel);
    try {
      if (!await available()) throw new ScanError(503, 'Set up the local scanner before recognizing notes.');
      const source = await upload(request);
      const { type, data } = await convert(run, command, source, controller.signal);
      if (!response.destroyed) response.writeHead(200, { 'content-type': type }).end(data);
    } catch (error) {
      if (response.destroyed) return;
      if (controller.signal.aborted) return json(504, { error: 'The scan took too long. Try a shorter passage.' });
      if (error instanceof ScanError) return json(error.status, { error: error.message });
      return json(500, { error: 'The local scanner could not process this file. Try another copy.' });
    } finally {
      clearTimeout(timer);
      response.off('close', cancel);
      shutdown?.removeEventListener('abort', cancel);
      busy = false;
    }
  };
}
