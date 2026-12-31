// Stands in for the parts of the account service that cloud-library.js calls.
// Like PostgreSQL, it returns a document's keys in its own order.
const stored = value => Array.isArray(value) ? value.map(stored) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).filter(key => value[key] !== undefined)
    .sort((a, b) => a.length - b.length || (a < b ? -1 : 1)).map(key => [key, stored(value[key])])) : value;

/** `twice(kind)` makes the service receive a write a second time, as when a browser resends it.
 * `lost(kind)` saves a write but loses the reply. */
export function fakeAccount() {
  const rows = new Map(), files = new Map();
  /** @type {{twice?: (kind: string) => boolean, lost?: (kind: string) => boolean, refuse?: (action: 'upload'|'remove', blob?: Blob) => boolean}} */
  const faults = {};
  function from() {
    let action = 'select', body, range, one = false;
    const filters = {};
    const matching = () => [...rows.values()].filter(row => Object.entries(filters).every(([key, value]) => row[key] === value));
    function run() {
      if (action === 'insert') {
        const key = [body.owner_id, body.kind, body.record_id].join('|');
        if (rows.has(key)) return { data: null, error: { code: '23505' } };
        rows.set(key, { ...body, data: stored(body.data), revision: 1 });
        return { data: { revision: 1 }, error: null };
      }
      const found = matching().sort((a, b) => a.record_id < b.record_id ? -1 : 1);
      if (action === 'update') {
        if (!found[0]) return { data: null, error: null };
        Object.assign(found[0], { data: stored(body.data), revision: body.revision });
        return { data: { revision: body.revision }, error: null };
      }
      const data = structuredClone(range ? found.slice(range[0], range[1] + 1) : found);
      return { data: one ? data[0] ?? null : data, error: null };
    }
    const query = {
      select: () => query, order: () => query,
      insert(data) { action = 'insert'; body = data; return query; },
      update(data) { action = 'update'; body = data; return query; },
      eq(key, value) { filters[key] = value; return query; },
      range(start, end) { range = [start, end]; return query; },
      maybeSingle() { one = true; return query; },
      async then(resolve) {
        const result = run(), kind = body?.kind ?? filters.kind;
        if (action !== 'select' && faults.lost?.(kind)) return resolve({ data: null, error: { message: 'Failed to fetch' } });
        resolve(action !== 'select' && faults.twice?.(kind) ? run() : result);
      },
    };
    return query;
  }
  const refused = { data: null, error: { message: 'unavailable' } };
  const bucket = {
    async upload(path, blob) {
      if (faults.refuse?.('upload', blob)) return refused;
      files.set(path, blob);
      return { data: {}, error: null };
    },
    async remove(paths) {
      if (faults.refuse?.('remove')) return refused;
      for (const path of paths) files.delete(path);
      return { data: [], error: null };
    },
    async download(path) { return files.has(path) ? { data: files.get(path), error: null } : refused; },
  };
  return { client: { from, storage: { from: () => bucket } }, rows, files, faults };
}
