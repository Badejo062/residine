'use strict';
/**
 * Request-scoped store memoization (Wave 11).
 *
 * The API's hot routes used to re-ask the database the same questions
 * many times inside a single request: settings() alone costs a
 * facility_settings read plus the demo-manifest derivation, and it was
 * re-invoked by nearly every handler — and once per order inside
 * orderBundle. Against the Supabase store every one of those calls is
 * a separate PostgREST round trip, so a request that made 30 store
 * calls made 30 sequential network trips.
 *
 * This wrapper gives each request its own read cache. Within one
 * request:
 *   - an identical read (same method, table, and arguments) reaches
 *     the real store at most once — settings(), the demo derivation,
 *     and session/account resolution are all built from such reads,
 *     so each resolves at most once per request;
 *   - a write invalidates the cached reads for that table only, so
 *     code always sees its own writes (PATCH /settings re-reads the
 *     settings it just changed; orderBundle re-reads the party whose
 *     status the send just updated);
 *   - nothing is cached across requests. A manager's change takes
 *     effect on the very next request, exactly as before (the Wave 7
 *     contract) — it is simply no longer re-read six times within
 *     the request that follows it.
 *
 * Reads return copies, matching the stores' own semantics (the
 * in-memory store already returns a fresh object per call), so a
 * caller mutating a row can never leak into another reader. Outside a
 * request context the wrapper is a transparent pass-through.
 */
const { AsyncLocalStorage } = require('node:async_hooks');

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function copyOut(value) {
  if (Array.isArray(value)) {
    return value.map((row) => (row && typeof row === 'object' ? { ...row } : row));
  }
  if (value && typeof value === 'object') return { ...value };
  return value;
}

function createRequestStore(base) {
  const als = new AsyncLocalStorage();

  function read(method, tableOf) {
    return async (...args) => {
      const cache = als.getStore();
      if (!cache) return base[method](...args);
      const key = `${method}|${tableOf(args)}|${stableStringify(args)}`;
      if (!cache.has(key)) cache.set(key, Promise.resolve(base[method](...args)));
      return copyOut(await cache.get(key));
    };
  }

  function write(method) {
    return async (table, ...rest) => {
      const result = await base[method](table, ...rest);
      const cache = als.getStore();
      if (cache) {
        for (const key of [...cache.keys()]) {
          if (key.split('|')[1] === table) cache.delete(key);
        }
      }
      return result;
    };
  }

  return {
    kind: base.kind,
    _data: base._data,
    list: read('list', (args) => args[0]),
    getById: read('getById', (args) => args[0]),
    findOne: read('findOne', (args) => args[0]),
    searchResidents: read('searchResidents', () => 'residents'),
    insert: write('insert'),
    update: write('update'),
    remove: write('remove'),
    /** Run fn inside a fresh per-request cache. Used by app.handle. */
    runInRequest(fn) {
      return als.run(new Map(), fn);
    },
  };
}

module.exports = { createRequestStore };
