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
  const auth = createClient(url, key, { auth: {
    flowType: 'pkce', storageKey, detectSessionInUrl: false,
    persistSession: true, autoRefreshToken: true,
  } }).auth;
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
  const { data, error } = await auth.getSession();
  if (error) throw error;
  profile = data.session?.user ?? null;
  const owner = profile?.id ?? null;
  auth.onAuthStateChange((_event, session) => {
    if (!changing && (session?.user?.id ?? null) !== owner) leavePage();
  });
  // A separate scoped client uses the SDK's refreshed user token. Both local
  // checks and database ownership rules apply to every request.
  const client = owner ? createClient(url, key, {
    accessToken: async () => {
      const { data: current, error: problem } = await auth.getSession();
      if (problem || !current.session || current.session.user.id !== owner || navigating || changing) {
        throw new Error('Your account changed. Reopen Studio and sign in again.');
      }
      return current.session.access_token;
    },
    global: { fetch: (input, init) => fetch(input, { ...init, redirect: 'error', cache: 'no-store',
      signal: init?.signal ?? AbortSignal.timeout(60000) }) },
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
      if (!changing && (data.session?.user?.id ?? null) !== signedIn) leavePage();
    }).catch(() => {});
  };
  window.addEventListener('storage', event => {
    if (event.key === storageKey || event.key === null) reconcile();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) reconcile(); });
}

export const accountId = profile?.id ?? null;
export const accountUser = profile ? { email: profile.email } : null;
export const accountClient = connection?.client ?? null;
export const accountIssue = message;
export const recovery = recovering;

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
    else if (action === 'signOut') result = await auth.signOut({ scope: 'local' });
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
      if (action === 'signOut') throw new Error('Couldn’t sign out. Check your connection and try again before leaving this device.');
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
