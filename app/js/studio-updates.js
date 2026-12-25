// Only the portable launcher offers this check. Its opt-in and newest known
// release belong to the browser, never to the library or its backups.
const repository = 'mwd1234/music-practice-studio';
const endpoint = 'https://api.github.com/repos/' + repository + '/releases/latest';
const day = 86_400_000;
const storageKey = 'studio.updateChecks.v1';
const preference = 'studio.dailyChecks.v1';
const valid = value => typeof value === 'string' && /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(value);

function newer(latest, installed) {
  if (!valid(latest) || !valid(installed)) return false;
  const a = latest.split('.').map(Number), b = installed.split('.').map(Number);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/**
 * @param {string} installed
 * @param {{storage?:()=>Pick<Storage,'getItem'|'setItem'>, request?:typeof fetch, now?:()=>number}} [options]
 */
export function releaseChecks(installed, { storage = () => localStorage, request = fetch, now = Date.now } = {}) {
  let enabled = false, lastAttempt = null, latest = '';
  try {
    enabled = storage().getItem(preference) === 'on';
    const saved = JSON.parse(storage().getItem(storageKey));
    if (Number.isSafeInteger(saved?.lastAttempt)) lastAttempt = saved.lastAttempt;
    if (valid(saved?.latest)) latest = saved.latest;
  } catch { /* Manual checks also work without browser storage. */ }

  function save() {
    try {
      storage().setItem(storageKey, JSON.stringify({ lastAttempt, latest }));
    } catch { /* Still show this manual check in the open tab. */ }
  }
  return {
    get enabled() { return enabled; },
    get due() { return enabled && (lastAttempt === null || now() - lastAttempt >= day || now() < lastAttempt); },
    get offer() {
      // Build links from the known repository and a stable version number.
      // Never take a download URL, HTML or instructions from a remote response.
      return newer(latest, installed)
        ? { version: latest, url: 'https://github.com/' + repository + '/releases/tag/v' + latest } : null;
    },
    enable(value) {
      // An in-flight check in another window must never re-enable opt-in.
      try {
        storage().setItem(preference, value ? 'on' : 'off');
        enabled = value;
        return true;
      } catch {
        enabled = false;
        return false;
      }
    },
    async check() {
      // Failed attempts count against the automatic interval too, so a laptop
      // that starts offline won't retry GitHub on every trip through Studio.
      lastAttempt = now();
      save();
      try {
        const response = await request(endpoint, {
          credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
          cache: 'no-store', signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) return false;
        const data = await response.json();
        const version = typeof data?.tag_name === 'string' && data.tag_name.startsWith('v')
          ? data.tag_name.slice(1) : '';
        if (!valid(version) || data.draft !== false || data.prerelease !== false) return false;
        latest = version;
        save();
        return true;
      } catch { return false; }
    },
  };
}
