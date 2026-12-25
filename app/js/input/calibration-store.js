import { readCalibration } from './profile.js';
import { accountKey } from '../account-key.js';

const record = settings => settings && { version: 1, ...settings };
const conflict = error => error instanceof Error && 'status' in error && error.status === 409;

/** A local server owns one calibration across pieces and browsers. A static
 * copy continues to use localStorage and makes no library requests.
 * @param {((change?:object)=>Promise<any>)|null} exchange
 * @param {null|(()=>Pick<Storage,'getItem'|'setItem'|'removeItem'>)} storage Pass null for a paired device without legacy migration.
 * @param {string|null} [accountId] Keep personal calibration on this browser, separate from guest settings. */
export function createCalibrationStore(exchange, storage = () => localStorage, accountId = null) {
  const key = accountKey('piano.micCalibration', accountId);
  let legacy = null;
  if (storage) {
    try { legacy = readCalibration(storage().getItem(key)); } catch { /* Browser storage blocked. */ }
  }
  let current = exchange ? null : legacy;
  let revision = null;

  function accept(data) {
    const profile = readCalibration(JSON.stringify(data?.calibration));
    if (!Number.isSafeInteger(data?.revision) || data.revision < 0 ||
        (data.calibration !== null && (!profile || !data.revision))) {
      throw new Error('Could not read the shared piano calibration.');
    }
    revision = data.revision;
    current = profile;
    // Retire a migrated copy only after the server confirms it. A different
    // legacy profile stays private and cannot replace the shared one.
    if (legacy && revision && (!profile || JSON.stringify(legacy) === JSON.stringify(profile))) {
      try {
        const browser = storage();
        const local = readCalibration(browser.getItem(key));
        if (JSON.stringify(local) === JSON.stringify(legacy)) browser.removeItem(key);
      } catch { /* The revision still prevents reimport. */ }
      legacy = null;
    }
  }

  async function refresh() {
    if (!exchange) return;
    accept(await exchange());
    // Only a brand-new library may import. A forgotten setup has a positive
    // revision too, so an older browser can't bring it back.
    if (revision === 0 && legacy) {
      try { accept(await exchange({ revision, calibration: record(legacy) })); }
      catch (error) {
        if (!conflict(error)) throw error;
        accept(await exchange());
      }
    }
  }

  async function save(settings) {
    if (!exchange) {
      current = settings;
      try {
        if (settings) storage().setItem(key, JSON.stringify(record(settings)));
        else storage().removeItem(key);
        return 'saved';
      } catch { return 'temporary'; }
    }
    // If the first read failed, never blindly replace a profile the player
    // hasn't seen. Require a new decision against the recovered revision.
    if (revision === null) {
      await refresh();
      if (current) return 'changed';
    }
    try {
      accept(await exchange({ revision, calibration: record(settings) }));
      return 'saved';
    } catch (error) {
      if (!conflict(error)) throw error;
      accept(await exchange());
      return 'changed';
    }
  }

  return { get current() { return current; }, shared: !!exchange, refresh, save };
}
