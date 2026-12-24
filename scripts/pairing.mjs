// Only the short-lived companion listener is attached to ngrok. Studio itself
// stays on loopback and remains the single writer for its on-disk library.
import { randomBytes, randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, request as send } from 'node:http';
import { serveFile } from './serve.mjs';

const minute = 60000;
const cookieName = '__Host-StudioPair';
const cookieFlags = 'Path=/; Secure; HttpOnly; SameSite=Strict';
const pairFile = new URL('../app/studio/pair.html', import.meta.url);
export const logoFiles = new Set(['/studio/mark.svg', '/fonts/DMSans_400Regular.woff',
  '/fonts/DMSans_700Bold.woff', '/fonts/Playfair.woff']);

// One device per session. The code is never part of a URL or QR image.
// Revocation also terminates active downloads and cancels any in-flight scan.
/** @param {{now?:()=>number, onPaired?:(signal:AbortSignal)=>void}} [options] */
export function createPairing({ now = Date.now, onPaired = undefined } = {}) {
  const expires = now() + 4 * 60 * minute;
  let code = '', codeExpires = 0, failures = 0, session = '';
  let controller = new AbortController();
  function reset() {
    controller.abort();
    controller = new AbortController();
    session = '';
    failures = 0;
    codeExpires = Math.min(expires, now() + 10 * minute);
    const previous = code;
    do { code = String(randomInt(100000000)).padStart(8, '0'); } while (code === previous);
  }
  reset();
  function status() {
    const paired = !!session && now() < expires;
    const locked = !paired && (failures >= 5 || now() >= codeExpires);
    return { code: locked || paired ? '' : code, paired, locked, expires, codeExpires };
  }
  function pair(input) {
    const offered = status().code;
    if (!offered) return null;
    if (offered !== input) { failures++; return null; }
    session = randomBytes(32).toString('base64url');
    onPaired?.(controller.signal);
    return `${cookieName}=${session}; ${cookieFlags}; Max-Age=${Math.floor((expires - now()) / 1000)}`;
  }
  function authorized(cookies) {
    return status().paired && (cookies ?? '').split(';').some(value => value.trim() === cookieName + '=' + session);
  }
  return { status, reset, pair, authorized, get signal() { return controller.signal; } };
}

export function privacyHeaders(response) {
  response.setHeader('Cache-Control', 'no-store, private');
  response.setHeader('Referrer-Policy', 'same-origin');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  response.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
}

async function pairPage(response, pairing, status = 200, error = '') {
  const { locked, paired } = pairing.status();
  const message = paired ? 'Another device is paired. Reset the connection on the laptop to switch devices.'
    : locked ? 'Request a new code on your laptop and try again.' : error;
  const html = await readFile(pairFile, 'utf8');
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8' })
    .end(html.replace('<!--pair-error-->', message));
}

async function readCode(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return '';
  let body = '';
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    body += chunk;
    if (body.length > 128) { request.resume(); return ''; }
  }
  return new URLSearchParams(body).get('code')?.replace(/\s/g, '') ?? '';
}

// Recreate a local request only for the existing music APIs. Do not forward
// proxies, cookies, admin headers, an arbitrary URL, or backup/restore access.
function forward(request, response, port, signal) {
  const headers = { origin: 'http://127.0.0.1:' + port };
  for (const key of ['content-type', 'content-length', 'x-piano-library']) {
    if (request.headers[key] !== undefined) headers[key] = request.headers[key];
  }
  const upstream = send({ host: '127.0.0.1', port, method: request.method, path: request.url,
    headers, signal, agent: false }, source => {
    response.writeHead(source.statusCode, { 'content-type': source.headers['content-type'] || 'application/octet-stream' });
    source.on('error', () => response.destroy());
    source.pipe(response);
  });
  upstream.once('error', () => {
    if (response.headersSent) response.destroy();
    else if (!response.destroyed) response.writeHead(503, { 'content-type': 'application/json' })
      .end(JSON.stringify({ error: 'The laptop connection closed. Reopen Studio on your laptop.' }));
  });
  response.once('close', () => upstream.destroy());
  request.pipe(upstream);
}

/** @param {{pairing:ReturnType<typeof createPairing>, origin:string, port:number}} options */
export function createGateway({ pairing, origin, port }) {
  const site = new URL(origin);
  if (site.protocol !== 'https:' || site.origin !== origin) throw new Error('Expected a single HTTPS origin.');
  return createServer(async (req, res) => {
    privacyHeaders(res);
    const reject = (status = 403) => { req.resume(); res.writeHead(status).end('Pair this device from your laptop.'); };
    const { method, headers, url } = req;
    // The agent appends its own protocol to any existing forwarded values.
    const proto = String(headers['x-forwarded-proto'] || '').split(',').at(-1).trim();
    const reading = method === 'GET' || method === 'HEAD';
    if (headers.host !== site.host || proto !== 'https' ||
      ((!reading || headers.origin !== undefined) && headers.origin !== origin)) return reject();
    if (!url.startsWith('/') || url.startsWith('//') || url.includes('\\')) return reject();
    const path = url.split('?')[0];
    try {
      const paired = pairing.authorized(headers.cookie);
      if (path === '/pair' && method === 'POST') {
        const cookie = pairing.pair(await readCode(req));
        if (!cookie) return await pairPage(res, pairing, 401, 'Check the code on your laptop and try again.');
        return res.writeHead(303, { location: '/studio/', 'set-cookie': cookie }).end();
      }
      if (reading && (logoFiles.has(url) || url === '/studio/pair.css')) return await serveFile(req, res, false, false);
      if (!paired) {
        if (reading && ['/', '/pair', '/studio/', '/guitar/', '/index.html'].includes(path)) return await pairPage(res, pairing);
        return reject(401);
      }
      if (path === '/disconnect' && method === 'POST') {
        pairing.reset();
        return res.writeHead(303, { location: '/pair', 'set-cookie': cookieName + '=; ' + cookieFlags + '; Max-Age=0' }).end();
      }
      if (path === '/pair' && reading) return res.writeHead(303, { location: '/studio/' }).end();
      if (path.startsWith('/api/')) {
        const library = /^\/api\/library(?:\/|$)/.test(path) && !path.startsWith('/api/library/backup');
        if (!(library || path === '/api/scan') || !['GET', 'POST', 'DELETE'].includes(method)) return reject();
        return forward(req, res, port, pairing.signal);
      }
      if (!reading) return reject();
      return await serveFile(req, res, 'paired', false);
    } catch {
      if (!res.headersSent) reject(400);
      else res.destroy();
    }
  });
}
