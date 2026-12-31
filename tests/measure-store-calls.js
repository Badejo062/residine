'use strict';
/**
 * Wave 11 measurement instrument (manual tool, not part of the suite).
 *
 * Wraps the seeded in-memory store in a counter and drives the five
 * hot routes end to end, printing how many store calls each route
 * makes — the number that, against the Supabase store, becomes that
 * many sequential PostgREST round trips. Run before and after a
 * performance change to see the delta:
 *
 *   node tests/measure-store-calls.js
 *
 * The locked-in budgets live in tests/residine.test.js
 * ("Wave 11 store-call budgets"); this script is how they were set.
 */
const { createApp } = require('../lib/app');
const { createMemoryStore } = require('../lib/store-memory');
const { buildSeed } = require('../lib/seed');

function countingStore(inner) {
  const counts = { total: 0, byMethod: {}, log: [] };
  const wrap = (name) => async (...args) => {
    counts.total += 1;
    counts.byMethod[name] = (counts.byMethod[name] || 0) + 1;
    const argDesc = name === 'searchResidents' ? JSON.stringify(args[0])
      : `${args[0]}${args[1] && typeof args[1] === 'object' ? ` ${JSON.stringify(args[1])}` : ''}`;
    counts.log.push(`${name}(${argDesc})`);
    return inner[name](...args);
  };
  return {
    counts,
    reset() { counts.total = 0; counts.byMethod = {}; counts.log = []; },
    kind: inner.kind,
    _data: inner._data,
    list: wrap('list'), getById: wrap('getById'), findOne: wrap('findOne'),
    insert: wrap('insert'), update: wrap('update'), remove: wrap('remove'),
    searchResidents: wrap('searchResidents'),
  };
}

async function main() {
  const store = countingStore(createMemoryStore(buildSeed()));
  const app = createApp(store);
  const call = (method, path, { cookie, body } = {}) =>
    app.handle({ method, url: `http://x/api${path}`, headers: cookie ? { cookie } : {}, body: body || {} });
  const login = async (login_name, password) => {
    const res = await call('POST', '/login', { body: { login_name, password } });
    if (res.status !== 200) throw new Error(`login ${login_name}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.headers['Set-Cookie'].split(';')[0];
  };
  const report = (label, res) => {
    console.log(`\n== ${label} -> HTTP ${res.status} :: ${store.counts.total} store calls ${JSON.stringify(store.counts.byMethod)}`);
    for (const line of store.counts.log) console.log(`   ${line}`);
  };

  // ---- Scenario setup (not measured) ----
  const ava = await login('ava', 'demo-server');
  const mgr = await login('manager', 'demo-manager');
  async function makeParty() {
    const res = await call('POST', '/parties', {
      cookie: ava,
      body: {
        table_id: 'tbl-2', meal_period: 'lunch',
        seats: [{ seat_number: 1, resident_id: 'res-ruth' }, { seat_number: 2, guest_label: 'Guest' }],
      },
    });
    if (res.status !== 201) throw new Error(`party: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  }
  const sendBody = (party) => ({
    party_id: party.id,
    items: [
      { seat_id: party.seats[0].id, menu_item_id: 'mi-garden-salad', quantity: 1 },
      { seat_id: party.seats[1].id, menu_item_id: 'mi-lemonade', quantity: 1 },
    ],
  });
  const party1 = await makeParty();
  const first = await call('POST', '/orders', { cookie: ava, body: sendBody(party1) });
  if (first.status !== 201) throw new Error(`setup send: ${first.status} ${JSON.stringify(first.body)}`);
  const party2 = await makeParty();

  // ---- Measured routes ----
  store.reset();
  const send = await call('POST', '/orders', { cookie: ava, body: sendBody(party2) });
  report('POST /orders (full send, 2 items, 1 resident seat + 1 guest seat)', send);

  store.reset();
  const floor = await call('GET', '/orders?scope=floor', { cookie: ava });
  report('GET /orders?scope=floor (2 orders today)', floor);

  store.reset();
  const me = await call('GET', '/me', { cookie: ava });
  report('GET /me', me);

  store.reset();
  const loginRes = await call('POST', '/login', { body: { login_name: 'ava', password: 'demo-server' } });
  report('POST /login (success, no cookie carried)', loginRes);

  // Wave 16: the rest of the sign-in family — the failure and
  // identifier variants a latency investigation has to account for,
  // not just the happy path.
  store.reset();
  const ghost = await call('POST', '/login', { body: { login_name: 'no-such-user', password: 'whatever-1' } });
  report('POST /login (nonexistent user -> 401)', ghost);

  store.reset();
  const wrong = await call('POST', '/login', { body: { login_name: 'ben', password: 'not-the-password' } });
  report('POST /login (wrong password -> 401; failure recorded + audited)', wrong);

  store.reset();
  const byEmail = await call('POST', '/login', { body: { login_name: 'ava@example.invalid', password: 'demo-server' } });
  report('POST /login (email identifier -> 200)', byEmail);

  store.reset();
  const dash = await call('GET', '/reports/dashboard', { cookie: mgr });
  report('GET /reports/dashboard (2 orders today)', dash);
}

main().catch((e) => { console.error(e); process.exit(1); });
