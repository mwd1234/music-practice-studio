// The downloaded app and guest-only builds have neither a backend URL nor
// an auth client. No Supabase request is made to start guest practice.
import { online } from './studio-mode.js';

const meta = name => online && globalThis.document?.querySelector?.('meta[name="' + name + '"]')?.getAttribute?.('content');
const url = meta('studio-project');
const key = meta('studio-key');
export const provider = meta('studio-provider') || 'email';
export const accountsEnabled = !!(url && key);
const storageKey = 'studio.session.' + (url ? new URL(url).host : '');
const home = new URL('../studio/', import.meta.url).href;
const chooser = accountsEnabled && new URL(home).pathname === location.pathname.replace(/index\.html$/, '');
let connection;
let message = '';
let recovering = false;
let profile = null;
let navigating = false;
let changing = false;
let externalChanges = 0;

// Small requests must start answering within reply. File transfers and
// large history writes get transfer, including time spent sending the body.
// The SDK may keep trying to renew an expired session in the background.
const limits = { reply: 15000, transfer: 60000, start: 2500, action: 8000, leave: 4000 };
const unanswered = new Set();

const halt = reason => new DOMException(reason, 'AbortError');

/** @param {RequestInit['body']} body */
function upload(body) {
  // PostgREST sends the entire history document as a JSON string.
  return body != null && (typeof body !== 'string' || new Blob([body]).size >= 64 * 1024);
}

/** @param {RequestInfo|URL} input @param {RequestInit} [init] @param {boolean} [session] */
async function request(input, init = {}, session = false) {
  const control = new AbortController();
  const cancel = () => control.abort();
  if (init.signal?.aborted) cancel();
  else init.signal?.addEventListener('abort', cancel, { once: true });
  const started = Date.now();
  const logout = session && new URL(input instanceof Request ? input.url : input).pathname.endsWith('/logout');
  const total = logout ? limits.leave : limits.transfer;
  const waiting = setTimeout(cancel, logout || upload(init.body) ? total : limits.reply);
  try {
    const response = await fetch(input, { ...init, redirect: 'error', cache: 'no-store', signal: control.signal });
    // The SDK reads error bodies even on logout. Keep the original deadline.
    if (response.body) setTimeout(cancel, Math.max(0, total - (Date.now() - started)));
    return response;
  } catch (error) {
    if (session && !init.signal?.aborted) for (const stop of [...unanswered]) stop();
    throw error;
  } finally { clearTimeout(waiting); }
}

/** Read the session, giving up once a sign-in request goes unanswered or
 * `limit` passes. The SDK finishes its own attempts in the background. */
function current(auth, limit) {
  return new Promise(resolve => {
    const done = result => {
      clearTimeout(timer);
      unanswered.delete(stop);
      resolve(result);
    };
    const stop = () => done({ data: { session: null }, error: new Error('The account service did not answer.') });
    const timer = setTimeout(stop, limit);
    unanswered.add(stop);
    auth.getSession().then(done, error => done({ data: { session: null }, error }));
  });
}

/** Who the SDK last signed in on this device, read without the network. */
function remembered() {
  try {
    const user = JSON.parse(localStorage.getItem(storageKey) ?? 'null')?.user;
    if (!/^[0-9a-f-]{36}$/.test(user?.id)) return null;
    return { id: user.id, email: typeof user.email === 'string' ? user.email : '' };
  } catch { return null; }
}

// A renewal that can't reach the service reports no session while this
// device still holds one. Only a removed or replaced session is a change.
const identity = session => session?.user?.id ?? remembered()?.id ?? null;

function leavePage() {
  if (navigating) return;
  navigating = true;
  document.body?.setAttribute('hidden', '');
  location.reload();
}

// Keep each open document bound to one identity for its lifetime. Another
// tab signing in or out must never redirect an old write to a new account.
async function connect() {
  const sdk = new URL('../vendor/supabase.js', import.meta.url).href;
  const { createClient } = await import(sdk);
  const auth = createClient(url, key, {
    auth: {
      flowType: 'pkce', storageKey, detectSessionInUrl: false,
      persistSession: true, autoRefreshToken: true,
    },
    global: { fetch: (input, init) => request(input, init, true) },
  }).auth;
  if (chooser) {
    const params = new URL(location.href).searchParams;
    const code = params.get('code');
    if (code || params.has('error')) {
      history.replaceState(null, '', home + '#account');
      if (!code) message = 'That link is no longer valid. Request a new one in this browser.';
      else {
        const { data, error } = await auth.exchangeCodeForSession(code);
        if (error) message = 'Open the latest link in the browser you used to request it, or sign in again.';
        else recovering = data?.redirectType === 'recovery' || params.get('change') === 'password';
      }
    }
  }
  // An expired session needs the service to renew it. When that can't happen
  // right now this device is still signed in. Open with the identity it holds
  // so lessons stay playable, and let each save report the connection.
  const { data, error } = await current(auth, limits.start);
  const kept = error ? remembered() : null;
  if (error && !kept) throw error;
  profile = data.session?.user ?? kept;
  const owner = profile?.id ?? null;
  auth.onAuthStateChange((_event, session) => {
    if (!changing && identity(session) !== owner) leavePage();
  });
  // A separate scoped client uses the SDK's refreshed user token. Both local
  // checks and database ownership rules apply to every request.
  const client = owner ? createClient(url, key, {
    // SDK backoff (including Retry-After) runs outside the fetch deadline.
    // A user retry or the practice outbox starts a fresh sync.
    db: { retry: false },
    accessToken: async () => {
      const { session } = (await current(auth, limits.action)).data;
      if (navigating || changing || identity(session) !== owner) {
        throw halt('Your account changed. Reopen Studio and sign in again.');
      }
      if (!session) throw halt('Studio couldn’t reach the account service.');
      return session.access_token;
    },
    global: { fetch: request },
  }) : null;
  return { auth, client };
}

function stored() {
  try { return !!localStorage.getItem(storageKey); } catch { return false; }
}

if (accountsEnabled) {
  if (chooser || stored()) {
    try { connection = await connect(); }
    catch {
      message = 'Couldn’t open your account. Check your connection and browser storage, then reload Studio.';
      if (!chooser && stored()) location.replace(home + '#account');
    }
  }
  const signedIn = profile?.id ?? null;
  // Also covers a background tab restored from the back-forward cache.
  const reconcile = () => {
    if (navigating || changing) return;
    if (stored() !== !!signedIn) return leavePage();
    if (connection) connection.auth.getSession().then(({ data }) => {
      if (!changing && identity(data.session) !== signedIn) leavePage();
    }).catch(() => {});
  };
  window.addEventListener('storage', event => {
    if (event.key !== storageKey && event.key !== null) return;
    externalChanges++;
    reconcile();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) reconcile(); });
}

export const accountId = profile?.id ?? null;
export const accountUser = profile ? { email: profile.email } : null;
export const accountClient = connection?.client ?? null;
export const accountIssue = message;
export const recovery = recovering;

// Supabase keeps session_id across renewals and changes it on a new sign-in.
// Compare local snapshots only. Authentication stays with the SDK.
function sessionId(session) {
  try {
    const payload = session.access_token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/');
    const { session_id: id, sub } = JSON.parse(atob(payload));
    return sub === session.user.id && typeof id === 'string' && id ? id : null;
  } catch { return null; }
}

function signOutState(before, version) {
  const active = localStorage.getItem(storageKey);
  if (active === null) return 'gone';
  const stored = JSON.parse(active);
  if (!stored?.user?.id) return 'unknown';
  if (stored.user.id !== accountId) return 'gone';
  if (active === before && version === externalChanges) return 'same';
  const original = sessionId(JSON.parse(before)), current = sessionId(stored);
  if (!original || !current) return 'unknown';
  return original === current ? 'same' : 'gone';
}

/** Only sign out the session that initiated this action. If renewal is
 * stalled, avoid queuing a signOut that could run after another sign-in. */
async function forget(auth) {
  try {
    const version = externalChanges;
    const before = localStorage.getItem(storageKey);
    if (before === null) return true;
    const { session } = (await current(auth, limits.leave)).data;
    const state = signOutState(before, version);
    if (state !== 'same') return state === 'gone';
    if (session) {
      // Local scope removes the session before the best-effort logout
      // request. Never clear the shared key a second time after that wait.
      await auth.signOut({ scope: 'local' }).catch(() => {});
    } else {
      localStorage.removeItem(storageKey);
    }
    // An inaccessible store cannot confirm deletion. A new session belongs
    // to another sign-in and will be picked up by the reloaded page.
    return signOutState(before, version) === 'gone';
  } catch { return false; }
}

/** Each successful change reloads the page with a completely new library. */
export async function accountAction(action, email = '', password = '') {
  if (!connection) throw new Error(message || 'Reload Studio to connect your account.');
  const { auth } = connection;
  const address = email.trim();
  let result;
  changing = true;
  try {
    if (action === 'signIn') result = await auth.signInWithPassword({ email: address, password });
    else if (action === 'signUp') result = await auth.signUp({ email: address, password, options: { emailRedirectTo: home } });
    else if (action === 'signOut') {
      if (!await forget(auth)) throw new Error('Couldn’t sign out. Reload Studio and try again before leaving this device.');
      result = { error: null };
    }
    else if (action === 'oauth' && ['google', 'github', 'apple'].includes(provider)) {
      result = await auth.signInWithOAuth({ provider, options: { redirectTo: home } });
    } else if (action === 'resetPassword') result = await auth.resetPasswordForEmail(address, { redirectTo: home + '?change=password' });
    else if (action === 'changePassword' && accountId) result = await auth.updateUser({ password });
    else throw new Error('This sign-in option isn’t available.');
    if (result.error) {
      const { code, status } = result.error;
      if (status === 429) throw new Error('Too many requests. Please wait a few minutes before trying again.');
      if (code === 'email_not_confirmed') throw new Error('Confirm your email before signing in. Check your inbox and spam folder.');
      if (code === 'weak_password') throw new Error('Choose a stronger password with at least eight characters.');
      if (code === 'invalid_credentials') throw new Error('Check your email and password, then try again.');
      if (status >= 500 || !status) throw new Error('Studio couldn’t reach the account service. Check your connection and try again.');
      throw new Error('Couldn’t complete that request. Check your details or try signing in.');
    }
    if (action === 'resetPassword') return 'If this account exists, open the reset link in this browser to choose a new password.';
    if (action === 'signUp' && !result.data.session) return 'Check your email. Open the confirmation link in this browser, then sign in.';
    if (action === 'oauth') return '';
    if (action !== 'signOut' && !stored()) {
      await auth.signOut({ scope: 'local' });
      throw new Error('Enable site storage in your browser to stay signed in.');
    }
    navigating = true;
    history.replaceState(null, '', home + (action === 'signOut' ? '' : '#account'));
    location.reload();
    return '';
  } finally { changing = false; }
}
