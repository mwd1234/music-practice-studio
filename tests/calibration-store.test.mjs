import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalibrationStore } from '../app/js/input/calibration-store.js';
import { calibrationKeys } from '../app/js/input/profile.js';

const settings = cents => ({
  enabled: true, profile: {
    cents, noise: 0.001,
    keys: calibrationKeys.map(m => [m, 1000, 400, 200, 100, 50, 0, 0, 0, 0, 0]),
  },
});
const old = settings(12), newer = settings(-8);
const unavailable = () => { throw new Error('Storage unavailable'); };

function library() {
  let state = { revision: 0, calibration: null };
  return async change => {
    if (change) {
      if (change.revision !== state.revision) throw Object.assign(new Error('Changed'), { status: 409 });
      state = { revision: state.revision + 1, calibration: change.calibration };
    }
    return state;
  };
}

test('a stale browser cannot disable, replace or forget a newer calibration', async () => {
  const exchange = library();
  const a = createCalibrationStore(exchange, unavailable);
  const b = createCalibrationStore(exchange, unavailable);
  await a.refresh();
  await b.refresh();
  assert.equal(await a.save(old), 'saved');
  assert.equal(await b.save(newer), 'changed');
  assert.deepEqual(b.current, old);
  assert.equal(await b.save(newer), 'saved');
  assert.equal(await a.save({ ...old, enabled: false }), 'changed');
  assert.deepEqual(a.current, newer);
  await b.save(old);
  assert.equal(await a.save(null), 'changed');
  assert.deepEqual(a.current, old);
  assert.equal(await a.save(null), 'saved');
  assert.equal(await b.save(newer), 'changed');
  assert.equal(b.current, null);
});

test('a failed shared save can be retried without losing or silently replacing the active profile', async () => {
  const exchange = library();
  let online = false;
  const store = createCalibrationStore(change => online ? exchange(change) : unavailable(), unavailable);
  await assert.rejects(store.refresh());
  await exchange({ revision: 0, calibration: { version: 1, ...old } });
  online = true;
  assert.equal(await store.save(newer), 'changed');
  assert.deepEqual(store.current, old);
  online = false;
  await assert.rejects(store.save(newer));
  assert.deepEqual(store.current, old);
  online = true;
  assert.equal(await store.save(newer), 'saved');
  assert.deepEqual(store.current, newer);
  const local = createCalibrationStore(null, unavailable);
  assert.equal(await local.save(old), 'temporary');
  assert.deepEqual(local.current, old);
});

test('legacy migration races preserve the winner and leave a different browser copy untouched', async () => {
  const exchange = library();
  const legacy = value => {
    const data = new Map([['piano.micCalibration', JSON.stringify({ version: 1, ...value, extra: 'unused' })]]);
    const storage = {
      getItem: key => data.get(key), removeItem: key => data.delete(key), setItem: assert.fail,
    };
    return { data, store: createCalibrationStore(exchange, () => storage) };
  };
  const a = legacy(old), b = legacy(newer);
  await Promise.all([a.store.refresh(), b.store.refresh()]);
  assert.deepEqual(await exchange(), { revision: 1, calibration: { version: 1, ...old } });
  assert.deepEqual(a.store.current, old);
  assert.deepEqual(b.store.current, old);
  assert.equal(a.data.size, 0);
  assert.equal(b.data.size, 1);
  await a.store.save(null);
  await b.store.refresh();
  assert.equal(b.data.size, 0);
  assert.equal(b.store.current, null);
});
