'use strict';
const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../lib/app');
const { createMemoryStore } = require('../lib/store-memory');
const { buildSeed } = require('../lib/seed');
const auth = require('../lib/auth');
const dietary = require('../lib/dietary');
const orders = require('../lib/orders');

let app;
before(() => { app = createApp(createMemoryStore(buildSeed())); });

async function call(method, path, { cookie, body } = {}) {
  const res = await app.handle({ method, url: `http://x/api${path}`, headers: cookie ? { cookie } : {}, body: body || {} });
  return res;
}
async function login(login_name, password) {
  const res = await call('POST', '/login', { body: { login_name, password } });
  assert.equal(res.status, 200, `login ${login_name} should succeed: ${JSON.stringify(res.body)}`);
  return res.headers['Set-Cookie'].split(';')[0];
}

// ---------- Unit: dietary hard stops ----------
describe('dietary.evaluateItem', () => {
  const settings = { alcohol_enabled: true };
  test('allergen conflict blocks', () => {
    const r = dietary.evaluateItem({ allergies: ['peanuts'], diet_type: 'regular', texture: 'regular' }, { name: 'Peanut Noodle Bowl', allergen_tags: ['peanuts'], nutrition_flags: [], texture: 'regular', category: 'entrée' }, settings);
    assert.equal(r.blocked, true);
    assert.equal(r.conflicts[0].type, 'allergen');
  });
  test('diabetic diet blocks high-sugar item', () => {
    const r = dietary.evaluateItem({ allergies: [], diet_type: 'diabetic', texture: 'regular' }, { name: 'Pancakes', allergen_tags: [], nutrition_flags: ['high-sugar'], texture: 'regular', category: 'entrée' }, settings);
    assert.equal(r.blocked, true);
    assert.equal(r.conflicts[0].type, 'diet');
  });
  test('texture: pureed resident blocked from regular-texture item', () => {
    const r = dietary.evaluateItem({ allergies: [], diet_type: 'regular', texture: 'pureed' }, { name: 'Toast', allergen_tags: [], nutrition_flags: [], texture: 'regular', category: 'side' }, settings);
    assert.equal(r.blocked, true);
    assert.equal(r.conflicts[0].type, 'texture');
  });
  test('texture: pureed item allowed for regular resident', () => {
    const r = dietary.evaluateItem({ allergies: [], diet_type: 'regular', texture: 'regular' }, { name: 'Oatmeal', allergen_tags: [], nutrition_flags: [], texture: 'pureed', category: 'entrée' }, settings);
    assert.equal(r.blocked, false);
  });
  test('alcohol blocked when facility policy disables it', () => {
    const r = dietary.evaluateItem({ allergies: [], diet_type: 'regular', texture: 'regular', alcohol_allowed: true }, { name: 'Wine', allergen_tags: [], nutrition_flags: [], texture: 'regular', category: 'alcohol' }, { alcohol_enabled: false });
    assert.equal(r.blocked, true);
    assert.equal(r.conflicts[0].type, 'facility-policy');
  });
  test('alcohol blocked for flagged resident even when facility allows', () => {
    const r = dietary.evaluateItem({ allergies: [], diet_type: 'regular', texture: 'regular', alcohol_allowed: false }, { name: 'Wine', allergen_tags: [], nutrition_flags: [], texture: 'regular', category: 'alcohol' }, settings);
    assert.equal(r.blocked, true);
    assert.equal(r.conflicts[0].type, 'alcohol-restricted');
  });
  test('clean item passes', () => {
    const r = dietary.evaluateItem({ allergies: ['dairy'], diet_type: 'regular', texture: 'regular' }, { name: 'Garden Salad', allergen_tags: [], nutrition_flags: [], texture: 'regular', category: 'entrée' }, settings);
    assert.equal(r.blocked, false);
  });
});

// ---------- Unit: auth ----------
describe('auth', () => {
  test('scrypt hash verifies and rejects wrong password', () => {
    const h = auth.hashPassword('correct horse');
    assert.ok(auth.verifyPassword('correct horse', h));
    assert.equal(auth.verifyPassword('wrong', h), false);
    assert.ok(!h.includes('correct horse'));
  });
  test('lockout patch locks on the 5th failure for 15 minutes', () => {
    let acct = { failed_attempts: 3, locked_until: null };
    acct = { ...acct, ...auth.recordFailure(acct) };
    assert.equal(acct.locked_until, null);
    acct = { ...acct, ...auth.recordFailure(acct) };
    assert.ok(acct.locked_until);
    assert.ok(auth.isLocked(acct));
    const mins = (new Date(acct.locked_until) - Date.now()) / 60000;
    assert.ok(mins > 14 && mins <= 15.1);
  });
});

// ---------- Unit: order flow + parties ----------
describe('orders rules', () => {
  const kitchen = { id: 'k1', role: 'kitchen' };
  const server = { id: 's1', role: 'server' };
  const manager = { id: 'm1', role: 'manager' };
  test('valid transitions by role', () => {
    assert.equal(orders.canTransition({ status: 'sent', server_id: 's1' }, 'preparing', kitchen).ok, true);
    assert.equal(orders.canTransition({ status: 'sent', server_id: 's1' }, 'preparing', server).ok, false);
    assert.equal(orders.canTransition({ status: 'preparing', server_id: 's1' }, 'ready', kitchen).ok, true);
    assert.equal(orders.canTransition({ status: 'ready', server_id: 's1' }, 'served', server).ok, true);
    assert.equal(orders.canTransition({ status: 'ready', server_id: 's1' }, 'served', { id: 's2', role: 'server' }).ok, false);
    assert.equal(orders.canTransition({ status: 'sent', server_id: 's1' }, 'served', manager).ok, false);
    assert.equal(orders.canTransition({ status: 'served', server_id: 's1' }, 'preparing', kitchen).ok, false);
  });
  test('recall reopens ready/served for kitchen only', () => {
    assert.deepEqual(orders.canRecall({ status: 'ready' }, kitchen), { ok: true, to: 'preparing' });
    assert.equal(orders.canRecall({ status: 'sent' }, kitchen).ok, false);
    assert.equal(orders.canRecall({ status: 'ready' }, server).ok, false);
  });
  test('party seat validation', () => {
    assert.equal(orders.validatePartySeats([{ seat_number: 1, resident_id: 'r1' }]).length, 0);
    assert.equal(orders.validatePartySeats([{ seat_number: 1, guest_label: 'Guest — son' }]).length, 0);
    assert.ok(orders.validatePartySeats([]).length > 0);
    assert.ok(orders.validatePartySeats([{ seat_number: 1, resident_id: 'r1' }, { seat_number: 1, resident_id: 'r2' }]).length > 0);
    assert.ok(orders.validatePartySeats([{ seat_number: 3 }]).length > 0);
    assert.ok(orders.validatePartySeats([{ seat_number: 0, resident_id: 'r1' }]).length > 0);
    assert.ok(orders.validatePartySeats([{ seat_number: 1.5, resident_id: 'r1' }]).length > 0);
    // No cap: party tables run from five seats upward without a maximum.
    const thirteen = Array.from({ length: 13 }, (_, i) => ({ seat_number: i + 1, resident_id: 'r' }));
    assert.equal(orders.validatePartySeats(thirteen).length, 0);
    const twentyFive = Array.from({ length: 25 }, (_, i) => ({ seat_number: i + 1, resident_id: 'r' }));
    assert.equal(orders.validatePartySeats(twentyFive).length, 0);
  });
  test('age bands escalate', () => {
    const now = new Date();
    assert.equal(orders.ageBand(new Date(now - 5 * 60000).toISOString(), now), 'fresh');
    assert.equal(orders.ageBand(new Date(now - 15 * 60000).toISOString(), now), 'aging');
    assert.equal(orders.ageBand(new Date(now - 25 * 60000).toISOString(), now), 'late');
  });
});

// ---------- API integration ----------
describe('api', () => {
  test('unauthenticated requests are rejected', async () => {
    const res = await call('GET', '/residents');
    assert.equal(res.status, 401);
  });
  test('lockout: 5 bad logins lock the account', async () => {
    for (let i = 0; i < 5; i++) await call('POST', '/login', { body: { login_name: 'ben', password: 'nope' } });
    const res = await call('POST', '/login', { body: { login_name: 'ben', password: 'demo-server' } });
    assert.equal(res.status, 423);
  });
  test('role permissions: server cannot manage residents or staff', async () => {
    const ava = await login('ava', 'demo-server');
    assert.equal((await call('POST', '/residents', { cookie: ava, body: { first_name: 'X', last_name: 'Y', apartment_number: '999' } })).status, 403);
    assert.equal((await call('GET', '/staff', { cookie: ava })).status, 403);
    assert.equal((await call('GET', '/reports/summary', { cookie: ava })).status, 403);
  });
  test('role permissions: kitchen cannot create orders or parties', async () => {
    const kitchen = await login('kitchen', 'demo-kitchen');
    assert.equal((await call('POST', '/parties', { cookie: kitchen, body: { table_id: 'tbl-1', meal_period: 'lunch', seats: [{ seat_number: 1, resident_id: 'res-ruth' }] } })).status, 403);
  });
  test('resident lookup by apartment number and by last name', async () => {
    const ava = await login('ava', 'demo-server');
    const byApt = await call('GET', '/residents?q=204', { cookie: ava });
    assert.equal(byApt.body.length, 1);
    assert.equal(byApt.body[0].last_name, 'Ellis');
    const byName = await call('GET', '/residents?q=alvarez', { cookie: ava });
    assert.equal(byName.body.length, 1);
    assert.equal(byName.body[0].apartment_number, '218');
  });
  test('seeded celebration flag: Margaret has a birthday today (demo)', async () => {
    const ava = await login('ava', 'demo-server');
    const res = await call('GET', '/residents/res-margaret', { cookie: ava });
    assert.equal(res.body.celebration.birthday_today, true);
  });

  async function buildParty(cookie, seats, period = 'lunch') {
    const res = await call('POST', '/parties', { cookie, body: { table_id: 'tbl-2', meal_period: period, seats } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body;
  }

  test('party of six seat-by-seat incl. a guest seat; send; kitchen flow; served', async () => {
    const ava = await login('ava', 'demo-server');
    const kitchen = await login('kitchen', 'demo-kitchen');
    const party = await buildParty(ava, [
      { seat_number: 1, resident_id: 'res-ruth' },
      { seat_number: 2, resident_id: 'res-george' },
      { seat_number: 3, resident_id: 'res-evelyn' },
      { seat_number: 4, resident_id: 'res-frank' },
      { seat_number: 5, resident_id: 'res-beatrice' },
      { seat_number: 6, guest_label: 'Guest — Mrs. Lane’s daughter' },
    ]);
    assert.equal(party.seats.length, 6);
    const seat = (n) => party.seats.find((s) => s.seat_number === n);
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.id, items: [
      { seat_id: seat(1).id, menu_item_id: 'mi-garden-salad' },
      { seat_id: seat(6).id, menu_item_id: 'mi-grilled-chicken' },
    ] } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    assert.equal(order.body.status, 'sent');
    // server cannot advance to preparing
    assert.equal((await call('POST', `/orders/${order.body.id}/status`, { cookie: ava, body: { to: 'preparing' } })).status, 403);
    // kitchen advances
    assert.equal((await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'preparing' } })).status, 200);
    assert.equal((await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'ready' } })).status, 200);
    // owning server marks served
    const served = await call('POST', `/orders/${order.body.id}/status`, { cookie: ava, body: { to: 'served' } });
    assert.equal(served.status, 200);
    assert.equal(served.body.status, 'served');
    // kitchen load reflects completion
    const load = await call('GET', '/kitchen/load', { cookie: kitchen });
    assert.equal(load.body.completed_today >= 1, true);
  });

  test('party table of 20 seats (residents + guests) flows through send and kitchen', async () => {
    const ava = await login('ava', 'demo-server');
    const kitchen = await login('kitchen', 'demo-kitchen');
    const residentIds = ['res-margaret', 'res-harold', 'res-dorothy', 'res-walter', 'res-ruth', 'res-george', 'res-evelyn', 'res-frank', 'res-beatrice'];
    const seats = residentIds.map((id, i) => ({ seat_number: i + 1, resident_id: id }));
    for (let n = 10; n <= 20; n++) seats.push({ seat_number: n, guest_label: `Guest — party visitor ${n - 9}` });
    const party = await buildParty(ava, seats);
    assert.equal(party.seats.length, 20);
    const seat = (n) => party.seats.find((s) => s.seat_number === n);
    assert.equal(seat(20).guest_label, 'Guest — party visitor 11');
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.id, items: [
      { seat_id: seat(5).id, menu_item_id: 'mi-garden-salad' },
      { seat_id: seat(20).id, menu_item_id: 'mi-grilled-chicken' },
    ] } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    assert.equal(order.body.status, 'sent');
    assert.equal((await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'preparing' } })).status, 200);
    assert.equal((await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'ready' } })).status, 200);
    const served = await call('POST', `/orders/${order.body.id}/status`, { cookie: ava, body: { to: 'served' } });
    assert.equal(served.status, 200);
    assert.equal(served.body.status, 'served');
  });

  test('HARD STOP: peanut item for allergic resident is refused (422)', async () => {
    const ava = await login('ava', 'demo-server');
    const party = await buildParty(ava, [{ seat_number: 1, resident_id: 'res-margaret' }]);
    const res = await call('POST', '/orders', { cookie: ava, body: { party_id: party.id, items: [{ seat_id: party.seats[0].id, menu_item_id: 'mi-peanut-noodles' }] } });
    assert.equal(res.status, 422);
    assert.equal(res.body.blocked[0].conflicts[0].type, 'allergen');
  });

  test('manager override sends the blocked item and writes an audit row', async () => {
    const ava = await login('ava', 'demo-server');
    const mgr = await login('manager', 'demo-manager');
    const party = await buildParty(ava, [{ seat_number: 1, resident_id: 'res-walter' }]);
    const body = { party_id: party.id, items: [{ seat_id: party.seats[0].id, menu_item_id: 'mi-shrimp' }] };
    assert.equal((await call('POST', '/orders', { cookie: ava, body })).status, 422); // shellfish allergy
    // Phase 2 (RD-151): an override now also requires a typed reason.
    const ok = await call('POST', '/orders', { cookie: ava, body: { ...body, override: { login_name: 'manager', password: 'demo-manager', reason: 'Family confirmed the dish was prepared shellfish-free for this service.' } } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.items[0].dietary_override, true);
    const audit = await call('GET', '/audit', { cookie: mgr });
    assert.ok(audit.body.some((a) => a.action === 'dietary_override'));
    // a wrong manager password does not override
    const party2 = await buildParty(ava, [{ seat_number: 1, resident_id: 'res-walter' }], 'dinner');
    const bad = await call('POST', '/orders', { cookie: ava, body: { party_id: party2.id, items: [{ seat_id: party2.seats[0].id, menu_item_id: 'mi-shrimp' }], override: { login_name: 'manager', password: 'wrong' } } });
    assert.equal(bad.status, 422);
  });

  test('alcohol hard stop for a flagged resident (Frank, dinner)', async () => {
    const ben = await login('ben', 'demo-server').catch(() => null);
    // ben may be locked in an earlier test run order; use ava instead
    const ava = await login('ava', 'demo-server');
    const party = await buildParty(ava, [{ seat_number: 1, resident_id: 'res-frank' }], 'dinner');
    const res = await call('POST', '/orders', { cookie: ava, body: { party_id: party.id, items: [{ seat_id: party.seats[0].id, menu_item_id: 'mi-house-wine' }] } });
    assert.equal(res.status, 422);
    assert.equal(res.body.blocked[0].conflicts[0].type, 'alcohol-restricted');
  });

  test("86'd item cannot be sent; kitchen can work the 86 board", async () => {
    const mgr = await login('manager', 'demo-manager');
    const kitchen = await login('kitchen', 'demo-kitchen');
    const ava = await login('ava', 'demo-server');
    assert.equal((await call('PATCH', '/menu/mi-lemonade', { cookie: kitchen, body: { is_86d: true } })).status, 200);
    const party = await buildParty(ava, [{ seat_number: 1, resident_id: 'res-ruth' }]);
    const res = await call('POST', '/orders', { cookie: ava, body: { party_id: party.id, items: [{ seat_id: party.seats[0].id, menu_item_id: 'mi-lemonade' }] } });
    assert.equal(res.status, 409);
    assert.equal((await call('PATCH', '/menu/mi-lemonade', { cookie: mgr, body: { is_86d: false } })).status, 200);
  });

  test('recall: kitchen reopens a ready ticket', async () => {
    const ava = await login('ava', 'demo-server');
    const kitchen = await login('kitchen', 'demo-kitchen');
    const party = await buildParty(ava, [{ seat_number: 1, resident_id: 'res-samuel' }]);
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.id, items: [{ seat_id: party.seats[0].id, menu_item_id: 'mi-garden-salad' }] } });
    await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'preparing' } });
    await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'ready' } });
    const recalled = await call('POST', `/orders/${order.body.id}/recall`, { cookie: kitchen });
    assert.equal(recalled.status, 200);
    assert.equal(recalled.body.status, 'preparing');
  });

  test('reports: totals, overrides, and missed-meal list', async () => {
    const mgr = await login('manager', 'demo-manager');
    // Phase 1 (RD-140) deliberate behavior change: a meal is flagged
    // missed only after that meal's cutoff in facility time. This
    // test therefore first moves dinner's cutoff to just after
    // midnight UTC, so the check is due whenever the suite runs.
    const patched = await call('PATCH', '/settings', { cookie: mgr, body: { timezone: 'UTC', meal_hours: { dinner: { start: '00:00', cutoff: '00:01' } } } });
    assert.equal(patched.status, 200);
    const rep = await call('GET', '/reports/summary?meal_period=dinner', { cookie: mgr });
    assert.equal(rep.status, 200);
    assert.ok(rep.body.total_orders >= 3);
    assert.ok(rep.body.dietary_overrides.length >= 1);
    assert.ok(Array.isArray(rep.body.missed_meals));
    assert.equal(rep.body.missed_meal_check.cutoff_passed, true);
    // Margaret had no dinner order in these tests, so she must be flagged.
    assert.ok(rep.body.missed_meals.some((m) => m.id === 'res-margaret'));
  });

  test('favorites and quick-repeat data are available per resident', async () => {
    const ava = await login('ava', 'demo-server');
    const margaret = await call('GET', '/residents/res-margaret', { cookie: ava });
    assert.ok(margaret.body.favorites.length >= 2);
    const last = await call('GET', '/residents/res-ruth/last-order', { cookie: ava });
    assert.ok(last.body.items.length >= 1);
  });

  test('setup endpoint refuses once staff exist', async () => {
    const res = await call('POST', '/setup', { body: { full_name: 'X', login_name: 'x', password: 'y' } });
    assert.equal(res.status, 403);
  });

  test('session revocation: logout kills the session', async () => {
    const ava = await login('ava', 'demo-server');
    await call('POST', '/logout', { cookie: ava });
    assert.equal((await call('GET', '/me', { cookie: ava })).status, 401);
  });
});

// ---------- First-run setup on a fresh (empty) deployment ----------
describe('first-run setup', () => {
  const fresh = createApp(createMemoryStore());
  const fcall = async (method, path, { cookie, body } = {}) =>
    fresh.handle({ method, url: `http://x/api${path}`, headers: cookie ? { cookie } : {}, body: body || {} });

  test('setup/state is false and leaks nothing on an empty store', async () => {
    const res = await fcall('GET', '/setup/state');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { setup_complete: false });
  });

  test('setup creates the first manager, state flips true, second setup is refused', async () => {
    const created = await fcall('POST', '/setup', { body: { full_name: 'First Manager', login_name: 'Boss', email: 'boss@example.invalid', password: 's3cret-pw' } });
    assert.equal(created.status, 201);
    assert.equal(created.body.role, 'manager');

    const after = await fcall('GET', '/setup/state');
    assert.deepEqual(after.body, { setup_complete: true });

    const again = await fcall('POST', '/setup', { body: { full_name: 'Second', login_name: 'second', password: 'whatever1' } });
    assert.equal(again.status, 403);

    // The created manager can actually sign in (login name is lowercased).
    const loginRes = await fcall('POST', '/login', { body: { login_name: 'boss', password: 's3cret-pw' } });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.role, 'manager');
  });

  test('setup/state is true on the seeded store', async () => {
    const res = await call('GET', '/setup/state');
    assert.deepEqual(res.body, { setup_complete: true });
  });
});

// ---------- Staff password management (manager-only PATCH /staff/:id) ----------
describe('staff password management', () => {
  test('manager sets a new password: old password fails, new password works, audit row written', async () => {
    const mgr = await login('manager', 'demo-manager');
    const created = await call('POST', '/staff', { cookie: mgr, body: { full_name: 'Pat Password', login_name: 'patpw', password: 'first-pass', role: 'server' } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.id;

    const patched = await call('PATCH', `/staff/${id}`, { cookie: mgr, body: { password: 'second-pass' } });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(patched.body.password_hash, undefined); // hash never leaves the API

    const oldLogin = await call('POST', '/login', { body: { login_name: 'patpw', password: 'first-pass' } });
    assert.equal(oldLogin.status, 401);
    await login('patpw', 'second-pass');

    const audit = await call('GET', '/audit', { cookie: mgr });
    assert.ok(audit.body.some((a) => a.action === 'staff_update' && a.entity_id === id));
  });

  test('a server cannot change any password, not even their own (403)', async () => {
    const ava = await login('ava', 'demo-server');
    const res = await call('PATCH', '/staff/staff-ava', { cookie: ava, body: { password: 'hacked-pass' } });
    assert.equal(res.status, 403);
    await login('ava', 'demo-server'); // unchanged
  });

  test('setting a new password unlocks a locked account', async () => {
    const mgr = await login('manager', 'demo-manager');
    const created = await call('POST', '/staff', { cookie: mgr, body: { full_name: 'Lou Locked', login_name: 'loulock', password: 'lock-pass', role: 'server' } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.id;

    for (let i = 0; i < 5; i++) await call('POST', '/login', { body: { login_name: 'loulock', password: 'wrong' } });
    const locked = await call('POST', '/login', { body: { login_name: 'loulock', password: 'lock-pass' } });
    assert.equal(locked.status, 423); // even the right password is refused while locked

    const patched = await call('PATCH', `/staff/${id}`, { cookie: mgr, body: { password: 'fresh-pass' } });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(patched.body.failed_attempts, 0);
    assert.equal(patched.body.locked_until, null);
    await login('loulock', 'fresh-pass'); // unlocked, new password works
  });
});

// ---------- Unit: meal plans, coursing, split checks, in-room flow ----------
const plansLib = require('../lib/plans');
describe('waves 2-6 units', () => {
  test('plan cost: credits use price, meals/points use plan_cost_units', () => {
    const item = { price_cents: 850, plan_cost_units: 1 };
    assert.equal(plansLib.itemPlanCost(item, { plan_type: 'credits' }), 850);
    assert.equal(plansLib.itemPlanCost(item, { plan_type: 'meals' }), 1);
    assert.equal(plansLib.itemPlanCost(item, { plan_type: 'points' }), 1);
    assert.equal(plansLib.formatBalance({ balance: 42500 }, { plan_type: 'credits' }), '$425.00');
    assert.equal(plansLib.formatBalance({ balance: 41 }, { plan_type: 'meals' }), '41 meals');
  });
  test('coursing: course 1 fires on send, later courses start held', () => {
    assert.equal(orders.initialCourseStatus(1), 'fired');
    assert.equal(orders.initialCourseStatus(2), 'held');
    assert.equal(orders.initialCourseStatus(undefined), 'fired');
  });
  test('split checks: resident seats group per resident, guest seats are separate', () => {
    const seats = [
      { id: 's1', seat_number: 1, resident_id: 'r1', guest_label: null },
      { id: 's2', seat_number: 2, resident_id: 'r1', guest_label: null },
      { id: 's3', seat_number: 3, resident_id: null, guest_label: 'Guest — son' },
    ];
    const items = [
      { id: 'i1', seat_id: 's1', price_cents: 1000, quantity: 1, resident_name: 'Resident One' },
      { id: 'i2', seat_id: 's2', price_cents: 500, quantity: 2, resident_name: 'Resident One' },
      { id: 'i3', seat_id: 's3', price_cents: 1200, quantity: 1, resident_name: null },
    ];
    const checks = orders.splitChecks({}, items, seats);
    assert.equal(checks.length, 2);
    const res = checks.find((c) => c.kind === 'resident');
    const guest = checks.find((c) => c.kind === 'guest');
    assert.equal(res.total_cents, 2000);
    assert.equal(guest.total_cents, 1200);
    assert.equal(guest.check_key, 'seat:s3');
  });
  test('in-room delivery flow replaces served for in-room orders only', () => {
    const server = { id: 's1', role: 'server' };
    const inRoom = { status: 'ready', server_id: 's1', order_type: 'in_room' };
    assert.equal(orders.canTransition(inRoom, 'served', server).ok, false);
    assert.equal(orders.canTransition(inRoom, 'out_for_delivery', server).ok, true);
    assert.equal(orders.canTransition({ ...inRoom, status: 'out_for_delivery' }, 'delivered', server).ok, true);
    assert.equal(orders.canTransition({ ...inRoom, status: 'out_for_delivery' }, 'delivered', { id: 's2', role: 'server' }).ok, false);
    const dineIn = { status: 'ready', server_id: 's1', order_type: 'dine_in' };
    assert.equal(orders.canTransition(dineIn, 'out_for_delivery', server).ok, false);
    assert.equal(orders.canTransition(dineIn, 'served', server).ok, true);
  });
});

// ---------- API: Waves 2–6 ----------
describe('api waves 2-6', () => {
  async function buildParty(cookie, seats, period = 'lunch', tableId = 'tbl-2') {
    const res = await call('POST', '/parties', { cookie, body: { table_id: tableId, meal_period: period, seats } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body;
  }
  async function accountFor(cookie, residentId) {
    const res = await call('GET', '/plans/accounts', { cookie });
    assert.equal(res.status, 200);
    return res.body.find((a) => a.resident_id === residentId);
  }

  test('family menu is public and menu-only; residents stay behind login', async () => {
    const pub = await call('GET', '/public/menu');
    assert.equal(pub.status, 200);
    assert.ok(pub.body.items.some((i) => i.name === 'Baked Salmon'));
    assert.equal(pub.body.residents, undefined);
    assert.equal((await call('GET', '/residents')).status, 401);
  });

  test('Wave 2: plans are manager-only; resident bundle shows the balance', async () => {
    const ava = await login('ava', 'demo-server');
    const mgr = await login('manager', 'demo-manager');
    assert.equal((await call('GET', '/plans', { cookie: ava })).status, 403);
    const list = await call('GET', '/plans', { cookie: mgr });
    assert.equal(list.body.length, 3);
    const margaret = await call('GET', '/residents/res-margaret', { cookie: ava });
    assert.equal(margaret.body.plan.plan_name, 'Full Board Credits (Demo)');
    assert.equal(margaret.body.plan.balance_display, '$425.00');
  });

  test('Wave 2: a credits order deducts the balance and writes a ledger row', async () => {
    const ava = await login('ava', 'demo-server');
    const mgr = await login('manager', 'demo-manager');
    const party = await buildParty(ava, [{ seat_number: 1, resident_id: 'res-margaret' }], 'breakfast');
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.id, items: [{ seat_id: party.seats[0].id, menu_item_id: 'mi-eggs' }] } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    assert.equal(order.body.items[0].plan_charge_units, 850);
    const acct = await accountFor(mgr, 'res-margaret');
    assert.equal(acct.balance, 42500 - 850);
    const txns = await call('GET', '/plans/transactions?resident_id=res-margaret', { cookie: mgr });
    assert.ok(txns.body.some((t) => t.kind === 'charge' && t.amount_units === 850 && t.order_id === order.body.id));
  });

  test('Wave 2: a plan-ineligible item (alcohol) is a hard stop; manager override sends it', async () => {
    const ava = await login('ava', 'demo-server');
    const party = await buildParty(ava, [{ seat_number: 1, resident_id: 'res-margaret' }], 'dinner');
    const body = { party_id: party.id, items: [{ seat_id: party.seats[0].id, menu_item_id: 'mi-house-wine' }] };
    const blocked = await call('POST', '/orders', { cookie: ava, body });
    assert.equal(blocked.status, 422);
    assert.equal(blocked.body.blocked[0].conflicts[0].type, 'plan-ineligible');
    // Phase 2 (RD-151): an override now also requires a typed reason.
    const ok = await call('POST', '/orders', { cookie: ava, body: { ...body, override: { login_name: 'manager', password: 'demo-manager', reason: 'Resident asked for the wine with family present; plan settled at the desk.' } } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
  });

  test('Wave 2: a block-policy plan stops an overage order (422), then a small order deducts meals', async () => {
    const ava = await login('ava', 'demo-server');
    const mgr = await login('manager', 'demo-manager');
    // Harold: meals plan, balance 41, policy block. 42 oatmeals cost 42 units.
    const big = await buildParty(ava, [{ seat_number: 1, resident_id: 'res-harold' }], 'breakfast');
    const blocked = await call('POST', '/orders', { cookie: ava, body: { party_id: big.id, items: [{ seat_id: big.seats[0].id, menu_item_id: 'mi-oatmeal', quantity: 42 }] } });
    assert.equal(blocked.status, 422);
    assert.equal(blocked.body.blocked[0].conflicts[0].type, 'plan-balance');
    const small = await buildParty(ava, [{ seat_number: 1, resident_id: 'res-harold' }], 'breakfast');
    const ok = await call('POST', '/orders', { cookie: ava, body: { party_id: small.id, items: [{ seat_id: small.seats[0].id, menu_item_id: 'mi-oatmeal' }] } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const acct = await accountFor(mgr, 'res-harold');
    assert.equal(acct.balance, 40);
    // Manager adjustment restores a meal and leaves a ledger row.
    const adj = await call('POST', '/plans/accounts/res-harold/adjust', { cookie: mgr, body: { amount_units: 1, note: 'Goodwill meal' } });
    assert.equal(adj.status, 200);
    assert.equal(adj.body.balance, 41);
  });

  test('Wave 2: cancelling an order refunds its plan charge exactly once', async () => {
    const ava = await login('ava', 'demo-server');
    const mgr = await login('manager', 'demo-manager');
    const before = (await accountFor(mgr, 'res-ruth')).balance;
    const party = await buildParty(ava, [{ seat_number: 1, resident_id: 'res-ruth' }]);
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.id, items: [{ seat_id: party.seats[0].id, menu_item_id: 'mi-garden-salad' }] } });
    assert.equal(order.status, 201);
    assert.equal((await accountFor(mgr, 'res-ruth')).balance, before - 1); // 1 point entrée
    assert.equal((await call('POST', `/orders/${order.body.id}/status`, { cookie: mgr, body: { to: 'cancelled' } })).status, 200);
    assert.equal((await accountFor(mgr, 'res-ruth')).balance, before);
    const txns = await call('GET', '/plans/transactions?resident_id=res-ruth', { cookie: mgr });
    assert.equal(txns.body.filter((t) => t.kind === 'refund' && t.order_id === order.body.id).length, 1);
  });

  test('Wave 3: pre-order lifecycle — create, submit, review, adjust, approve, release to kitchen', async () => {
    const ava = await login('ava', 'demo-server');
    const mgr = await login('manager', 'demo-manager');
    const kitchen = await login('kitchen', 'demo-kitchen');
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const created = await call('POST', '/preorders', { cookie: ava, body: { resident_id: 'res-dorothy', service_date: tomorrow, meal_period: 'breakfast', items: [{ menu_item_id: 'mi-oatmeal' }] } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.status, 'open');
    const id = created.body.id;
    assert.equal((await call('POST', `/preorders/${id}/submit`, { cookie: ava })).status, 200);
    // a server cannot review
    assert.equal((await call('POST', `/preorders/${id}/review`, { cookie: ava, body: { decision: 'approved' } })).status, 403);
    const adj = await call('POST', `/preorders/${id}/review`, { cookie: mgr, body: { decision: 'needs_adjustment', note: 'Add a beverage' } });
    assert.equal(adj.body.status, 'needs_adjustment');
    const edited = await call('PATCH', `/preorders/${id}`, { cookie: ava, body: { items: [{ menu_item_id: 'mi-oatmeal' }, { menu_item_id: 'mi-rice-pudding' }] } });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.items.length, 2);
    await call('POST', `/preorders/${id}/submit`, { cookie: ava });
    const approved = await call('POST', `/preorders/${id}/review`, { cookie: mgr, body: { decision: 'approved' } });
    assert.equal(approved.body.status, 'approved');
    const released = await call('POST', `/preorders/${id}/release`, { cookie: mgr });
    assert.equal(released.status, 201, JSON.stringify(released.body));
    assert.equal(released.body.status, 'sent');
    const after = await call('GET', '/preorders?status=released', { cookie: mgr });
    assert.ok(after.body.some((p) => p.id === id && p.released_order_id === released.body.id));
    const kds = await call('GET', '/orders?scope=kitchen', { cookie: kitchen });
    assert.ok(kds.body.some((o) => o.id === released.body.id));
  });

  test('Wave 3: pre-order hard stop and no-service marking', async () => {
    const ava = await login('ava', 'demo-server');
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const blocked = await call('POST', '/preorders', { cookie: ava, body: { resident_id: 'res-margaret', service_date: tomorrow, meal_period: 'lunch', items: [{ menu_item_id: 'mi-peanut-noodles' }] } });
    assert.equal(blocked.status, 422);
    assert.equal(blocked.body.blocked[0].conflicts[0].type, 'allergen');
    const created = await call('POST', '/preorders', { cookie: ava, body: { resident_id: 'res-ruth', service_date: tomorrow, meal_period: 'dinner', items: [{ menu_item_id: 'mi-veg-curry' }] } });
    assert.equal(created.status, 201);
    const ns = await call('POST', `/preorders/${created.body.id}/no-service`, { cookie: ava, body: { note: 'Resident is out with family' } });
    assert.equal(ns.body.status, 'no_service');
  });

  test('Wave 4: coursing holds course 2 until fired; split checks settle separately', async () => {
    const ava = await login('ava', 'demo-server');
    const kitchen = await login('kitchen', 'demo-kitchen');
    const party = await buildParty(ava, [
      { seat_number: 1, resident_id: 'res-ruth' },
      { seat_number: 2, guest_label: 'Guest — Mr. Alvarez’s son' },
    ], 'dinner');
    const seat = (n) => party.seats.find((s) => s.seat_number === n);
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.id, items: [
      { seat_id: seat(1).id, menu_item_id: 'mi-salmon', course: 1 },
      { seat_id: seat(1).id, menu_item_id: 'mi-choc-cake', course: 2 },
      { seat_id: seat(2).id, menu_item_id: 'mi-veg-curry', course: 1 },
    ] } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    const cake = order.body.items.find((i) => i.item_name === 'Chocolate Cake');
    const salmon = order.body.items.find((i) => i.item_name === 'Baked Salmon');
    assert.equal(cake.course_status, 'held');
    assert.equal(salmon.course_status, 'fired');
    // nutrition totals sum facility-entered values only; curry has none entered
    assert.equal(order.body.nutrition_totals.calories, 380 + 450);
    assert.equal(order.body.nutrition_complete, false);
    // server cannot fire a course; kitchen can
    assert.equal((await call('POST', `/orders/${order.body.id}/fire-course`, { cookie: ava, body: { course: 2 } })).status, 403);
    const fired = await call('POST', `/orders/${order.body.id}/fire-course`, { cookie: kitchen, body: { course: 2 } });
    assert.equal(fired.status, 200);
    assert.equal(fired.body.items.find((i) => i.item_name === 'Chocolate Cake').course_status, 'fired');
    // split checks
    const checks = await call('GET', `/orders/${order.body.id}/checks`, { cookie: ava });
    assert.equal(checks.status, 200);
    const resCheck = checks.body.checks.find((c) => c.kind === 'resident');
    const guestCheck = checks.body.checks.find((c) => c.kind === 'guest');
    assert.equal(resCheck.total_cents, 1650 + 550);
    assert.equal(guestCheck.total_cents, 1200);
    // a guest check cannot be charged to a resident plan
    assert.equal((await call('POST', `/orders/${order.body.id}/checks/settle`, { cookie: ava, body: { check_key: guestCheck.check_key, method: 'plan' } })).status, 400);
    const settled = await call('POST', `/orders/${order.body.id}/checks/settle`, { cookie: ava, body: { check_key: guestCheck.check_key, method: 'card' } });
    assert.equal(settled.status, 200);
    assert.equal(settled.body.status, 'settled');
    assert.equal((await call('POST', `/orders/${order.body.id}/checks/settle`, { cookie: ava, body: { check_key: guestCheck.check_key, method: 'card' } })).status, 409);
    const settledRes = await call('POST', `/orders/${order.body.id}/checks/settle`, { cookie: ava, body: { check_key: resCheck.check_key, method: 'plan' } });
    assert.equal(settledRes.status, 200);
  });

  test('Wave 5: self-ordering hard-stops with no override; in-room order uses the delivery flow', async () => {
    const kiosk = await login('kiosk', 'demo-kiosk');
    const mgr = await login('manager', 'demo-manager');
    const kitchen = await login('kitchen', 'demo-kitchen');
    // kiosk cannot use staff ordering routes
    assert.equal((await call('POST', '/parties', { cookie: kiosk, body: { table_id: 'tbl-1', meal_period: 'lunch', seats: [{ seat_number: 1, resident_id: 'res-ruth' }] } })).status, 403);
    // dietary hard stop applies, and an override attempt does not help
    const blocked = await call('POST', '/self-orders', { cookie: kiosk, body: { resident_id: 'res-margaret', meal_period: 'lunch', mode: 'kiosk', items: [{ menu_item_id: 'mi-peanut-noodles' }], override: { login_name: 'manager', password: 'demo-manager' } } });
    assert.equal(blocked.status, 422);
    // a clean kiosk order goes through
    const ok = await call('POST', '/self-orders', { cookie: kiosk, body: { resident_id: 'res-margaret', meal_period: 'breakfast', mode: 'kiosk', items: [{ menu_item_id: 'mi-eggs' }] } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.order_type, 'dine_in');
    // in-room order for Ruth: delivery flow, never "served"
    const room = await call('POST', '/self-orders', { cookie: kiosk, body: { resident_id: 'res-ruth', meal_period: 'lunch', mode: 'in_room', items: [{ menu_item_id: 'mi-garden-salad' }] } });
    assert.equal(room.status, 201, JSON.stringify(room.body));
    assert.equal(room.body.order_type, 'in_room');
    assert.equal(room.body.venue, 'in_room');
    await call('POST', `/orders/${room.body.id}/status`, { cookie: kitchen, body: { to: 'preparing' } });
    await call('POST', `/orders/${room.body.id}/status`, { cookie: kitchen, body: { to: 'ready' } });
    assert.equal((await call('POST', `/orders/${room.body.id}/status`, { cookie: mgr, body: { to: 'served' } })).status, 403);
    assert.equal((await call('POST', `/orders/${room.body.id}/status`, { cookie: mgr, body: { to: 'out_for_delivery' } })).status, 200);
    const delivered = await call('POST', `/orders/${room.body.id}/status`, { cookie: mgr, body: { to: 'delivered' } });
    assert.equal(delivered.status, 200);
    assert.equal(delivered.body.status, 'delivered');
  });

  test('B-05: resident photo needs manager role and recorded consent', async () => {
    const ava = await login('ava', 'demo-server');
    const mgr = await login('manager', 'demo-manager');
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    assert.equal((await call('PUT', '/residents/res-george/photo', { cookie: ava, body: { photo_data_url: png, consent_confirmed: true } })).status, 403);
    assert.equal((await call('PUT', '/residents/res-george/photo', { cookie: mgr, body: { photo_data_url: png } })).status, 400);
    assert.equal((await call('PUT', '/residents/res-george/photo', { cookie: mgr, body: { photo_data_url: 'data:text/html;base64,PGI+', consent_confirmed: true } })).status, 400);
    const ok = await call('PUT', '/residents/res-george/photo', { cookie: mgr, body: { photo_data_url: png, consent_confirmed: true } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.has_photo, true);
    assert.equal(ok.body.photo_data_url, png);
    const list = await call('GET', '/residents?q=patel', { cookie: ava });
    assert.equal(list.body[0].has_photo, true);
    assert.equal(list.body[0].photo_data_url, undefined);
    const removed = await call('PUT', '/residents/res-george/photo', { cookie: mgr, body: { photo_data_url: null } });
    assert.equal(removed.body.has_photo, false);
  });

  test('B-09: handover notes are written and read across roles', async () => {
    const ava = await login('ava', 'demo-server');
    const kitchen = await login('kitchen', 'demo-kitchen');
    assert.equal((await call('POST', '/handover', { cookie: ava, body: { note: '  ' } })).status, 400);
    const created = await call('POST', '/handover', { cookie: ava, body: { note: 'Table 4 needs the low-sodium menu printed large.', meal_period: 'dinner' } });
    assert.equal(created.status, 201);
    const rows = await call('GET', '/handover', { cookie: kitchen });
    assert.ok(rows.body.some((r) => r.note.includes('low-sodium menu') && r.author_name === 'Ava (Demo Server)'));
  });

  test('kitchen station and venue filters; manager creates a table in a venue', async () => {
    const kitchen = await login('kitchen', 'demo-kitchen');
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const desserts = await call('GET', '/orders?scope=kitchen&station=dessert', { cookie: kitchen });
    assert.equal(desserts.status, 200);
    assert.ok(desserts.body.length >= 1);
    assert.ok(desserts.body.every((o) => o.items.every((i) => i.station === 'dessert')));
    assert.equal((await call('POST', '/tables', { cookie: ava, body: { label: 'Nope', venue: 'bistro' } })).status, 403);
    const table = await call('POST', '/tables', { cookie: mgr, body: { label: 'Bistro Table 9', venue: 'bistro' } });
    assert.equal(table.status, 201);
    assert.equal(table.body.venue, 'bistro');
    const bistroTables = await call('GET', '/tables?venue=bistro', { cookie: ava });
    assert.ok(bistroTables.body.some((t) => t.label === 'Bistro Table 9'));
    assert.ok(bistroTables.body.every((t) => t.venue === 'bistro'));
  });

  test('Wave 6: CSV export carries charges; EHR status is honestly not connected', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    assert.equal((await call('GET', '/reports/export.csv', { cookie: ava })).status, 403);
    const csv = await call('GET', '/reports/export.csv', { cookie: mgr });
    assert.equal(csv.status, 200);
    assert.ok(String(csv.body).startsWith('date,order_id'));
    assert.ok(String(csv.body).includes('Baked Salmon'));
    assert.ok(String(csv.body).includes('plan_charge_units') || String(csv.body).includes('1650'));
    const integ = await call('GET', '/integrations', { cookie: mgr });
    assert.equal(integ.status, 200);
    const ehr = integ.body.integrations.find((i) => i.id === 'ehr_adt');
    assert.equal(ehr.status, 'not_connected');
    assert.ok(/requires a real facility partner/i.test(ehr.detail));
    assert.equal(integ.body.integrations.find((i) => i.id === 'billing_export').status, 'available');
  });

  test('Wave 2: assign and period reset restore the plan allowance', async () => {
    const mgr = await login('manager', 'demo-manager');
    const assign = await call('POST', '/plans/assign', { cookie: mgr, body: { resident_id: 'res-george', plan_id: 'plan-points', balance: 10 } });
    assert.equal(assign.status, 201);
    assert.equal((await accountFor(mgr, 'res-george')).balance, 10);
    const reset = await call('POST', '/plans/reset-period', { cookie: mgr, body: {} });
    assert.equal(reset.status, 200);
    assert.equal((await accountFor(mgr, 'res-george')).balance, 300);
    assert.equal((await accountFor(mgr, 'res-margaret')).balance, 90000);
  });

  test('menu create carries price, plan cost, and facility-entered nutrition', async () => {
    const mgr = await login('manager', 'demo-manager');
    const created = await call('POST', '/menu', { cookie: mgr, body: { name: 'Demo Soup', meal_period: 'lunch', category: 'starter', price_cents: 999, plan_cost_units: 1, nutrition: { calories: 100, sodium_mg: 200 } } });
    assert.equal(created.status, 201);
    assert.equal(created.body.price_cents, 999);
    assert.equal(created.body.nutrition.calories, 100);
  });
});

// ---------- Wave 7: features, login-attempt setting, dashboard, board ----------
const features = require('../lib/features');

describe('wave 7 units', () => {
  test('feature defaults: every module on, login attempts 5', () => {
    const s = features.normalizeSettings({ alcohol_enabled: true });
    assert.equal(s.login_attempts, 5);
    for (const f of features.FEATURES) assert.equal(s.features[f.id], true, f.id);
    // Wave 9: four more real modules registered (menu cycles,
    // production sheet, resident feedback, monthly statements).
    assert.equal(features.FEATURES.length, 13); // 12 through Wave 9 + security_center (Wave 15)
  });
  test('stored feature states and a valid threshold are honored', () => {
    const s = features.normalizeSettings({ features: { menu_board: false }, login_attempts: 3 });
    assert.equal(s.features.menu_board, false);
    assert.equal(s.features.voice_ordering, true);
    assert.equal(s.login_attempts, 3);
  });
  test('out-of-range login attempts fall back to the default', () => {
    assert.equal(features.normalizeSettings({ login_attempts: 2 }).login_attempts, 5);
    assert.equal(features.normalizeSettings({ login_attempts: 11 }).login_attempts, 5);
    assert.equal(features.normalizeSettings({ login_attempts: 'four' }).login_attempts, 5);
    assert.equal(features.normalizeSettings({ login_attempts: 10 }).login_attempts, 10);
  });
  test('recordFailure honors a configured threshold of 3', () => {
    let acct = { failed_attempts: 0, locked_until: null };
    acct = { ...acct, ...auth.recordFailure(acct, new Date(), 3) };
    acct = { ...acct, ...auth.recordFailure(acct, new Date(), 3) };
    assert.equal(acct.locked_until, null);
    acct = { ...acct, ...auth.recordFailure(acct, new Date(), 3) };
    assert.ok(acct.locked_until);
    assert.ok(auth.isLocked(acct));
  });
});

describe('api wave 7', () => {
  async function buildParty(cookie, seats, period = 'lunch', tableId = 'tbl-2') {
    const res = await call('POST', '/parties', { cookie, body: { table_id: tableId, meal_period: period, seats } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body;
  }
  async function setFeatures(mgr, patch) {
    const res = await call('PATCH', '/settings', { cookie: mgr, body: { features: patch } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  }

  test('Wave 7: settings expose login_attempts, lockout_minutes, and full feature state', async () => {
    const mgr = await login('manager', 'demo-manager');
    const s = await call('GET', '/settings', { cookie: mgr });
    assert.equal(s.status, 200);
    assert.equal(s.body.login_attempts, 5);
    assert.equal(s.body.lockout_minutes, 15);
    for (const f of features.FEATURES) assert.equal(s.body.features[f.id], true, f.id);
  });

  test('Wave 7: features board is manager-only and lists all real modules', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    assert.equal((await call('GET', '/features', { cookie: ava })).status, 403);
    const board = await call('GET', '/features', { cookie: mgr });
    assert.equal(board.status, 200);
    assert.equal(board.body.features.length, 13); // 8 Wave 7 modules + 4 Wave 9 modules + security_center (Wave 15)
    assert.deepEqual(board.body.features.map((f) => f.id).sort(), [...features.FEATURE_IDS].sort());
    assert.ok(board.body.features.every((f) => f.enabled === true));
    assert.ok(board.body.features.every((f) => ['server', 'interface'].includes(f.enforcement)));
  });

  test('Wave 7: feature PATCH refuses unknown modules and non-boolean values', async () => {
    const mgr = await login('manager', 'demo-manager');
    assert.equal((await call('PATCH', '/settings', { cookie: mgr, body: { features: { teleportation: true } } })).status, 400);
    assert.equal((await call('PATCH', '/settings', { cookie: mgr, body: { features: { menu_board: 'yes' } } })).status, 400);
  });

  test('Wave 7: login-attempt setting — 3 locks on the third failure, live without restart; restoring 5 unlocks the old behavior', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    // Only a manager can change it.
    assert.equal((await call('PATCH', '/settings', { cookie: ava, body: { login_attempts: 4 } })).status, 403);
    // Range is enforced.
    assert.equal((await call('PATCH', '/settings', { cookie: mgr, body: { login_attempts: 2 } })).status, 400);
    assert.equal((await call('PATCH', '/settings', { cookie: mgr, body: { login_attempts: 11 } })).status, 400);
    // Set the threshold to 3 and create a fresh account to try against.
    const set = await call('PATCH', '/settings', { cookie: mgr, body: { login_attempts: 3 } });
    assert.equal(set.status, 200);
    assert.equal(set.body.login_attempts, 3);
    const created = await call('POST', '/staff', { cookie: mgr, body: { full_name: 'Lock Test', login_name: 'locktest', password: 'lock-pass', role: 'server' } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal((await call('POST', '/login', { body: { login_name: 'locktest', password: 'nope' } })).status, 401);
    assert.equal((await call('POST', '/login', { body: { login_name: 'locktest', password: 'nope' } })).status, 401);
    // Third failure locks — under the old hardcoded rule this would still be a plain 401.
    assert.equal((await call('POST', '/login', { body: { login_name: 'locktest', password: 'nope' } })).status, 423);
    // And the correct password is refused while locked.
    assert.equal((await call('POST', '/login', { body: { login_name: 'locktest', password: 'lock-pass' } })).status, 423);
    // Restore the default; a second fresh account survives three failures.
    const back = await call('PATCH', '/settings', { cookie: mgr, body: { login_attempts: 5 } });
    assert.equal(back.body.login_attempts, 5);
    const created2 = await call('POST', '/staff', { cookie: mgr, body: { full_name: 'Lock Test Two', login_name: 'locktest2', password: 'lock-pass', role: 'server' } });
    assert.equal(created2.status, 201, JSON.stringify(created2.body));
    for (let i = 0; i < 3; i++) {
      assert.equal((await call('POST', '/login', { body: { login_name: 'locktest2', password: 'nope' } })).status, 401);
    }
    assert.equal((await call('POST', '/login', { body: { login_name: 'locktest2', password: 'lock-pass' } })).status, 200);
  });

  test('Wave 7: menu board is public and menu-only; turning the module off 404s its route', async () => {
    const mgr = await login('manager', 'demo-manager');
    const board = await call('GET', '/public/menu-board');
    assert.equal(board.status, 200);
    assert.ok(board.body.periods.lunch.some((i) => i.name === 'Grilled Chicken Sandwich'));
    const raw = JSON.stringify(board.body);
    assert.ok(!raw.includes('Margaret'), 'board must not carry resident data');
    assert.ok(!raw.includes('apartment_number'), 'board must not carry resident data');
    assert.ok(!raw.includes('resident'), 'board must not carry resident data');
    await setFeatures(mgr, { menu_board: false });
    assert.equal((await call('GET', '/public/menu-board')).status, 404);
    await setFeatures(mgr, { menu_board: true });
    assert.equal((await call('GET', '/public/menu-board')).status, 200);
  });

  test('Wave 7: kiosk module off refuses self-orders server-side; on restores them', async () => {
    const mgr = await login('manager', 'demo-manager');
    const kiosk = await login('kiosk', 'demo-kiosk');
    await setFeatures(mgr, { self_order_kiosk: false });
    const refused = await call('POST', '/self-orders', { cookie: kiosk, body: { resident_id: 'res-ruth', meal_period: 'lunch', mode: 'kiosk', items: [{ menu_item_id: 'mi-garden-salad' }] } });
    assert.equal(refused.status, 403);
    await setFeatures(mgr, { self_order_kiosk: true });
    const ok = await call('POST', '/self-orders', { cookie: kiosk, body: { resident_id: 'res-ruth', meal_period: 'lunch', mode: 'kiosk', items: [{ menu_item_id: 'mi-garden-salad' }] } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
  });

  test('Wave 7: in-room module off refuses in-room orders on the staff and self-order channels', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const kiosk = await login('kiosk', 'demo-kiosk');
    const party = await buildParty(ava, [{ seat_number: 1, resident_id: 'res-ruth' }], 'lunch');
    await setFeatures(mgr, { in_room_delivery: false });
    const staffRefused = await call('POST', '/orders', { cookie: ava, body: { party_id: party.id, order_type: 'in_room', items: [{ seat_id: party.seats[0].id, menu_item_id: 'mi-garden-salad' }] } });
    assert.equal(staffRefused.status, 403);
    const selfRefused = await call('POST', '/self-orders', { cookie: kiosk, body: { resident_id: 'res-ruth', meal_period: 'lunch', mode: 'in_room', items: [{ menu_item_id: 'mi-garden-salad' }] } });
    assert.equal(selfRefused.status, 403);
    await setFeatures(mgr, { in_room_delivery: true });
    const ok = await call('POST', '/orders', { cookie: ava, body: { party_id: party.id, order_type: 'in_room', items: [{ seat_id: party.seats[0].id, menu_item_id: 'mi-garden-salad' }] } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.order_type, 'in_room');
  });

  test('Wave 7: station routing off makes the API ignore the station filter', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const kitchen = await login('kitchen', 'demo-kitchen');
    const party = await buildParty(ava, [{ seat_number: 1, resident_id: 'res-ruth' }], 'lunch');
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.id, items: [{ seat_id: party.seats[0].id, menu_item_id: 'mi-tomato-soup' }] } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    // Tomato soup is a kitchen-station item: the grill screen must not see it while routing is on.
    const grillOn = await call('GET', '/orders?scope=kitchen&station=grill', { cookie: kitchen });
    assert.ok(!grillOn.body.some((o) => o.id === order.body.id));
    await setFeatures(mgr, { station_routing: false });
    const grillOff = await call('GET', '/orders?scope=kitchen&station=grill', { cookie: kitchen });
    const found = grillOff.body.find((o) => o.id === order.body.id);
    assert.ok(found, 'with routing off, the station parameter is ignored and the full ticket shows');
    assert.equal(found.items[0].item_name, 'Tomato Soup');
    await setFeatures(mgr, { station_routing: true });
  });

  test('Wave 7: nutrition module off withholds values from order responses', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const party = await buildParty(ava, [{ seat_number: 1, resident_id: 'res-ruth' }], 'breakfast');
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.id, items: [{ seat_id: party.seats[0].id, menu_item_id: 'mi-eggs' }] } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    assert.equal(order.body.items[0].nutrition.calories, 210);
    assert.equal(order.body.nutrition_totals.calories, 210);
    await setFeatures(mgr, { nutrition_summaries: false });
    const mine = await call('GET', '/orders?scope=mine', { cookie: ava });
    const found = mine.body.find((o) => o.id === order.body.id);
    assert.ok(found);
    assert.equal(found.items[0].nutrition, null);
    assert.equal(found.nutrition_totals, null);
    assert.equal(found.nutrition_source, 'disabled');
    const pub = await call('GET', '/public/menu');
    assert.equal(pub.body.nutrition_enabled, false);
    await setFeatures(mgr, { nutrition_summaries: true });
  });

  test('Wave 7: manager dashboard reports real figures and is manager-only', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    assert.equal((await call('GET', '/reports/dashboard', { cookie: ava })).status, 403);
    const d = await call('GET', '/reports/dashboard', { cookie: mgr });
    assert.equal(d.status, 200);
    assert.ok(d.body.total_orders >= 1);
    assert.equal(typeof d.body.covers_served, 'number');
    assert.equal(typeof d.body.by_status, 'object');
    assert.ok(d.body.avg_send_to_ready_minutes === null || typeof d.body.avg_send_to_ready_minutes === 'number');
    assert.ok(Array.isArray(d.body.alerts.locked_accounts));
    assert.ok(Array.isArray(d.body.alerts.residents_without_order_today));
    assert.equal(typeof d.body.alerts.dietary_overrides_today, 'number');
    // The locktest account from the lockout test is a real locked account.
    assert.ok(d.body.alerts.locked_accounts.some((a) => a.login_name === 'locktest'));
  });
});

// ---------- Wave 8: design upgrade (floor view, view kit, charts) ----------
const viewkit = require('../public/viewkit');

describe('wave 8 view kit units', () => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tables = [
    { id: 't1', label: 'Table 1', seats_max: 4, venue: 'dining_room' },
    { id: 't2', label: 'Table 2', seats_max: 2, venue: 'dining_room' },
    { id: 't3', label: 'Bistro 1', seats_max: 4, venue: 'bistro' },
    { id: 'tr', label: 'In-room tray', seats_max: 1, venue: 'in_room' },
  ];
  const order = (id, table_id, status, minsAgo, seats = 2) => ({
    id, table_id, status, seats, items_count: seats, server_name: 'Ava', meal_period: 'lunch',
    sent_at: new Date(Date.now() - minsAgo * 60000).toISOString(),
  });

  test('floor states: free, sent, preparing, ready from the latest order; in-room excluded', () => {
    const states = viewkit.floorStates(tables, [
      order('o1', 't1', 'sent', 30), order('o2', 't1', 'preparing', 10),
      order('o3', 't2', 'ready', 5),
    ], { now: new Date() });
    assert.equal(states.length, 3); // the in-room tray pseudo-table is not a floor table
    assert.equal(states.find((s) => s.table.id === 't1').state, 'preparing'); // latest wins
    assert.equal(states.find((s) => s.table.id === 't1').ageMin, 10);
    assert.equal(states.find((s) => s.table.id === 't2').state, 'ready');
    assert.equal(states.find((s) => s.table.id === 't3').state, 'free');
  });

  test('floor states: cancelled never occupies; my in-progress party reads ordering', () => {
    const states = viewkit.floorStates(tables, [order('o9', 't1', 'cancelled', 3)], { myPartyTableId: 't2', now: new Date() });
    assert.equal(states.find((s) => s.table.id === 't1').state, 'free');
    assert.equal(states.find((s) => s.table.id === 't2').state, 'ordering');
  });

  test('floor grid and list render fixture tables with state classes and no raw HTML injection', () => {
    const states = viewkit.floorStates(tables, [order('o1', 't1', 'sent', 12)], { now: new Date() });
    const grid = viewkit.floorGridHtml(states, esc);
    assert.match(grid, /floor-table st-sent/);
    assert.match(grid, /Table 1/);
    assert.match(grid, /Dining room/);
    const list = viewkit.floorListHtml(states, esc);
    assert.match(list, /floor-row/);
    assert.match(list, /Sent/);
    const evil = viewkit.floorGridHtml(viewkit.floorStates([{ id: 'x', label: '<script>bad</script>', seats_max: 2, venue: 'dining_room' }], [], {}), esc);
    assert.ok(!evil.includes('<script>bad</script>'));
    assert.match(evil, /&lt;script&gt;/);
  });

  test('conflict mirror agrees with the server rules on the classic cases', () => {
    const settings = { alcohol_enabled: true };
    const margaret = { allergies: ['peanuts'], diet_type: 'regular', texture: 'regular', alcohol_allowed: true };
    assert.equal(viewkit.checkConflicts(margaret, { name: 'Peanut Noodle Bowl', allergen_tags: ['peanuts'], nutrition_flags: [], texture: 'regular', category: 'entrée' }, settings).length, 1);
    assert.equal(viewkit.checkConflicts(margaret, { name: 'Garden Salad', allergen_tags: [], nutrition_flags: [], texture: 'regular', category: 'entrée' }, settings).length, 0);
    const dorothy = { allergies: [], diet_type: 'regular', texture: 'pureed', alcohol_allowed: false };
    assert.ok(viewkit.checkConflicts(dorothy, { name: 'Toast', allergen_tags: [], nutrition_flags: [], texture: 'regular', category: 'side' }, settings).some((c) => c.type === 'texture'));
    assert.ok(viewkit.checkConflicts(dorothy, { name: 'Wine', allergen_tags: [], nutrition_flags: [], texture: 'regular', category: 'alcohol' }, settings).some((c) => c.type === 'alcohol-restricted'));
    const harold = { allergies: [], diet_type: 'diabetic', texture: 'regular', alcohol_allowed: true };
    assert.ok(viewkit.checkConflicts(harold, { name: 'Pancakes', allergen_tags: [], nutrition_flags: ['high-sugar'], texture: 'regular', category: 'entrée' }, settings).some((c) => c.type === 'diet'));
    assert.ok(viewkit.checkConflicts(null, { name: 'Wine', allergen_tags: [], nutrition_flags: [], texture: 'regular', category: 'alcohol' }, { alcohol_enabled: false }).some((c) => c.type === 'facility-policy'));
  });

  test('donut and bars are computed from the counts given, nothing else', () => {
    const d = viewkit.donutCss({ sent: 1, ready: 3 });
    assert.equal(d.total, 4);
    assert.match(d.css, /conic-gradient/);
    assert.match(d.css, /#b26a00 0deg 90deg/); // sent is exactly one quarter
    assert.equal(viewkit.donutCss({}).total, 0);
    const bars = viewkit.barRowsHtml({ sent: 2, ready: 4 }, esc);
    assert.match(bars, /width:100%/);
    assert.match(bars, /width:50%/);
    assert.equal(viewkit.barRowsHtml({}, esc).includes('bar-fill'), false);
  });

  test('initials and avatar color are stable per person', () => {
    assert.equal(viewkit.initials('Margaret', 'Ellis'), 'ME');
    assert.equal(viewkit.avatarColor('Margaret Ellis'), viewkit.avatarColor('Margaret Ellis'));
    assert.ok(viewkit.AVATAR_COLORS.includes(viewkit.avatarColor('Harold Finch')));
  });
});

describe('api wave 8', () => {
  async function buildPartyW8(cookie, seats, period = 'lunch') {
    const res = await call('POST', '/parties', { cookie, body: { table_id: 'tbl-2', meal_period: period, seats } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body;
  }

  test('Wave 8: floor feed is room-wide, light, and frees a table on cancel', async () => {
    const ava = await login('ava', 'demo-server');
    // ('ben' is locked by the lockout test above, so the second reader
    // here is the kitchen account — the point is a *different* staff
    // member seeing the room-wide state.)
    const kitchen = await login('kitchen', 'demo-kitchen');
    const party = await buildPartyW8(ava, [{ seat_number: 1, resident_id: 'res-ruth' }, { seat_number: 2, resident_id: 'res-george' }]);
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.id, items: [{ seat_id: party.seats[0].id, menu_item_id: 'mi-garden-salad' }, { seat_id: party.seats[1].id, menu_item_id: 'mi-tomato-soup' }] } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    // The other server sees the table state too — that is the point of a floor view.
    const floor = await call('GET', '/orders?scope=floor', { cookie: kitchen });
    assert.equal(floor.status, 200);
    const row = floor.body.find((o) => o.id === order.body.id);
    assert.ok(row, 'floor feed includes the order');
    assert.equal(row.table_id, 'tbl-2');
    assert.equal(row.table_label, 'Table 2');
    assert.equal(row.status, 'sent');
    assert.equal(row.server_name, 'Ava (Demo Server)');
    assert.equal(row.seats, 2);
    // Light means light: no resident names, no item detail on the floor feed.
    assert.equal(row.items, undefined);
    assert.ok(!JSON.stringify(row).includes('Ruth'));
    // Order bundles now carry table_id (additive).
    const mine = await call('GET', '/orders?scope=mine', { cookie: ava });
    assert.equal(mine.body.find((o) => o.id === order.body.id).table_id, 'tbl-2');
    // Cancel frees the table on the floor feed (the owning server may
    // cancel a sent order; kitchen may not — see lib/orders.js).
    assert.equal((await call('POST', `/orders/${order.body.id}/status`, { cookie: ava, body: { to: 'cancelled' } })).status, 200);
    const floor2 = await call('GET', '/orders?scope=floor', { cookie: kitchen });
    assert.ok(!floor2.body.some((o) => o.id === order.body.id));
  });
});

// ---------- Wave 9: cycles units, demo data, planner, production,
// feedback, statements, getting started ----------
const cyclesLib = require('../lib/cycles');
// (viewkit is already required by the Wave 8 section above.)

describe('wave 9 units: menu cycle math', () => {
  const cycle = { length_weeks: 2, start_date: '2026-01-05' }; // a Monday
  test('validation: lengths 1-6 and real dates only', () => {
    assert.equal(cyclesLib.isValidLengthWeeks(1), true);
    assert.equal(cyclesLib.isValidLengthWeeks(6), true);
    assert.equal(cyclesLib.isValidLengthWeeks(0), false);
    assert.equal(cyclesLib.isValidLengthWeeks(7), false);
    assert.equal(cyclesLib.isValidLengthWeeks(2.5), false);
    assert.equal(cyclesLib.isValidDateString('2026-01-05'), true);
    assert.equal(cyclesLib.isValidDateString('2026-02-30'), false);
    assert.equal(cyclesLib.isValidDateString('Jan 5 2026'), false);
  });
  test('day index: start is 0, weeks advance, both ends wrap', () => {
    assert.equal(cyclesLib.totalDays(cycle), 14);
    assert.equal(cyclesLib.dayIndexFor(cycle, '2026-01-05'), 0);
    assert.equal(cyclesLib.dayIndexFor(cycle, '2026-01-12'), 7);
    assert.equal(cyclesLib.dayIndexFor(cycle, '2026-01-18'), 13);
    // One day past the end wraps to the start (week rollover).
    assert.equal(cyclesLib.dayIndexFor(cycle, '2026-01-19'), 0);
    // One day before the start wraps to the last day.
    assert.equal(cyclesLib.dayIndexFor(cycle, '2026-01-04'), 13);
    assert.equal(cyclesLib.dayIndexFor(cycle, 'not-a-date'), null);
  });
  test('position: week and weekday labels', () => {
    const p = cyclesLib.positionFor(cycle, '2026-01-14');
    assert.equal(p.day_index, 9);
    assert.equal(p.week, 2);
    assert.equal(p.total_weeks, 2);
    assert.equal(p.total_days, 14);
    assert.equal(p.weekday_name, 'Wednesday');
  });
  test('itemsForDate buckets slots by period and de-dupes', () => {
    const slots = [
      { day_index: 0, meal_period: 'lunch', menu_item_id: 'a' },
      { day_index: 0, meal_period: 'lunch', menu_item_id: 'a' },
      { day_index: 0, meal_period: 'lunch', menu_item_id: 'b' },
      { day_index: 0, meal_period: 'dinner', menu_item_id: 'c' },
      { day_index: 1, meal_period: 'lunch', menu_item_id: 'd' },
    ];
    const res = cyclesLib.itemsForDate(slots, cycle, '2026-01-05');
    assert.deepEqual(res.byPeriod.lunch, ['a', 'b']);
    assert.deepEqual(res.byPeriod.dinner, ['c']);
    assert.deepEqual(res.byPeriod.breakfast, []);
    // Rollover: two weeks later resolves to the same day.
    const rolled = cyclesLib.itemsForDate(slots, cycle, '2026-01-19');
    assert.deepEqual(rolled.byPeriod.lunch, ['a', 'b']);
  });
  test('viewkit emptyState teaches the next action', () => {
    const html = viewkit.emptyState('🍽️', 'The menu is empty', 'Add the first dish below.', '<button>Go</button>');
    assert.ok(html.includes('empty-state'));
    assert.ok(html.includes('The menu is empty'));
    assert.ok(html.includes('Add the first dish below.'));
  });
});

describe('api wave 9', () => {
  const today = new Date().toISOString().slice(0, 10);
  const plusDays = (base, n) => { const d = new Date(`${base}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

  test('Wave 9: menu cycles — CRUD, slot resolution, rollover preview, order entry on a resolved menu', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    // Validation + role gating.
    assert.equal((await call('POST', '/menu-cycles', { cookie: ava, body: { name: 'X', length_weeks: 2, start_date: today } })).status, 403);
    assert.equal((await call('POST', '/menu-cycles', { cookie: mgr, body: { name: 'X', length_weeks: 9, start_date: today } })).status, 400);
    assert.equal((await call('POST', '/menu-cycles', { cookie: mgr, body: { name: 'X', length_weeks: 2, start_date: 'Jan 5' } })).status, 400);
    const created = await call('POST', '/menu-cycles', { cookie: mgr, body: { name: 'Wave 9 Test Rotation', length_weeks: 1, start_date: today } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.active, true); // first cycle activates by default
    assert.equal(created.body.total_days, 7);
    const cycleId = created.body.id;
    // Assign day 0 lunch.
    const put = await call('PUT', `/menu-cycles/${cycleId}/slots`, { cookie: mgr, body: { day_index: 0, meal_period: 'lunch', menu_item_ids: ['mi-garden-salad', 'mi-tomato-soup'] } });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.equal((await call('PUT', `/menu-cycles/${cycleId}/slots`, { cookie: mgr, body: { day_index: 7, meal_period: 'lunch', menu_item_ids: [] } })).status, 400); // beyond the cycle
    assert.equal((await call('PUT', `/menu-cycles/${cycleId}/slots`, { cookie: mgr, body: { day_index: 0, meal_period: 'lunch', menu_item_ids: ['mi-nope'] } })).status, 400);
    // Resolution: today's lunch is exactly the two assigned dishes;
    // breakfast (no slots) is empty; tomorrow's lunch is empty.
    const lunch = await call('GET', `/menu?date=${today}&meal_period=lunch`, { cookie: ava });
    assert.deepEqual(lunch.body.map((i) => i.id).sort(), ['mi-garden-salad', 'mi-tomato-soup']);
    assert.equal((await call('GET', `/menu?date=${today}&meal_period=breakfast`, { cookie: ava })).body.length, 0);
    assert.equal((await call('GET', `/menu?date=${plusDays(today, 1)}&meal_period=lunch`, { cookie: ava })).body.length, 0);
    // Preview: today is day 0; +7 days rolls over to day 0 (1-week cycle).
    const prev = await call('GET', `/menu-cycles/preview?date=${today}`, { cookie: mgr });
    assert.equal(prev.body.position.day_index, 0);
    assert.deepEqual(prev.body.periods.lunch.map((i) => i.id).sort(), ['mi-garden-salad', 'mi-tomato-soup']);
    const rolled = await call('GET', `/menu-cycles/preview?date=${plusDays(today, 7)}`, { cookie: mgr });
    assert.equal(rolled.body.position.day_index, 0);
    assert.deepEqual(rolled.body.periods.lunch.map((i) => i.id).sort(), ['mi-garden-salad', 'mi-tomato-soup']);
    // Order entry from the cycle-resolved menu: take an item the cycle
    // serves today and send a real order with it.
    const resolvedItem = lunch.body.find((i) => i.id === 'mi-garden-salad');
    const party = await call('POST', '/parties', { cookie: ava, body: { table_id: 'tbl-2', meal_period: 'lunch', seats: [{ seat_number: 1, resident_id: 'res-ruth' }] } });
    assert.equal(party.status, 201, JSON.stringify(party.body));
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.body.id, items: [{ seat_id: party.body.seats[0].id, menu_item_id: resolvedItem.id }] } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    // A second cycle does not steal activation until asked.
    const second = await call('POST', '/menu-cycles', { cookie: mgr, body: { name: 'Second Rotation', length_weeks: 2, start_date: today } });
    assert.equal(second.body.active, false);
    const act = await call('PATCH', `/menu-cycles/${second.body.id}`, { cookie: mgr, body: { active: true } });
    assert.equal(act.body.active, true);
    const list = await call('GET', '/menu-cycles', { cookie: mgr });
    assert.equal(list.body.find((c) => c.id === cycleId).active, false);
    // Module off: planner routes refuse and menus fall back to full.
    await call('PATCH', '/settings', { cookie: mgr, body: { features: { menu_cycle_planner: false } } });
    assert.equal((await call('GET', '/menu-cycles', { cookie: mgr })).status, 403);
    const full = await call('GET', `/menu?date=${today}&meal_period=lunch`, { cookie: ava });
    assert.ok(full.body.length > 2, 'planner off → full menu returns');
    await call('PATCH', '/settings', { cookie: mgr, body: { features: { menu_cycle_planner: true } } });
    // Cleanup: remove both cycles so the shared store ends cycle-free.
    assert.equal((await call('DELETE', `/menu-cycles/${second.body.id}`, { cookie: mgr })).status, 200);
    assert.equal((await call('DELETE', `/menu-cycles/${cycleId}`, { cookie: mgr })).status, 200);
    const after = await call('GET', `/menu?date=${today}&meal_period=lunch`, { cookie: ava });
    assert.ok(after.body.length > 2, 'cycles deleted → full menu returns');
  });

  test('Wave 9: production sheet counts approved pre-orders plus sent orders, by item and station', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const kitchen = await login('kitchen', 'demo-kitchen');
    // Approved pre-order: 3 tomato soups for tonight.
    const pre = await call('POST', '/preorders', { cookie: ava, body: { resident_id: 'res-frank', service_date: today, meal_period: 'dinner', items: [{ menu_item_id: 'mi-tomato-soup', quantity: 3 }] } });
    assert.equal(pre.status, 201, JSON.stringify(pre.body));
    await call('POST', `/preorders/${pre.body.id}/submit`, { cookie: ava });
    const approved = await call('POST', `/preorders/${pre.body.id}/review`, { cookie: mgr, body: { decision: 'approved' } });
    assert.equal(approved.body.status, 'approved');
    // An unapproved pre-order must NOT be counted.
    const draft = await call('POST', '/preorders', { cookie: ava, body: { resident_id: 'res-frank', service_date: today, meal_period: 'dinner', items: [{ menu_item_id: 'mi-lemonade', quantity: 5 }] } });
    assert.equal(draft.status, 201);
    // A sent order tonight: 1 more tomato soup.
    const party = await call('POST', '/parties', { cookie: ava, body: { table_id: 'tbl-2', meal_period: 'dinner', seats: [{ seat_number: 1, resident_id: 'res-ruth' }] } });
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.body.id, items: [{ seat_id: party.body.seats[0].id, menu_item_id: 'mi-tomato-soup', quantity: 1 }] } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    const sheet = await call('GET', `/reports/production?date=${today}&meal_period=dinner`, { cookie: kitchen });
    assert.equal(sheet.status, 200, JSON.stringify(sheet.body));
    const soup = sheet.body.rows.find((r) => r.menu_item_id === 'mi-tomato-soup');
    assert.ok(soup, 'tomato soup row exists');
    assert.equal(soup.preorder_qty, 3);
    assert.equal(soup.order_qty, 1);
    assert.equal(soup.total_qty, 4);
    assert.ok(soup.station, 'row carries its station');
    assert.ok(!sheet.body.rows.some((r) => r.menu_item_id === 'mi-lemonade'), 'unapproved pre-order is not counted');
    assert.ok(sheet.body.sources.preorders.includes('Approved'));
    assert.equal((await call('GET', `/reports/production?date=${today}&meal_period=dinner`, { cookie: ava })).status, 403);
    assert.equal((await call('GET', `/reports/production?date=${today}`, { cookie: mgr })).status, 400);
  });

  test('Wave 9: feedback only on completed orders; report math; one rating per order', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const kitchen = await login('kitchen', 'demo-kitchen');
    const kiosk = await login('kiosk', 'demo-kiosk');
    const party = await call('POST', '/parties', { cookie: ava, body: { table_id: 'tbl-2', meal_period: 'lunch', seats: [{ seat_number: 1, resident_id: 'res-samuel' }] } });
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.body.id, items: [{ seat_id: party.body.seats[0].id, menu_item_id: 'mi-garden-salad' }] } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    const oid = order.body.id;
    // Open order: feedback refused (409), and nothing is due.
    assert.equal((await call('POST', `/orders/${oid}/feedback`, { cookie: kiosk, body: { rating: 5 } })).status, 409);
    assert.equal((await call('GET', '/residents/res-samuel/feedback-due', { cookie: kiosk })).body.order_id, null);
    // Drive the order to served.
    await call('POST', `/orders/${oid}/status`, { cookie: kitchen, body: { to: 'preparing' } });
    await call('POST', `/orders/${oid}/status`, { cookie: kitchen, body: { to: 'ready' } });
    await call('POST', `/orders/${oid}/status`, { cookie: ava, body: { to: 'served' } });
    // Now it is due for Samuel, on the kiosk surface.
    const due = await call('GET', '/residents/res-samuel/feedback-due', { cookie: kiosk });
    assert.equal(due.body.order_id, oid);
    // Bad rating refused; the kiosk leaves the real one.
    assert.equal((await call('POST', `/orders/${oid}/feedback`, { cookie: kiosk, body: { rating: 9 } })).status, 400);
    assert.equal((await call('POST', `/orders/${oid}/feedback`, { cookie: kiosk, body: { rating: 5, comment: 'Loved the salad' } })).status, 201);
    // One rating per order.
    assert.equal((await call('POST', `/orders/${oid}/feedback`, { cookie: ava, body: { rating: 1 } })).status, 409);
    assert.equal((await call('GET', '/residents/res-samuel/feedback-due', { cookie: kiosk })).body.order_id, null);
    // The order bundle carries the feedback; the report math agrees.
    const mine = await call('GET', '/orders?scope=mine', { cookie: ava });
    assert.equal(mine.body.find((o) => o.id === oid).feedback.rating, 5);
    const rep = await call('GET', '/reports/feedback', { cookie: mgr });
    assert.equal(rep.body.overall.count, 1);
    assert.equal(rep.body.overall.average, 5);
    assert.equal(rep.body.by_period.lunch.average, 5);
    assert.equal(rep.body.recent[0].comment, 'Loved the salad');
    assert.equal(rep.body.recent[0].resident_name, 'Samuel Ortiz');
  });

  test('Wave 9: getting started on the seeded demo store — demo records do not count as real setup', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    assert.equal((await call('GET', '/manager/getting-started', { cookie: ava })).status, 403);
    const gs = await call('GET', '/manager/getting-started', { cookie: mgr });
    assert.equal(gs.status, 200);
    const byId = Object.fromEntries(gs.body.steps.map((s) => [s.id, s]));
    // Every resident row in this store is demo data, so the residents
    // step stays open with a real count of zero — demo records never
    // count toward real setup; that is the point of the checklist.
    // (Earlier suites legitimately added real menu items and staff
    // accounts to this shared store, so only the resident step and
    // the demo flag are pinned here.)
    assert.equal(byId.residents.done, false);
    assert.equal(byId.residents.count, 0);
    assert.equal(gs.body.demo_data_present, true);
    assert.equal(gs.body.all_done, false);
  });
});

describe('api wave 9: statements on fixture data (fresh store)', () => {
  test('statement totals come from settled checks + plan ledger only; empty month is honest zeros', async () => {
    const store = createMemoryStore();
    const app2 = createApp(store);
    const call2 = (method, path, { cookie, body } = {}) => app2.handle({ method, url: `http://x/api${path}`, headers: cookie ? { cookie } : {}, body: body || {} });
    await store.insert('staff_accounts', { id: 'mgr-fix', full_name: 'Fixture Manager', login_name: 'boss2', password_hash: auth.hashPassword('boss-pass'), role: 'manager', active: true, failed_attempts: 0, locked_until: null });
    const loginRes = await call2('POST', '/login', { body: { login_name: 'boss2', password: 'boss-pass' } });
    assert.equal(loginRes.status, 200);
    const mgr = loginRes.headers['Set-Cookie'].split(';')[0];
    const resident = await store.insert('residents', { first_name: 'Fixture', last_name: 'Resident', apartment_number: '900', active: true });
    const plan = await store.insert('meal_plans', { name: 'Fixture Credits', plan_type: 'credits', overage_policy: 'allow', active: true });
    await store.insert('resident_plan_accounts', { resident_id: resident.id, plan_id: plan.id, balance: 500, period_label: '2026-03' });
    const pay = (over) => store.insert('check_payments', { order_id: 'ord-fix', check_key: 'resident:fix', label: 'Fixture Resident', kind: 'resident', resident_id: resident.id, settled_by: 'mgr-fix', ...over });
    await pay({ amount_cents: 1200, method: 'card', status: 'settled', settled_at: '2026-03-10T12:00:00.000Z' });
    await pay({ amount_cents: 800, method: 'cash', status: 'settled', settled_at: '2026-03-20T12:00:00.000Z' });
    await pay({ amount_cents: 999, method: 'card', status: 'settled', settled_at: '2026-04-02T12:00:00.000Z' }); // other month: excluded
    await pay({ amount_cents: 777, method: 'card', status: 'open', settled_at: null }); // not settled: excluded
    const txn = (kind, amount_units, created_at) => store.insert('plan_transactions', { account_id: 'acct-fix', resident_id: resident.id, plan_id: plan.id, kind, amount_units, note: '', created_at });
    // account_id is notional here; statements read by resident.
    await txn('charge', 300, '2026-03-05T12:00:00.000Z');
    await txn('charge', 200, '2026-03-06T12:00:00.000Z');
    await txn('overage', 50, '2026-03-07T12:00:00.000Z');
    await txn('adjustment', 25, '2026-03-08T12:00:00.000Z');
    await txn('refund', 40, '2026-03-09T12:00:00.000Z');
    const list = await call2('GET', '/reports/statements?month=2026-03', { cookie: mgr });
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.equal(list.body.residents.length, 1);
    const row = list.body.residents[0];
    assert.equal(row.settled_cents, 2000);
    assert.equal(row.settled_count, 2);
    assert.equal(row.charges_units, 500);
    assert.equal(row.overage_units, 50);
    assert.equal(row.adjustments_units, 25);
    assert.equal(row.refunds_units, 40);
    assert.equal(list.body.totals.settled_cents, 2000);
    const detail = await call2('GET', `/reports/statements/${resident.id}?month=2026-03`, { cookie: mgr });
    assert.equal(detail.body.checks.length, 2);
    assert.equal(detail.body.transactions.length, 5);
    assert.deepEqual(detail.body.totals.by_method, { card: 1200, cash: 800 });
    const empty = await call2('GET', `/reports/statements/${resident.id}?month=2026-05`, { cookie: mgr });
    assert.equal(empty.body.totals.settled_cents, 0);
    assert.equal(empty.body.totals.charges_units, 0);
    assert.equal(empty.body.checks.length, 0);
    const csv = await call2('GET', '/reports/statements.csv?month=2026-03', { cookie: mgr });
    assert.equal(csv.status, 200);
    assert.ok(csv.body.includes('Fixture Resident'));
    assert.ok(csv.body.includes('2000'));
    assert.equal((await call2('GET', '/reports/statements?month=2026-03', {})).status, 401);
  });
});

describe('api wave 9: demo data load and purge (fresh store)', () => {
  test('load flags everything demo; purge removes exactly those records and nothing else', async () => {
    const store = createMemoryStore();
    const app3 = createApp(store);
    const call3 = (method, path, { cookie, body } = {}) => app3.handle({ method, url: `http://x/api${path}`, headers: cookie ? { cookie } : {}, body: body || {} });
    const login3 = async (login_name, password) => {
      const res = await call3('POST', '/login', { body: { login_name, password } });
      assert.equal(res.status, 200, `login ${login_name}: ${JSON.stringify(res.body)}`);
      return res.headers['Set-Cookie'].split(';')[0];
    };
    const setup = await call3('POST', '/setup', { body: { full_name: 'Owner One', login_name: 'owner', email: 'owner@example.invalid', password: 'owner-pass' } });
    assert.equal(setup.status, 201, JSON.stringify(setup.body));
    const owner = await login3('owner', 'owner-pass');
    // One real resident of the facility's own.
    const real = await call3('POST', '/residents', { cookie: owner, body: { first_name: 'Real', last_name: 'Person', apartment_number: '1' } });
    assert.equal(real.status, 201, JSON.stringify(real.body));
    assert.equal((await call3('GET', '/settings', { cookie: owner })).body.demo_data, false);
    assert.equal((await call3('GET', '/demo-data', { cookie: owner })).body.loaded, false);
    // Load.
    const load = await call3('POST', '/demo-data/load', { cookie: owner });
    assert.equal(load.status, 201, JSON.stringify(load.body));
    assert.equal(load.body.inserted.residents, 10);
    assert.equal(load.body.inserted.menu_items, 24);
    assert.equal(load.body.inserted.staff_accounts, 5);
    const state = await call3('GET', '/demo-data', { cookie: owner });
    assert.equal(state.body.loaded, true);
    assert.equal(state.body.counts.residents, 10);
    assert.equal((await call3('GET', '/settings', { cookie: owner })).body.demo_data, true);
    assert.equal((await call3('GET', '/residents', { cookie: owner })).body.length, 11);
    // Demo logins work while loaded; a second load is refused.
    const demoMgr = await login3('manager', 'demo-manager');
    assert.ok(demoMgr);
    assert.equal((await call3('POST', '/demo-data/load', { cookie: owner })).status, 409);
    // Getting started: the real resident counts (1), demo does not.
    const gs = await call3('GET', '/manager/getting-started', { cookie: owner });
    const byId = Object.fromEntries(gs.body.steps.map((s) => [s.id, s]));
    assert.equal(byId.residents.done, true);
    assert.equal(byId.residents.count, 1);
    assert.equal(byId.menu.done, false);
    // A server cannot purge; the owner can.
    const ava = await login3('ava', 'demo-server');
    assert.equal((await call3('POST', '/demo-data/remove', { cookie: ava })).status, 403);
    const purge = await call3('POST', '/demo-data/remove', { cookie: owner });
    assert.equal(purge.status, 200, JSON.stringify(purge.body));
    assert.equal(purge.body.removed.residents, 10);
    assert.equal(purge.body.removed.menu_items, 24);
    // Exactly the demo records are gone; the real resident remains.
    const after = await call3('GET', '/residents', { cookie: owner });
    assert.equal(after.body.length, 1);
    assert.equal(after.body[0].first_name, 'Real');
    assert.equal((await call3('GET', '/settings', { cookie: owner })).body.demo_data, false);
    assert.equal((await call3('GET', '/demo-data', { cookie: owner })).body.loaded, false);
    assert.equal((await call3('POST', '/login', { body: { login_name: 'manager', password: 'demo-manager' } })).status, 401);
    // Both directions are in the audit log.
    const auditRows = await call3('GET', '/audit', { cookie: owner });
    assert.ok(auditRows.body.some((a) => a.action === 'demo_data_load'));
    assert.ok(auditRows.body.some((a) => a.action === 'demo_data_remove'));
  });
});

// ---------- Wave 10: forgot password by emailed one-time code ----------
describe('password reset by email code (wave 10)', () => {
  // Each test gets its own app + store with a fake mailer whose outbox
  // captures the code, so the flow runs end to end without real email.
  function harness() {
    const store = createMemoryStore(buildSeed());
    const outbox = [];
    const mailer = {
      configured: true,
      async sendPasswordReset(msg) { outbox.push(msg); return { sent: true }; },
    };
    const appX = createApp(store, { mailer });
    const callX = (method, path, { cookie, body } = {}) =>
      appX.handle({ method, url: `http://x/api${path}`, headers: cookie ? { cookie } : {}, body: body || {} });
    const loginX = async (login_name, password) => {
      const res = await callX('POST', '/login', { body: { login_name, password } });
      assert.equal(res.status, 200, `login ${login_name}: ${JSON.stringify(res.body)}`);
      return res.headers['Set-Cookie'].split(';')[0];
    };
    return { store, outbox, callX, loginX };
  }

  test('happy path: code from the outbox resets the password, kills the old session', async () => {
    const { store, outbox, callX, loginX } = harness();
    const oldCookie = await loginX('ava', 'demo-server');
    const req = await callX('POST', '/password-reset/request', { body: { login_name: 'ava' } });
    assert.equal(req.status, 200);
    assert.equal(req.body.message, 'If an account matches, a code has been sent.');
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].to, 'ava@example.invalid');
    assert.match(outbox[0].code, /^\d{6}$/);
    // Only the hash is stored — the code itself is nowhere in the row.
    const rows = store._data.password_resets;
    assert.equal(rows.length, 1);
    assert.ok(!JSON.stringify(rows[0]).includes(outbox[0].code) || rows[0].code_hash.length === 64);
    assert.equal(rows[0].delivery_status, 'sent');
    const conf = await callX('POST', '/password-reset/confirm', {
      body: { login_name: 'ava', code: outbox[0].code, new_password: 'brand-new-pass' },
    });
    assert.equal(conf.status, 200, JSON.stringify(conf.body));
    // Old password dead, new password works, prior session revoked.
    assert.equal((await callX('POST', '/login', { body: { login_name: 'ava', password: 'demo-server' } })).status, 401);
    await loginX('ava', 'brand-new-pass');
    assert.equal((await callX('GET', '/me', { cookie: oldCookie })).status, 401);
    // Audit trail: the reset is logged with the email-otp channel.
    const mgr = await loginX('manager', 'demo-manager');
    const auditRows = await callX('GET', '/audit', { cookie: mgr });
    assert.ok(auditRows.body.some((a) => a.action === 'password_reset' && String(a.detail).includes('email-otp')));
  });

  test('unknown login name: generic 200, no reset row, no mail', async () => {
    const { store, outbox, callX } = harness();
    const req = await callX('POST', '/password-reset/request', { body: { login_name: 'nobody' } });
    assert.equal(req.status, 200);
    assert.equal(req.body.message, 'If an account matches, a code has been sent.');
    assert.equal(outbox.length, 0);
    assert.equal(store._data.password_resets.length, 0);
  });

  test('account without an email: generic 200, no reset row, no mail', async () => {
    const { store, outbox, callX, loginX } = harness();
    const mgr = await loginX('manager', 'demo-manager');
    const created = await callX('POST', '/staff', {
      cookie: mgr,
      body: { full_name: 'No Email', login_name: 'noemail', password: 'some-pass-1', role: 'server' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.email, null);
    const req = await callX('POST', '/password-reset/request', { body: { login_name: 'noemail' } });
    assert.equal(req.status, 200);
    assert.equal(outbox.length, 0);
    assert.equal(store._data.password_resets.length, 0);
  });

  test('expired code is refused with the generic error', async () => {
    const { store, outbox, callX } = harness();
    await callX('POST', '/password-reset/request', { body: { login_name: 'ben' } });
    store._data.password_resets[0].expires_at = new Date(Date.now() - 1000).toISOString();
    const conf = await callX('POST', '/password-reset/confirm', {
      body: { login_name: 'ben', code: outbox[0].code, new_password: 'another-pass-1' },
    });
    assert.equal(conf.status, 400);
    assert.match(conf.body.error, /not valid/);
    assert.equal((await callX('POST', '/login', { body: { login_name: 'ben', password: 'demo-server' } })).status, 200);
  });

  test('five wrong codes burn the code; the right code then fails too', async () => {
    const { outbox, callX } = harness();
    await callX('POST', '/password-reset/request', { body: { login_name: 'ben' } });
    const wrong = outbox[0].code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      const res = await callX('POST', '/password-reset/confirm', {
        body: { login_name: 'ben', code: wrong, new_password: 'another-pass-1' },
      });
      assert.equal(res.status, 400);
    }
    const conf = await callX('POST', '/password-reset/confirm', {
      body: { login_name: 'ben', code: outbox[0].code, new_password: 'another-pass-1' },
    });
    assert.equal(conf.status, 400);
  });

  test('a second request invalidates the first code', async () => {
    const { outbox, callX, loginX } = harness();
    await callX('POST', '/password-reset/request', { body: { login_name: 'ben' } });
    await callX('POST', '/password-reset/request', { body: { login_name: 'ben' } });
    assert.equal(outbox.length, 2);
    const first = await callX('POST', '/password-reset/confirm', {
      body: { login_name: 'ben', code: outbox[0].code, new_password: 'another-pass-1' },
    });
    // If both requests happened to draw the same 6 digits the codes are
    // identical and the first confirm legitimately succeeds; only assert
    // invalidation when the codes differ.
    if (outbox[0].code !== outbox[1].code) assert.equal(first.status, 400);
    const second = await callX('POST', '/password-reset/confirm', {
      body: { login_name: 'ben', code: outbox[1].code, new_password: 'another-pass-1' },
    });
    assert.equal(second.status, 200);
    await loginX('ben', 'another-pass-1');
  });

  test('reset clears an active lockout', async () => {
    const { outbox, callX, loginX } = harness();
    for (let i = 0; i < 5; i++) {
      await callX('POST', '/login', { body: { login_name: 'ben', password: 'wrong-pass' } });
    }
    assert.equal((await callX('POST', '/login', { body: { login_name: 'ben', password: 'demo-server' } })).status, 423);
    await callX('POST', '/password-reset/request', { body: { login_name: 'ben' } });
    const conf = await callX('POST', '/password-reset/confirm', {
      body: { login_name: 'ben', code: outbox[0].code, new_password: 'fresh-pass-99' },
    });
    assert.equal(conf.status, 200);
    await loginX('ben', 'fresh-pass-99');
  });

  test('rate limit: the 4th request in an hour sends nothing', async () => {
    const { outbox, callX } = harness();
    for (let i = 0; i < 4; i++) {
      const res = await callX('POST', '/password-reset/request', { body: { login_name: 'ben' } });
      assert.equal(res.status, 200);
      assert.equal(res.body.message, 'If an account matches, a code has been sent.');
    }
    assert.equal(outbox.length, 3);
  });

  test('unconfigured mailer: generic 200, row records not_configured, settings says so', async () => {
    const store = createMemoryStore(buildSeed());
    const appX = createApp(store); // no mailer injected
    const callX = (method, path, { cookie, body } = {}) =>
      appX.handle({ method, url: `http://x/api${path}`, headers: cookie ? { cookie } : {}, body: body || {} });
    const req = await callX('POST', '/password-reset/request', { body: { login_name: 'ava' } });
    assert.equal(req.status, 200);
    assert.equal(store._data.password_resets.length, 1);
    assert.equal(store._data.password_resets[0].delivery_status, 'not_configured');
    const loginRes = await callX('POST', '/login', { body: { login_name: 'manager', password: 'demo-manager' } });
    const cookie = loginRes.headers['Set-Cookie'].split(';')[0];
    const s = await callX('GET', '/settings', { cookie });
    assert.equal(s.body.mail_configured, false);
  });

  test('manager sets a staff email by PATCH; a server cannot; bad format refused', async () => {
    const { callX, loginX } = harness();
    const mgr = await loginX('manager', 'demo-manager');
    const ava = await loginX('ava', 'demo-server');
    const patched = await callX('PATCH', '/staff/staff-ben', { cookie: mgr, body: { email: 'Ben.New@Example.com' } });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.email, 'ben.new@example.com');
    const bad = await callX('PATCH', '/staff/staff-ben', { cookie: mgr, body: { email: 'not-an-email' } });
    assert.equal(bad.status, 400);
    const byServer = await callX('PATCH', '/staff/staff-ben', { cookie: ava, body: { email: 'x@example.com' } });
    assert.equal(byServer.status, 403);
    // /me shows the signed-in account its own email.
    const me = await callX('GET', '/me', { cookie: ava });
    assert.equal(me.body.email, 'ava@example.invalid');
  });

  test('setup requires a valid manager email and an 8+ character password', async () => {
    const fresh = createApp(createMemoryStore());
    const fcall = (method, path, { body } = {}) =>
      fresh.handle({ method, url: `http://x/api${path}`, headers: {}, body: body || {} });
    const noEmail = await fcall('POST', '/setup', { body: { full_name: 'M', login_name: 'm', password: 'long-enough' } });
    assert.equal(noEmail.status, 400);
    const badEmail = await fcall('POST', '/setup', { body: { full_name: 'M', login_name: 'm', email: 'nope', password: 'long-enough' } });
    assert.equal(badEmail.status, 400);
    const shortPw = await fcall('POST', '/setup', { body: { full_name: 'M', login_name: 'm', email: 'm@example.invalid', password: 'short' } });
    assert.equal(shortPw.status, 400);
    const ok = await fcall('POST', '/setup', { body: { full_name: 'M', login_name: 'm', email: 'm@example.invalid', password: 'long-enough' } });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.email, 'm@example.invalid');
  });

  test('short new password is refused at confirm, code stays usable', async () => {
    const { outbox, callX, loginX } = harness();
    await callX('POST', '/password-reset/request', { body: { login_name: 'ben' } });
    const short = await callX('POST', '/password-reset/confirm', {
      body: { login_name: 'ben', code: outbox[0].code, new_password: 'short' },
    });
    assert.equal(short.status, 400);
    assert.match(short.body.error, /at least 8/);
    const ok = await callX('POST', '/password-reset/confirm', {
      body: { login_name: 'ben', code: outbox[0].code, new_password: 'long-enough-1' },
    });
    assert.equal(ok.status, 200);
    await loginX('ben', 'long-enough-1');
  });
});

// ---------- Wave 11: store-call budgets ----------
// Performance is a contract, not a hope. Each hot route has a budget
// of store calls (against Supabase, every call is a network round
// trip), measured with the instrument in tests/measure-store-calls.js
// and locked in here. Baselines before Wave 11, same scenario:
// login 6, /me 2, order send 32, floor view 29, dashboard 10.
// If a change pushes a route over budget, this suite fails on purpose.
describe('Wave 11 store-call budgets', () => {
  function countingStore(inner) {
    const counts = { total: 0 };
    const wrap = (name) => async (...args) => { counts.total += 1; return inner[name](...args); };
    return {
      counts,
      reset() { counts.total = 0; },
      kind: inner.kind,
      _data: inner._data,
      list: wrap('list'), getById: wrap('getById'), findOne: wrap('findOne'),
      insert: wrap('insert'), update: wrap('update'), remove: wrap('remove'),
      searchResidents: wrap('searchResidents'),
    };
  }
  const store = countingStore(createMemoryStore(buildSeed()));
  const perfApp = createApp(store);
  const pcall = (method, path, { cookie, body } = {}) =>
    perfApp.handle({ method, url: `http://x/api${path}`, headers: cookie ? { cookie } : {}, body: body || {} });
  let avaCookie; let mgrCookie; let party2;
  const sendBody = (party) => ({
    party_id: party.id,
    items: [
      { seat_id: party.seats[0].id, menu_item_id: 'mi-garden-salad', quantity: 1 },
      { seat_id: party.seats[1].id, menu_item_id: 'mi-lemonade', quantity: 1 },
    ],
  });
  async function makeParty() {
    const res = await pcall('POST', '/parties', {
      cookie: avaCookie,
      body: {
        table_id: 'tbl-2', meal_period: 'lunch',
        seats: [{ seat_number: 1, resident_id: 'res-ruth' }, { seat_number: 2, guest_label: 'Guest' }],
      },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body;
  }

  before(async () => {
    const loginRes = await pcall('POST', '/login', { body: { login_name: 'ava', password: 'demo-server' } });
    assert.equal(loginRes.status, 200);
    avaCookie = loginRes.headers['Set-Cookie'].split(';')[0];
    const mgrRes = await pcall('POST', '/login', { body: { login_name: 'manager', password: 'demo-manager' } });
    assert.equal(mgrRes.status, 200);
    mgrCookie = mgrRes.headers['Set-Cookie'].split(';')[0];
    const party1 = await makeParty();
    const first = await pcall('POST', '/orders', { cookie: avaCookie, body: sendBody(party1) });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    party2 = await makeParty();
  });

  test('POST /login (success) stays within budget', async () => {
    store.reset();
    const res = await pcall('POST', '/login', { body: { login_name: 'ava', password: 'demo-server' } });
    assert.equal(res.status, 200);
    // Wave 15 deliberate budget change: a successful sign-in now also
    // writes its login_success audit row (+1 store call).
    // Wave 16 deliberate budget change: sign-in now reads the settings
    // row only (loginSettings — no demo-manifest derivation, −2 calls
    // on this store), so the budget tightens from 7 to the measured 5:
    // account lookup, settings row, success update, session insert,
    // audit insert. The two inserts now also run concurrently, which
    // shortens the sequential chain without changing the count.
    assert.ok(store.counts.total <= 5, `login used ${store.counts.total} store calls (budget 5, was 7 through Wave 15)`);
  });

  test('GET /me is account-only (session + staff, nothing else)', async () => {
    store.reset();
    const res = await pcall('GET', '/me', { cookie: avaCookie });
    assert.equal(res.status, 200);
    assert.equal(res.body.login_name, undefined);
    assert.equal(res.body.full_name, 'Ava (Demo Server)');
    assert.ok(store.counts.total <= 2, `/me used ${store.counts.total} store calls (budget 2)`);
  });

  test('POST /orders (full send) stays within budget', async () => {
    store.reset();
    const res = await pcall('POST', '/orders', { cookie: avaCookie, body: sendBody(party2) });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.status, 'sent');
    // Phase 2: budget 23 → 25 for two named new reads — the IDDSI
    // mappings list inside the safety evaluation (RD-147) and the
    // allergy-confirmation read in the order bundle (RD-154).
    assert.ok(store.counts.total <= 25, `send used ${store.counts.total} store calls (budget 25, was 32)`);
  });

  test('GET /orders?scope=floor is batched, not one bundle per order', async () => {
    store.reset();
    const res = await pcall('GET', '/orders?scope=floor', { cookie: avaCookie });
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 2);
    const row = res.body[0];
    assert.equal(row.table_label, 'Table 2');
    assert.equal(row.venue, 'dining_room');
    assert.equal(row.server_name, 'Ava (Demo Server)');
    assert.equal(row.meal_period, 'lunch');
    assert.equal(row.seats, 2);
    assert.equal(row.items_count, 2);
    assert.ok(store.counts.total <= 7, `floor used ${store.counts.total} store calls (budget 7, was 29)`);
  });

  test('GET /reports/dashboard stays within budget', async () => {
    store.reset();
    const res = await pcall('GET', '/reports/dashboard', { cookie: mgrCookie });
    assert.equal(res.status, 200);
    assert.equal(res.body.total_orders, 2);
    assert.ok(store.counts.total <= 8, `dashboard used ${store.counts.total} store calls (budget 8, was 10)`);
  });

  test('a settings change is visible in the PATCH response itself and the next request', async () => {
    // The Wave 7 contract under memoization: per-request caching must
    // never serve the value a write just replaced — not later in the
    // same request, and not in the next one.
    const patched = await pcall('PATCH', '/settings', { cookie: mgrCookie, body: { login_attempts: 3 } });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.login_attempts, 3);
    const after = await pcall('GET', '/settings', { cookie: mgrCookie });
    assert.equal(after.body.login_attempts, 3);
    const restored = await pcall('PATCH', '/settings', { cookie: mgrCookie, body: { login_attempts: 5 } });
    assert.equal(restored.body.login_attempts, 5);
  });

  test('no caching across requests: a direct store change is seen by the next request', async () => {
    // The memoization is per-request or it is a bug: change the data
    // behind the app's back and the very next request must see it.
    const row = store._data.facility_settings.find((r) => r.id === 'facility');
    row.login_attempts = 9;
    const res = await pcall('GET', '/settings', { cookie: mgrCookie });
    assert.equal(res.status, 200);
    assert.equal(res.body.login_attempts, 9);
    row.login_attempts = 5;
  });

  test('POST /login on a fresh store (no demo manifest) stays within budget', async () => {
    const freshStore = countingStore(createMemoryStore());
    const freshApp = createApp(freshStore);
    const fcall = (method, path, { body } = {}) =>
      freshApp.handle({ method, url: `http://x/api${path}`, headers: {}, body: body || {} });
    const setup = await fcall('POST', '/setup', {
      body: { full_name: 'Mgr', login_name: 'mgr', email: 'mgr@example.invalid', password: 'long-enough' },
    });
    assert.equal(setup.status, 201);
    freshStore.reset();
    const res = await fcall('POST', '/login', { body: { login_name: 'mgr', password: 'long-enough' } });
    assert.equal(res.status, 200);
    // Wave 15 deliberate budget change: +1 for the login_success audit row.
    // Wave 16: the settings-row-only read trims one more call (no
    // demo-manifest derivation on the sign-in path), so the budget
    // tightens from 6 to the measured 5.
    assert.ok(freshStore.counts.total <= 5, `fresh-store login used ${freshStore.counts.total} store calls (budget 5, was 6 through Wave 15)`);
  });
});

// ---------- Wave 12: frontend storage resilience (source-level) ----------
// The live front page rendered in full with every button dead in
// browsers that refuse localStorage: app.js read it in the state
// literal — a top-level statement — the read threw, and the script
// stopped before any handler attached. This suite has no DOM harness
// for the frontend, so the checks are source-level by design: they
// pin the three properties the hotfix depends on.
describe('Wave 12 frontend resilience (source-level)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const boardSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'board.js'), 'utf8');
  const START = '// [safe-storage:start]';
  const END = '// [safe-storage:end]';
  function blockBounds(src) {
    const a = src.indexOf(START);
    const b = src.indexOf(END);
    assert.ok(a !== -1 && b > a, 'safe-storage helper block is present and marked');
    return [a, b + END.length];
  }
  function helperBlock(src) { const [a, b] = blockBounds(src); return src.slice(a, b); }
  function outsideHelper(src) { const [a, b] = blockBounds(src); return src.slice(0, a) + src.slice(b); }
  function loadHelper(src, storageStub) {
    const ctx = vm.createContext({ localStorage: storageStub });
    vm.runInContext(`${helperBlock(src)}\n;globalThis.__store = { storeGet, storeSet };`, ctx);
    return ctx.__store;
  }

  test('no bare localStorage access outside the safe-storage helper (app.js, board.js)', () => {
    for (const [name, src] of [['app.js', appSrc], ['board.js', boardSrc]]) {
      assert.ok(!/localStorage\s*\./.test(outsideHelper(src)), `${name} touches localStorage outside the helper`);
      assert.ok(src.includes("storeGet('rd-large-text')"), `${name} reads the text-size preference via storeGet`);
    }
    assert.ok(appSrc.includes("storeGet('rd-lang')"), 'app.js reads the language preference via storeGet');
    assert.ok(appSrc.includes("storeSet('rd-lang'"), 'app.js writes the language preference via storeSet');
    assert.ok(boardSrc.includes("storeSet('rd-large-text'"), 'board.js writes the text-size preference via storeSet');
  });

  test('sign-in handler registers before the boot sequence is invoked', () => {
    const loginAt = appSrc.indexOf("$('login-btn').addEventListener");
    const bootAt = appSrc.lastIndexOf('boot();');
    assert.ok(loginAt !== -1, 'login handler registration is present');
    assert.ok(bootAt !== -1, 'boot invocation is present');
    assert.ok(loginAt < bootAt, 'the login handler must attach before boot() runs');
  });

  test('storage helper falls back to session memory when localStorage throws', () => {
    const throwing = {
      getItem() { throw new Error('storage denied'); },
      setItem() { throw new Error('storage denied'); },
    };
    for (const src of [appSrc, boardSrc]) {
      const { storeGet, storeSet } = loadHelper(src, throwing);
      assert.equal(storeGet('rd-lang'), null, 'missing key falls back to the default');
      assert.equal(storeGet('rd-lang', 'en'), 'en', 'missing key returns the caller fallback');
      storeSet('rd-lang', 'es');
      assert.equal(storeGet('rd-lang'), 'es', 'a refused write is still readable for the session');
      storeSet('rd-large-text', '1');
      assert.equal(storeGet('rd-large-text'), '1');
    }
  });

  test('storage helper uses healthy localStorage exactly as before', () => {
    const backing = new Map();
    const healthy = {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => backing.set(k, String(v)),
    };
    const { storeGet, storeSet } = loadHelper(appSrc, healthy);
    storeSet('rd-lang', 'es');
    assert.equal(backing.get('rd-lang'), 'es', 'writes reach the real store under the same key');
    backing.set('rd-large-text', '1');
    assert.equal(storeGet('rd-large-text'), '1', 'values already in the real store are read back');
    assert.equal(storeGet('rd-lang'), 'es');
  });
});

// ---------- Wave 13: self-healing service worker; Wave 16: beacon retired (source-level) ----------
// Wave 13 rebuilt the worker self-healing — it deletes every existing
// cache on install and serves pages and code network-first, so a bad
// cached script can never be served twice — and added a two-stage
// build stamp (an inline beacon plus a boot-time append) so the page
// could report where execution stopped. The stamp did its job: it
// isolated the fault, Wave 14 fixed the root cause (a shared-scope
// name collision, now pinned by the Wave 14 tests), and the incident
// is closed. Wave 16 retires the beacon — the owner's correction
// takes diagnostic text off the sign-in screen for good — while the
// self-healing worker stays. As with Wave 12, this suite has no DOM
// or worker harness for the frontend, so the checks are source-level
// by design.
describe('Wave 13 self-healing worker + Wave 16 beacon retirement (source-level)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const swSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');

  test('Wave 16: the build stamp and inline beacon are retired from the sign-in view', () => {
    assert.ok(!indexSrc.includes('build-stamp'), 'no build-stamp element remains in index.html');
    assert.ok(!indexSrc.includes('__rdInline'), 'the inline beacon script is gone');
    assert.ok(!indexSrc.includes('page code OK'), 'no stamp text remains in index.html');
    assert.ok(!appSrc.includes('app code OK'), 'app.js no longer appends a stamp stage');
    assert.ok(!appSrc.includes('build-stamp'), 'app.js no longer looks the stamp element up');
  });

  test('Wave 16: the sign-in view carries no demo-login hints', () => {
    assert.ok(!indexSrc.includes('Demo logins'), 'the demo-login hint line is gone');
    assert.ok(!indexSrc.includes('demo-manager'), 'no demo password is printed on the sign-in view');
    assert.ok(!indexSrc.includes('demo-server'), 'no demo password is printed on the sign-in view');
    assert.ok(!indexSrc.includes('demo-kitchen'), 'no demo password is printed on the sign-in view');
    assert.ok(!indexSrc.includes('demo-kiosk'), 'no demo password is printed on the sign-in view');
  });

  test('Wave 16: the sign-in view is sign-in plus the recovery entry; setup stands apart', () => {
    assert.ok(indexSrc.includes('Login name or email'), 'the identifier field accepts a login name or an email');
    assert.ok(indexSrc.includes('id="forgot-btn"'), 'the forgot-password entry remains on the sign-in view');
    assert.ok(indexSrc.includes('id="reset-box"'), 'the single recovery view remains');
    assert.ok(indexSrc.includes('class="setup-box"'), 'the one-time setup form carries its separated styling');
    assert.ok(indexSrc.includes('One-time setup'), 'the one-time setup form is labeled as such');
  });

  test('service worker deletes every cache on install before precaching', () => {
    // Phase 2: the shell bumped v17 → v18 with the Phase 2 client.
    // Phase 3 (deliberate edit): the shell bumped v18 → v19 with the
    // Phase 3 client (floor plan, live polling, offline drafts).
    // Phase 4 (deliberate edit): the shell bumped v19 → v20 with the
    // Phase 4 client (kiosk mode, family view, manager Family tab).
    assert.ok(swSrc.includes("const CACHE = 'residine-shell-v20';"), 'the cache name is residine-shell-v20');
    const installAt = swSrc.indexOf("addEventListener('install'");
    const deleteAllAt = swSrc.indexOf('keys.map((k) => caches.delete(k))', installAt);
    const precacheAt = swSrc.indexOf('c.addAll(SHELL)', installAt);
    const skipAt = swSrc.indexOf('self.skipWaiting()', installAt);
    assert.ok(installAt !== -1 && deleteAllAt > installAt, 'install deletes every existing cache');
    assert.ok(precacheAt > deleteAllAt, 'the shell precaches only after the flush');
    assert.ok(skipAt > installAt, 'install still calls skipWaiting');
    assert.ok(swSrc.includes('A failed precache must never wedge the site'),
      'the precache failure path is present, so a failed precache cannot wedge the site');
  });

  test('service worker activates by deleting non-current caches and claiming clients', () => {
    const activateAt = swSrc.indexOf("addEventListener('activate'");
    assert.ok(activateAt !== -1, 'an activate handler exists');
    assert.ok(swSrc.indexOf('k !== CACHE', activateAt) > activateAt,
      'activate deletes every cache whose name is not the current one');
    assert.ok(swSrc.indexOf('self.clients.claim()', activateAt) > activateAt,
      'activate claims clients');
  });

  test('service worker is network-first for pages and code, API always live', () => {
    assert.ok(swSrc.includes("e.request.mode === 'navigate'"), 'navigations are treated as page requests');
    for (const ext of ["'.js'", "'.html'", "'.css'"]) {
      assert.ok(swSrc.includes(`url.pathname.endsWith(${ext})`), `${ext} requests are network-first`);
    }
    assert.ok(swSrc.includes('const fresh = await fetch(e.request);'), 'the network is tried first');
    assert.ok(swSrc.includes('c.put(e.request, fresh.clone())'), 'a fresh success refreshes the cache copy');
    assert.ok(swSrc.includes('const hit = await caches.match(e.request);'),
      'the cache is only the fallback when the network fails');
    assert.ok(swSrc.includes("if (url.pathname.startsWith('/api/')) return;"), 'API requests still bypass the worker');
  });
});

// ---------- Wave 17: the public front page (source-level) ----------
// Wave 17 turns the signed-out view into a real product front page at
// the owner's direction (Dec 31, 2026): the Wave 8 hero and the
// Wave 16 sign-in card stay on top; below them the page presents the
// product — the problem it replaces, the real feature set, a
// five-step how-it-works, and the roles it serves. The pins below
// hold the honesty lines the owner set: the front page never frames
// the product as a demo, names only features that exist, carries no
// account-management surface (Wave 16 placement rule), and reuses
// the artwork already in the app, lazily loaded. The inside-app demo
// labeling (banner, loader) is a different surface and must stay —
// the last test pins that it did.
describe('Wave 17 public front page (source-level)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const loginAt = indexSrc.indexOf('<main id="view-login"');
  const loginEnd = indexSrc.indexOf('</main>', loginAt);
  const frontSrc = indexSrc.slice(loginAt, loginEnd);
  const sectionsAt = frontSrc.indexOf('id="front-problem"');
  const sectionsSrc = frontSrc.slice(sectionsAt);

  test('the front page presents the product: problem, features, how-it-works, who-it-serves', () => {
    for (const id of ['front-problem', 'front-features', 'front-how', 'front-who']) {
      assert.ok(frontSrc.includes(`id="${id}"`), `the ${id} section exists on the front page`);
    }
    assert.ok(frontSrc.includes('class="front-nav"'), 'an in-page front nav links the sections');
    assert.ok(frontSrc.includes('class="front-footer"'), 'the front page closes with a footer');
  });

  test('the features section names the real feature set', () => {
    for (const name of ['Resident lookup', 'Seat-by-seat tables', 'Dietary hard stops', 'One-tap send',
      'Live kitchen display', 'Live status, sent to served', 'Meal plans that enforce themselves',
      'Pre-orders and menu cycles', 'manager backend']) {
      assert.ok(sectionsSrc.includes(name), `the features section names "${name}"`);
    }
  });

  test('the how-it-works section walks the real five-step flow', () => {
    for (const step of ['Sign in', 'Build the table', 'Take the order', 'Send with one tap', 'The kitchen works the ticket']) {
      assert.ok(sectionsSrc.includes(step), `how-it-works includes "${step}"`);
    }
    assert.equal((sectionsSrc.match(/class="front-step-n"/g) || []).length, 5, 'exactly five numbered steps');
  });

  test('the who-it-serves section covers servers, kitchen, and managers', () => {
    for (const role of ['<h3>Servers</h3>', '<h3>Kitchen</h3>', '<h3>Managers</h3>']) {
      assert.ok(sectionsSrc.includes(role), `who-it-serves includes ${role}`);
    }
  });

  test('the sign-in card is unchanged Wave 16 behavior on the front page', () => {
    for (const id of ['login-name', 'login-pass', 'login-btn', 'forgot-btn', 'reset-box', 'totp-box', 'setup-box']) {
      assert.ok(frontSrc.includes(`id="${id}"`), `the sign-in surface still carries #${id}`);
    }
    assert.ok(frontSrc.includes('Login name or email'), 'the identifier still accepts a login name or an email');
  });

  test('nothing on the front page frames the product as a demo', () => {
    assert.ok(!/demo/i.test(frontSrc), 'the signed-out view contains no demo wording at all');
  });

  test('the front sections carry no account-management surface', () => {
    assert.ok(!sectionsSrc.includes('<input'), 'no form fields below the sign-in card');
    assert.ok(!sectionsSrc.includes('<form'), 'no forms below the sign-in card');
    assert.ok(!sectionsSrc.includes('account-pw') && !sectionsSrc.includes('account-email')
      && !sectionsSrc.includes('account-totp'), 'no My Account controls leak onto the front page');
  });

  test('the front page reuses the app artwork, lazily, and hotlinks nothing', () => {
    for (const img of ['period-breakfast.webp', 'period-lunch.webp', 'period-dinner.webp']) {
      assert.ok(frontSrc.includes(`/img/${img}`), `the front page reuses ${img}`);
    }
    assert.equal((frontSrc.match(/loading="lazy"/g) || []).length, 3, 'the three period images load lazily');
    assert.ok(!frontSrc.includes('src="http'), 'no external or hotlinked image is on the front page');
  });

  test('inside the app, the demo-data honesty labeling is untouched', () => {
    assert.ok(indexSrc.includes('id="demo-banner"'), 'the demo-data banner element remains in the app shell');
    assert.ok(indexSrc.includes('Demo data — fictional residents, staff, and menus for demonstration only.'),
      'the banner still labels seeded data as fictional, inside the app');
  });
});

// ---------- Wave 14: the shared-scope collision that killed the page ----------
// Root cause of the dead sign-in page (found Dec 29, 2026 by the Wave 13
// beacon): viewkit.js declared a top-level `const api` and app.js declares
// `async function api(...)`. Classic scripts share ONE global scope in a
// browser, so app.js died at parse with "Identifier 'api' has already been
// declared" — no handler ever attached, while every per-file check passed.
// These tests pin the property whose absence hid the bug for five waves:
// the files that share a page must parse TOGETHER, in one scope.
describe('Wave 14 shared-scope safety (the api collision)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const pub = (...p) => fs.readFileSync(path.join(__dirname, '..', 'public', ...p), 'utf8');

  test('viewkit.js + app.js parse together in a single shared scope', () => {
    const combined = pub('viewkit.js') + '\n;\n' + pub('app.js');
    assert.doesNotThrow(() => new Function(combined), /already been declared/);
  });

  test('no top-level name is declared by both viewkit.js and app.js', () => {
    const names = (src) => new Set([...src.matchAll(/^(?:const|let|class|var|function|async function)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]));
    const vk = names(pub('viewkit.js'));
    const collisions = [...names(pub('app.js'))].filter((n) => vk.has(n));
    assert.deepEqual(collisions, []);
  });

  test('viewkit exposes its helpers as viewkitApi / window.ResiView, never a bare global `api`', () => {
    const vk = pub('viewkit.js');
    assert.ok(!/^const api\s*=/m.test(vk), 'viewkit must not declare a top-level const api');
    assert.ok(vk.includes('window.ResiView = viewkitApi'));
  });
});

// ---------- Wave 15: account & security center ----------
describe('Wave 15 account & security center', () => {
  const totpLib = require('../lib/totp');
  function makeApp(mailer) {
    const store = createMemoryStore(buildSeed());
    return { a: createApp(store, mailer ? { mailer } : {}), store };
  }
  async function callA(a, method, path, { cookie, body } = {}) {
    return a.handle({ method, url: `http://x/api${path}`, headers: cookie ? { cookie } : {}, body: body || {} });
  }
  async function loginA(a, login_name, password) {
    const res = await callA(a, 'POST', '/login', { body: { login_name, password } });
    assert.equal(res.status, 200, `login ${login_name}: ${JSON.stringify(res.body)}`);
    return res.headers['Set-Cookie'].split(';')[0];
  }
  const currentCode = (secret) => totpLib.totp(secret);
  const wrongCodeFor = (secret) => (currentCode(secret) === '000000' ? '111111' : '000000');
  async function enrollAndActivate(a, cookie) {
    const enr = await callA(a, 'POST', '/my-account/totp/enroll', { cookie, body: {} });
    assert.equal(enr.status, 200, JSON.stringify(enr.body));
    const act = await callA(a, 'POST', '/my-account/totp/activate', { cookie, body: { code: currentCode(enr.body.secret) } });
    assert.equal(act.status, 200, JSON.stringify(act.body));
    return enr.body;
  }

  test('TOTP matches the RFC 6238 Appendix B SHA-1 test vectors', () => {
    // The RFC publishes 8-digit codes; the suite asks the module for
    // 8 digits so the comparison is exact, digit for digit. (The
    // production default is 6 digits — the last six of these.)
    const secret = totpLib.base32Encode(Buffer.from('12345678901234567890', 'ascii'));
    const vectors = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];
    for (const [t, expected] of vectors) assert.equal(totpLib.totp(secret, { at: t * 1000, digits: 8 }), expected, `T=${t}`);
  });

  test('base32 round-trips, verifyTotp rejects a wrong code, recovery codes normalize', () => {
    const s = totpLib.generateSecret();
    assert.equal(s.length, 32);
    assert.equal(totpLib.verifyTotp(s, currentCode(s)), true);
    assert.equal(totpLib.verifyTotp(s, wrongCodeFor(s)), false);
    const rc = totpLib.generateRecoveryCode();
    assert.match(rc, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    assert.equal(totpLib.normalizeRecoveryCode(rc.toLowerCase().replace('-', ' ')), rc.replace('-', ''));
  });

  test('change my password: wrong current is 401; right current works and revokes other sessions only', async () => {
    const { a } = makeApp();
    const c1 = await loginA(a, 'ava', 'demo-server');
    const c2 = await loginA(a, 'ava', 'demo-server');
    assert.equal((await callA(a, 'POST', '/my-account/password', { cookie: c1, body: { current_password: 'nope-nope', new_password: 'brand-new-pass-1' } })).status, 401);
    assert.equal((await callA(a, 'POST', '/my-account/password', { cookie: c1, body: { current_password: 'demo-server', new_password: 'brand-new-pass-1' } })).status, 200);
    assert.equal((await callA(a, 'GET', '/me', { cookie: c1 })).status, 200, 'the changing session survives');
    assert.equal((await callA(a, 'GET', '/me', { cookie: c2 })).status, 401, 'the other session is revoked');
    await loginA(a, 'ava', 'brand-new-pass-1');
    assert.equal((await callA(a, 'POST', '/login', { body: { login_name: 'ava', password: 'demo-server' } })).status, 401);
    const mgr = await loginA(a, 'manager', 'demo-manager');
    const audit = await callA(a, 'GET', '/audit', { cookie: mgr });
    assert.ok(audit.body.some((r) => r.action === 'password_changed'));
    assert.ok(audit.body.some((r) => r.action === 'login_success'));
    assert.ok(audit.body.some((r) => r.action === 'login_failure'));
  });

  test('change my email validates, lowercases, and audits', async () => {
    const { a } = makeApp();
    const c = await loginA(a, 'ava', 'demo-server');
    assert.equal((await callA(a, 'POST', '/my-account/email', { cookie: c, body: { email: 'not-an-email' } })).status, 400);
    const ok = await callA(a, 'POST', '/my-account/email', { cookie: c, body: { email: 'Ava.New@Example.ORG' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.email, 'ava.new@example.org');
    const mgr = await loginA(a, 'manager', 'demo-manager');
    const audit = await callA(a, 'GET', '/audit', { cookie: mgr });
    assert.ok(audit.body.some((r) => r.action === 'email_changed'));
  });

  test('password policy is enforced at setup, staff create, and change-my-password (incl. a raised minimum)', async () => {
    const { a } = makeApp();
    const mgr = await loginA(a, 'manager', 'demo-manager');
    assert.equal((await callA(a, 'POST', '/staff', { cookie: mgr, body: { full_name: 'Short Pass', login_name: 'shorty', password: 'short', role: 'server' } })).status, 400);
    const ava = await loginA(a, 'ava', 'demo-server');
    assert.equal((await callA(a, 'POST', '/my-account/password', { cookie: ava, body: { current_password: 'demo-server', new_password: 'short' } })).status, 400);
    const patched = await callA(a, 'PATCH', '/settings', { cookie: mgr, body: { password_min_length: 12 } });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.password_min_length, 12);
    assert.equal((await callA(a, 'POST', '/my-account/password', { cookie: ava, body: { current_password: 'demo-server', new_password: 'ten-chars!' } })).status, 400);
    assert.equal((await callA(a, 'POST', '/my-account/password', { cookie: ava, body: { current_password: 'demo-server', new_password: 'twelve-chars' } })).status, 200);
    assert.equal((await callA(a, 'PATCH', '/settings', { cookie: mgr, body: { password_min_length: 7 } })).status, 400);
    assert.equal((await callA(a, 'PATCH', '/settings', { cookie: mgr, body: { password_min_length: 21 } })).status, 400);
    const fresh = createApp(createMemoryStore());
    const shortSetup = await fresh.handle({ method: 'POST', url: 'http://x/api/setup', headers: {}, body: { full_name: 'Owner One', login_name: 'owner1', email: 'o@example.org', password: 'short' } });
    assert.equal(shortSetup.status, 400);
    const goodSetup = await fresh.handle({ method: 'POST', url: 'http://x/api/setup', headers: {}, body: { full_name: 'Owner One', login_name: 'owner1', email: 'o@example.org', password: 'long-enough-1' } });
    assert.equal(goodSetup.status, 201);
  });

  test('password policy is enforced on the emailed-code reset, and a policy refusal does not consume the code', async () => {
    const outbox = [];
    const mailer = { configured: true, from: 'r@example.org', sendPasswordReset: async ({ to, code }) => { outbox.push({ to, code }); return { sent: true }; } };
    const { a } = makeApp(mailer);
    await callA(a, 'POST', '/password-reset/request', { body: { login_name: 'ava' } });
    assert.equal(outbox.length, 1);
    assert.equal((await callA(a, 'POST', '/password-reset/confirm', { body: { login_name: 'ava', code: outbox[0].code, new_password: 'short' } })).status, 400);
    const okReset = await callA(a, 'POST', '/password-reset/confirm', { body: { login_name: 'ava', code: outbox[0].code, new_password: 'long-enough-2' } });
    assert.equal(okReset.status, 200, JSON.stringify(okReset.body));
  });

  test('2FA: enrollment, challenged sign-in, wrong codes burn the challenge, recovery code is single-use', async () => {
    const { a } = makeApp();
    const c = await loginA(a, 'ava', 'demo-server');
    const enr = await enrollAndActivate(a, c);
    assert.equal(enr.recovery_codes.length, 10);
    assert.match(enr.otpauth_url, /^otpauth:\/\/totp\/ResiDine/);
    const step1 = await callA(a, 'POST', '/login', { body: { login_name: 'ava', password: 'demo-server' } });
    assert.equal(step1.status, 200);
    assert.equal(step1.body.two_factor_required, true);
    assert.ok(step1.body.challenge_token);
    assert.equal(step1.headers['Set-Cookie'], undefined, 'no session cookie is issued before the code');
    for (let i = 0; i < 5; i++) {
      assert.equal((await callA(a, 'POST', '/login/totp', { body: { challenge_token: step1.body.challenge_token, code: wrongCodeFor(enr.secret) } })).status, 401);
    }
    assert.equal((await callA(a, 'POST', '/login/totp', { body: { challenge_token: step1.body.challenge_token, code: currentCode(enr.secret) } })).status, 401, 'a burned challenge refuses even the right code');
    const step2 = await callA(a, 'POST', '/login', { body: { login_name: 'ava', password: 'demo-server' } });
    const done = await callA(a, 'POST', '/login/totp', { body: { challenge_token: step2.body.challenge_token, code: currentCode(enr.secret) } });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.ok(done.headers['Set-Cookie']);
    const step3 = await callA(a, 'POST', '/login', { body: { login_name: 'ava', password: 'demo-server' } });
    assert.equal((await callA(a, 'POST', '/login/totp', { body: { challenge_token: step3.body.challenge_token, code: enr.recovery_codes[0] } })).status, 200);
    const step4 = await callA(a, 'POST', '/login', { body: { login_name: 'ava', password: 'demo-server' } });
    assert.equal((await callA(a, 'POST', '/login/totp', { body: { challenge_token: step4.body.challenge_token, code: enr.recovery_codes[0] } })).status, 401, 'a used recovery code never works twice');
    const mgr = await loginA(a, 'manager', 'demo-manager');
    const audit = await callA(a, 'GET', '/audit', { cookie: mgr });
    assert.ok(audit.body.some((r) => r.action === 'totp_enrolled'));
    assert.ok(audit.body.some((r) => r.action === 'recovery_code_used'));
  });

  test('manager can reset a staff member 2FA (lockout rescue); the staff list never carries the secret', async () => {
    const { a } = makeApp();
    const avaC = await loginA(a, 'ava', 'demo-server');
    await enrollAndActivate(a, avaC);
    const mgr = await loginA(a, 'manager', 'demo-manager');
    const avaRow = (await callA(a, 'GET', '/staff', { cookie: mgr })).body.find((s) => s.login_name === 'ava');
    assert.equal(avaRow.totp_enabled, true);
    assert.equal(avaRow.totp_secret, undefined);
    assert.equal((await callA(a, 'POST', `/staff/${avaRow.id}/totp-reset`, { cookie: mgr, body: {} })).status, 200);
    await loginA(a, 'ava', 'demo-server');
    const benC = await loginA(a, 'ben', 'demo-server');
    assert.equal((await callA(a, 'POST', `/staff/${avaRow.id}/totp-reset`, { cookie: benC, body: {} })).status, 403);
    const audit = await callA(a, 'GET', '/audit', { cookie: mgr });
    assert.ok(audit.body.some((r) => r.action === 'totp_reset'));
  });

  test('turning off my own 2FA requires my current password', async () => {
    const { a } = makeApp();
    const c = await loginA(a, 'ava', 'demo-server');
    await enrollAndActivate(a, c);
    assert.equal((await callA(a, 'POST', '/my-account/totp/disable', { cookie: c, body: { current_password: 'wrong-password' } })).status, 401);
    assert.equal((await callA(a, 'POST', '/my-account/totp/disable', { cookie: c, body: { current_password: 'demo-server' } })).status, 200);
    await loginA(a, 'ava', 'demo-server');
    const mgr = await loginA(a, 'manager', 'demo-manager');
    const audit = await callA(a, 'GET', '/audit', { cookie: mgr });
    assert.ok(audit.body.some((r) => r.action === 'totp_disabled'));
  });

  test('locked accounts: listed with counts, unlock is manager-only and restores sign-in', async () => {
    const { a } = makeApp();
    for (let i = 0; i < 5; i++) await callA(a, 'POST', '/login', { body: { login_name: 'ava', password: 'wrong-password' } });
    assert.equal((await callA(a, 'POST', '/login', { body: { login_name: 'ava', password: 'demo-server' } })).status, 423);
    const mgr = await loginA(a, 'manager', 'demo-manager');
    const list = await callA(a, 'GET', '/staff/locked', { cookie: mgr });
    assert.equal(list.status, 200);
    const row = list.body.find((s) => s.login_name === 'ava');
    assert.ok(row, 'ava is listed as locked');
    assert.equal(row.failed_attempts, 5);
    const benC = await loginA(a, 'ben', 'demo-server');
    assert.equal((await callA(a, 'GET', '/staff/locked', { cookie: benC })).status, 403);
    assert.equal((await callA(a, 'POST', `/staff/${row.id}/unlock`, { cookie: benC, body: {} })).status, 403);
    assert.equal((await callA(a, 'POST', `/staff/${row.id}/unlock`, { cookie: mgr, body: {} })).status, 200);
    await loginA(a, 'ava', 'demo-server');
    const audit = await callA(a, 'GET', '/audit', { cookie: mgr });
    assert.ok(audit.body.some((r) => r.action === 'account_unlocked'));
  });

  test('security_center off: enrollment closes and 2FA accounts sign in with the password alone', async () => {
    const { a } = makeApp();
    const c = await loginA(a, 'ava', 'demo-server');
    await enrollAndActivate(a, c);
    const mgr = await loginA(a, 'manager', 'demo-manager');
    assert.equal((await callA(a, 'PATCH', '/settings', { cookie: mgr, body: { features: { security_center: false } } })).status, 200);
    const res = await callA(a, 'POST', '/login', { body: { login_name: 'ava', password: 'demo-server' } });
    assert.equal(res.status, 200);
    assert.equal(res.body.two_factor_required, undefined);
    assert.ok(res.headers['Set-Cookie']);
    const benC = await loginA(a, 'ben', 'demo-server');
    assert.equal((await callA(a, 'POST', '/my-account/totp/enroll', { cookie: benC, body: {} })).status, 403);
  });

  test('demo visitor: manager creates the login; it reads the app but every change is refused', async () => {
    const { a } = makeApp();
    const mgr = await loginA(a, 'manager', 'demo-manager');
    const created = await callA(a, 'POST', '/staff/demo-account', { cookie: mgr, body: {} });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.login_name, 'demo');
    assert.ok(created.body.password, 'the shareable password is returned once, in this response');
    assert.equal(created.body.is_owner, false);
    assert.equal((await callA(a, 'POST', '/staff', { cookie: mgr, body: { full_name: 'Second Demo', login_name: 'demo2', password: 'long-enough-1', role: 'demo' } })).status, 400, 'no second demo account via generic create');
    const demo = await loginA(a, 'demo', created.body.password);
    for (const p of ['/me', '/settings', '/orders?scope=floor', '/menu', '/residents', '/reports/dashboard', '/reports/summary']) {
      const r = await callA(a, 'GET', p, { cookie: demo });
      assert.equal(r.status, 200, `demo GET ${p}: ${JSON.stringify(r.body)}`);
    }
    for (const p of ['/staff', '/features', '/audit', '/reports/export.csv', '/reports/statements.csv']) {
      const r = await callA(a, 'GET', p, { cookie: demo });
      assert.equal(r.status, 403, `demo GET ${p} should be 403`);
    }
    const mutations = [
      ['POST', '/orders', {}], ['POST', '/residents', { first_name: 'X' }], ['POST', '/menu', {}],
      ['PATCH', '/settings', { alcohol_enabled: false }], ['PATCH', '/features', { kiosk_ordering: false }],
      ['POST', '/my-account/password', { current_password: 'x', new_password: 'long-enough-1' }],
      ['POST', '/my-account/email', { email: 'd@example.org' }],
      ['POST', '/my-account/totp/enroll', {}], ['POST', '/demo-data/load', {}], ['POST', '/staff', {}],
      ['POST', '/staff/demo-account', {}],
    ];
    for (const [m, p, b] of mutations) {
      const r = await callA(a, m, p, { cookie: demo, body: b });
      assert.equal(r.status, 403, `demo ${m} ${p} should be 403, got ${r.status}`);
    }
    const myAccount = await callA(a, 'GET', '/my-account', { cookie: demo });
    assert.equal(myAccount.status, 200);
    assert.equal(myAccount.body.login_name, 'demo');
    assert.ok(!JSON.stringify(myAccount.body).includes('manager@example.invalid'), 'the demo view never exposes another account');
    const reset = await callA(a, 'POST', '/staff/demo-account', { cookie: mgr, body: { password: 'visitor-pass-9' } });
    assert.equal(reset.status, 200);
    assert.equal((await callA(a, 'POST', '/login', { body: { login_name: 'demo', password: created.body.password } })).status, 401);
    await loginA(a, 'demo', 'visitor-pass-9');
  });

  test('owner account: setup marks it; no other account can touch its credentials', async () => {
    const a = createApp(createMemoryStore());
    const setup = await callA(a, 'POST', '/setup', { body: { full_name: 'Owner One', login_name: 'owner1', email: 'owner@example.org', password: 'owner-pass-123' } });
    assert.equal(setup.status, 201, JSON.stringify(setup.body));
    assert.equal(setup.body.is_owner, true);
    const owner = await loginA(a, 'owner1', 'owner-pass-123');
    const second = await callA(a, 'POST', '/staff', { cookie: owner, body: { full_name: 'Second Manager', login_name: 'mgr2', password: 'manager-pass-2', role: 'manager' } });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    const mgr2 = await loginA(a, 'mgr2', 'manager-pass-2');
    assert.equal((await callA(a, 'PATCH', `/staff/${setup.body.id}`, { cookie: mgr2, body: { password: 'hijacked-pass-1' } })).status, 403);
    assert.equal((await callA(a, 'PATCH', `/staff/${setup.body.id}`, { cookie: mgr2, body: { email: 'evil@example.org' } })).status, 403);
    assert.equal((await callA(a, 'POST', `/staff/${setup.body.id}/totp-reset`, { cookie: mgr2, body: {} })).status, 403);
    assert.equal((await callA(a, 'PATCH', `/staff/${setup.body.id}`, { cookie: owner, body: { password: 'another-pass-123' } })).status, 403, 'not even the owner uses the staff screen for the owner account');
    await loginA(a, 'owner1', 'owner-pass-123');
  });

  test('owner password change requires the authenticator code once 2FA is on', async () => {
    const a = createApp(createMemoryStore());
    await callA(a, 'POST', '/setup', { body: { full_name: 'Owner One', login_name: 'owner1', email: 'owner@example.org', password: 'owner-pass-123' } });
    const owner = await loginA(a, 'owner1', 'owner-pass-123');
    const enr = await enrollAndActivate(a, owner);
    const acct = await callA(a, 'GET', '/my-account', { cookie: owner });
    assert.equal(acct.body.owner_second_factor, 'totp');
    const noCode = await callA(a, 'POST', '/my-account/password', { cookie: owner, body: { current_password: 'owner-pass-123', new_password: 'owner-pass-456' } });
    assert.equal(noCode.status, 403);
    assert.equal(noCode.body.second_factor, 'totp');
    assert.equal((await callA(a, 'POST', '/my-account/password', { cookie: owner, body: { current_password: 'owner-pass-123', new_password: 'owner-pass-456', second_factor: wrongCodeFor(enr.secret) } })).status, 403);
    const ok = await callA(a, 'POST', '/my-account/password', { cookie: owner, body: { current_password: 'owner-pass-123', new_password: 'owner-pass-456', second_factor: currentCode(enr.secret) } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const step = await callA(a, 'POST', '/login', { body: { login_name: 'owner1', password: 'owner-pass-456' } });
    assert.equal(step.body.two_factor_required, true, 'sign-in with the new password still asks for the code');
  });

  test('owner password change falls back to an emailed code when 2FA is off; blocked when mail cannot be sent', async () => {
    const outbox = [];
    const mailer = { configured: true, from: 'r@example.org', sendSecurityCode: async ({ to, code }) => { outbox.push({ to, code }); return { sent: true }; }, sendPasswordReset: async () => ({ sent: true }) };
    const a = createApp(createMemoryStore(), { mailer });
    await callA(a, 'POST', '/setup', { body: { full_name: 'Owner One', login_name: 'owner1', email: 'owner@example.org', password: 'owner-pass-123' } });
    const owner = await loginA(a, 'owner1', 'owner-pass-123');
    const acct = await callA(a, 'GET', '/my-account', { cookie: owner });
    assert.equal(acct.body.owner_second_factor, 'email');
    const noCode = await callA(a, 'POST', '/my-account/password', { cookie: owner, body: { current_password: 'owner-pass-123', new_password: 'owner-pass-456' } });
    assert.equal(noCode.status, 403);
    assert.equal(noCode.body.second_factor, 'email');
    const sent = await callA(a, 'POST', '/my-account/password/code-request', { cookie: owner, body: {} });
    assert.equal(sent.status, 200);
    assert.equal(sent.body.sent, true);
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].to, 'owner@example.org');
    const ok = await callA(a, 'POST', '/my-account/password', { cookie: owner, body: { current_password: 'owner-pass-123', new_password: 'owner-pass-456', second_factor: outbox[0].code } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const owner2 = await loginA(a, 'owner1', 'owner-pass-456');
    assert.equal((await callA(a, 'POST', '/my-account/password', { cookie: owner2, body: { current_password: 'owner-pass-456', new_password: 'owner-pass-789', second_factor: outbox[0].code } })).status, 403, 'the emailed code never works twice');
    const a2 = createApp(createMemoryStore());
    await callA(a2, 'POST', '/setup', { body: { full_name: 'Owner Two', login_name: 'owner2', email: 'owner2@example.org', password: 'owner-pass-123' } });
    const ownerB = await loginA(a2, 'owner2', 'owner-pass-123');
    const acctB = await callA(a2, 'GET', '/my-account', { cookie: ownerB });
    assert.equal(acctB.body.owner_second_factor, 'none');
    const blocked = await callA(a2, 'POST', '/my-account/password', { cookie: ownerB, body: { current_password: 'owner-pass-123', new_password: 'owner-pass-456', second_factor: '123456' } });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.second_factor, 'none');
    const reqB = await callA(a2, 'POST', '/my-account/password/code-request', { cookie: ownerB, body: {} });
    assert.equal(reqB.status, 200);
    assert.equal(reqB.body.sent, false);
    assert.equal(reqB.body.mail_configured, false);
  });
});

// ---------- Wave 16: sign-in & account-structure correction ----------
// The owner's correction (December 30, 2026): the front page is
// sign-in only — account things live inside the app. The sign-in
// identifier now accepts the account's login name OR its email
// address (the benchmark pattern), resolved server-side with the
// same lockout, failure counting, and audit behavior either way.
describe('Wave 16 sign-in correction', () => {
  function makeApp16() {
    const store = createMemoryStore(buildSeed());
    return { a: createApp(store), store };
  }
  async function call16(a, method, path, { cookie, body } = {}) {
    return a.handle({ method, url: `http://x/api${path}`, headers: cookie ? { cookie } : {}, body: body || {} });
  }

  test('sign in by email address works and lands on the same account', async () => {
    const { a } = makeApp16();
    const res = await call16(a, 'POST', '/login', { body: { login_name: 'ava@example.invalid', password: 'demo-server' } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.full_name, 'Ava (Demo Server)');
    const cookie = res.headers['Set-Cookie'].split(';')[0];
    const me = await call16(a, 'GET', '/me', { cookie });
    assert.equal(me.status, 200);
    assert.equal(me.body.email, 'ava@example.invalid');
  });

  test('sign in by email is case-insensitive and trims whitespace', async () => {
    const { a } = makeApp16();
    const res = await call16(a, 'POST', '/login', { body: { login_name: '  Ava@Example.INVALID ', password: 'demo-server' } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.full_name, 'Ava (Demo Server)');
  });

  test('sign in by login name still works; the identifier alias is accepted', async () => {
    const { a } = makeApp16();
    const byName = await call16(a, 'POST', '/login', { body: { login_name: 'ava', password: 'demo-server' } });
    assert.equal(byName.status, 200);
    const byAlias = await call16(a, 'POST', '/login', { body: { identifier: 'ava@example.invalid', password: 'demo-server' } });
    assert.equal(byAlias.status, 200, JSON.stringify(byAlias.body));
  });

  test('a wrong password given by email counts toward the same lockout', async () => {
    const { a } = makeApp16();
    for (let i = 0; i < 5; i++) {
      const r = await call16(a, 'POST', '/login', { body: { login_name: 'ben@example.invalid', password: 'nope-nope' } });
      assert.ok([401, 423].includes(r.status), `attempt ${i + 1}: ${r.status}`);
    }
    const locked = await call16(a, 'POST', '/login', { body: { login_name: 'ben', password: 'demo-server' } });
    assert.equal(locked.status, 423, 'failures recorded by email lock the account for login-name sign-in too');
  });

  test('an email shared by two accounts signs nobody in', async () => {
    const store = createMemoryStore();
    const a = createApp(store);
    const hash = auth.hashPassword('shared-pass-1');
    await store.insert('staff_accounts', { full_name: 'One', login_name: 'one', email: 'shared@example.org', password_hash: hash, role: 'server', active: true, failed_attempts: 0, locked_until: null });
    await store.insert('staff_accounts', { full_name: 'Two', login_name: 'two', email: 'shared@example.org', password_hash: hash, role: 'server', active: true, failed_attempts: 0, locked_until: null });
    const res = await call16(a, 'POST', '/login', { body: { login_name: 'shared@example.org', password: 'shared-pass-1' } });
    assert.equal(res.status, 401, 'an ambiguous email is treated as a login-name attempt');
    assert.equal(res.headers['Set-Cookie'], undefined, 'no session is issued');
    // Each account still signs in by its own login name.
    assert.equal((await call16(a, 'POST', '/login', { body: { login_name: 'one', password: 'shared-pass-1' } })).status, 200);
    assert.equal((await call16(a, 'POST', '/login', { body: { login_name: 'two', password: 'shared-pass-1' } })).status, 200);
  });

  test('account surfaces require a session — only sign-in and recovery are pre-login', async () => {
    const { a } = makeApp16();
    for (const [method, path] of [
      ['GET', '/me'], ['GET', '/my-account'],
      ['POST', '/my-account/password'], ['POST', '/my-account/email'],
      ['POST', '/my-account/totp/enroll'], ['POST', '/my-account/totp/activate'],
      ['GET', '/staff'], ['GET', '/audit'], ['PATCH', '/settings'],
    ]) {
      const res = await call16(a, method, path, { body: {} });
      assert.equal(res.status, 401, `${method} ${path} without a session should be 401, got ${res.status}`);
    }
    // The pre-login surface is exactly: setup state, sign-in, and the
    // two generic recovery routes. (GET /settings stays public by
    // design — the sign-in screen reads facility configuration at
    // boot; it carries no account data.)
    assert.equal((await call16(a, 'GET', '/setup/state')).status, 200);
    assert.equal((await call16(a, 'POST', '/password-reset/request', { body: { login_name: 'ava' } })).status, 200);
    assert.equal((await call16(a, 'POST', '/password-reset/confirm', { body: { login_name: 'ava', code: '000000', new_password: 'long-enough-1' } })).status, 400);
  });
});

// ---------- Phase 1: the 18-fix wave (RD-128 – RD-146) ----------
// Appended January 2027. Runs against the shared seeded app plus the
// public sources, in the same style as the wave suites above.
describe('Phase 1 — shared allergens (RD-128)', () => {
  const allergens = require('../lib/allergens');

  test('exact normalized matching only — related words are never guessed', () => {
    assert.equal(allergens.canonicalId(' Peanuts '), 'peanuts');
    assert.equal(allergens.canonicalId('MILK'), 'milk');
    assert.equal(allergens.canonicalId('tree nut'), 'tree nuts');
    // The three seed tags that must go to manual review, never auto-mapped:
    assert.equal(allergens.canonicalId('dairy'), null, 'dairy is not milk');
    assert.equal(allergens.canonicalId('egg'), null, 'egg is not eggs under the exact-match rule');
    assert.equal(allergens.canonicalId('gluten'), null, 'gluten is not wheat');
    assert.equal(allergens.classifyTag('custom:mustard').kind, 'custom');
    assert.equal(allergens.classifyTag('dairy').kind, 'legacy');
    assert.equal(allergens.matchToken('Dairy'), 'dairy', 'a legacy tag still matches its own text');
    assert.equal(allergens.matchToken('custom:Mustard'), 'custom:mustard');
  });

  test('submitted lists accept canonical + custom and refuse the rest', () => {
    const ok = allergens.normalizeSubmittedList(['milk', 'custom:Mustard', { allergen: 'soy' }, { custom: 'Cashews' }]);
    assert.deepEqual(ok.tokens, ['milk', 'custom:mustard', 'soy', 'custom:cashews']);
    assert.equal(ok.errors.length, 0);
    const bad = allergens.normalizeSubmittedList(['dairy']);
    assert.equal(bad.tokens.length, 0);
    assert.equal(bad.errors.length, 1);
  });

  test('GET /allergens serves the one list; review is manager-only and names the seed legacy tags', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const list = await call('GET', '/allergens', { cookie: ava });
    assert.equal(list.status, 200);
    assert.equal(list.body.allergens.length, 9);
    assert.deepEqual(list.body.allergens.map((a) => a.id), ['milk', 'eggs', 'fish', 'shellfish', 'tree nuts', 'peanuts', 'wheat', 'soy', 'sesame']);
    assert.equal((await call('GET', '/allergens/review', { cookie: ava })).status, 403);
    const review = await call('GET', '/allergens/review', { cookie: mgr });
    assert.equal(review.status, 200);
    const tags = review.body.needs_review.map((r) => r.tag);
    for (const expected of ['dairy', 'gluten', 'egg']) {
      assert.ok(tags.includes(expected), `review list includes '${expected}'`);
    }
    const dairy = review.body.needs_review.find((r) => r.tag === 'dairy');
    assert.ok(dairy.residents.length + dairy.menu_items.length > 0, 'review rows say where the tag lives');
    assert.ok(!tags.includes('peanuts'), 'canonical tags are not flagged');
  });

  test('dietary PUT: checklist tokens + severity + Phase 2-ready fields round-trip; unknown tags refused', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const created = await call('POST', '/residents', { cookie: mgr, body: { first_name: 'P1', last_name: 'Dietary', apartment_number: 'P1-D' } });
    assert.equal(created.status, 201);
    const id = created.body.id;
    const bad = await call('PUT', `/residents/${id}/dietary`, { cookie: mgr, body: { allergies: ['dairy'] } });
    assert.equal(bad.status, 400, 'an unmapped tag without an explicit keep decision is refused');
    const kept = await call('PUT', `/residents/${id}/dietary`, { cookie: mgr, body: { allergies: [], keep_legacy: ['dairy'] } });
    assert.equal(kept.status, 200);
    assert.deepEqual(kept.body.allergies, ['dairy'], 'an explicitly kept legacy tag is stored verbatim');
    const saved = await call('PUT', `/residents/${id}/dietary`, {
      cookie: mgr,
      body: {
        allergies: ['peanuts', 'custom:mustard'],
        allergy_details: [{ allergen: 'peanuts', severity: 'severe' }, { allergen: 'custom:mustard', severity: 'mild' }],
        diet_type: 'diabetic', texture: 'pureed', liquid_thickness: 'mildly thick',
        fluid_limit: '1500 ml per day', dislikes: 'cilantro', other_restrictions: 'no straws',
        alcohol_allowed: false,
      },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.liquid_thickness, 'mildly thick');
    assert.equal(saved.body.fluid_limit, '1500 ml per day');
    assert.equal(saved.body.dislikes, 'cilantro');
    assert.deepEqual(saved.body.allergy_details, [
      { allergen: 'peanuts', severity: 'severe' },
      { allergen: 'custom:mustard', severity: 'mild' },
    ]);
    assert.ok(saved.body.updated_by, 'updated_by recorded server-side');
    assert.ok(saved.body.updated_at, 'updated_at recorded server-side');
    const bundle = await call('GET', `/residents/${id}`, { cookie: mgr });
    assert.equal(bundle.body.dietary.updated_by_name, 'Demo Manager', 'the updater name is resolved for the form');
    assert.equal((await call('PUT', `/residents/${id}/dietary`, { cookie: ava, body: { allergies: [] } })).status, 403, 'servers cannot edit dietary records');
  });

  test('menu POST/PATCH normalize tags through the same checklist', async () => {
    const mgr = await login('manager', 'demo-manager');
    const bad = await call('POST', '/menu', { cookie: mgr, body: { name: 'P1 Bad Tags', meal_period: 'lunch', category: 'side', allergen_tags: ['egg'] } });
    assert.equal(bad.status, 400);
    const ok = await call('POST', '/menu', { cookie: mgr, body: { name: 'P1 Egg Dish', meal_period: 'lunch', category: 'side', allergen_tags: ['Eggs', 'custom:mustard'] } });
    assert.equal(ok.status, 201);
    assert.deepEqual(ok.body.allergen_tags, ['eggs', 'custom:mustard']);
  });
});

describe('Phase 1 — tables, getting started, settings (RD-130/131/140)', () => {
  test('table manager: create with shape/position, PATCH, role gates', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const created = await call('POST', '/tables', { cookie: mgr, body: { label: 'P1 Table', seats_max: 4, venue: 'bistro', shape: 'round', pos_x: 3, pos_y: 5 } });
    assert.equal(created.status, 201);
    assert.equal(created.body.shape, 'round');
    assert.equal(created.body.pos_x, 3);
    const id = created.body.id;
    assert.equal((await call('POST', '/tables', { cookie: ava, body: { label: 'Nope' } })).status, 403);
    assert.equal((await call('PATCH', `/tables/${id}`, { cookie: ava, body: { label: 'Nope' } })).status, 403);
    const patched = await call('PATCH', `/tables/${id}`, { cookie: mgr, body: { label: 'P1 Table Renamed', seats_max: 6 } });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.label, 'P1 Table Renamed');
    assert.equal(patched.body.seats_max, 6);
    assert.equal((await call('PATCH', `/tables/${id}`, { cookie: mgr, body: { seats_max: 0 } })).status, 400);
    const auditRows = await call('GET', '/audit', { cookie: mgr });
    assert.ok(auditRows.body.some((a) => a.action === 'table_create' && a.entity_id === id), 'table_create audited');
    assert.ok(auditRows.body.some((a) => a.action === 'table_update' && a.entity_id === id), 'table_update audited');
  });

  test('deleting a table with an open party is refused; a finished table deletes', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const created = await call('POST', '/tables', { cookie: mgr, body: { label: 'P1 Delete Guard', seats_max: 2 } });
    const id = created.body.id;
    const party = await call('POST', '/parties', { cookie: ava, body: { table_id: id, meal_period: 'lunch', seats: [{ seat_number: 1, resident_id: 'res-ruth' }] } });
    assert.equal(party.status, 201);
    const refused = await call('DELETE', `/tables/${id}`, { cookie: mgr });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /still open/);
    // Send the party's order and finish it: the table is then free.
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.body.id, items: [{ seat_id: party.body.seats[0].id, menu_item_id: 'mi-garden-salad' }] } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    const kitchen = await login('kitchen', 'demo-kitchen');
    await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'preparing' } });
    await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'ready' } });
    await call('POST', `/orders/${order.body.id}/status`, { cookie: ava, body: { to: 'served' } });
    const gone = await call('DELETE', `/tables/${id}`, { cookie: mgr });
    assert.equal(gone.status, 200);
    assert.equal((await call('DELETE', `/tables/${id}`, { cookie: mgr })).status, 404);
  });

  test('getting-started includes the Set up tables step', async () => {
    const mgr = await login('manager', 'demo-manager');
    const gs = await call('GET', '/manager/getting-started', { cookie: mgr });
    assert.equal(gs.status, 200);
    const step = gs.body.steps.find((s) => s.id === 'tables');
    assert.ok(step, 'a tables step exists');
    assert.equal(step.label, 'Set up tables');
    assert.equal(step.done, true, 'real tables exist by now in this suite');
  });

  test('facility time zone + meal hours validate, save, and drive the missed-meal cutoff', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ftime = require('../lib/facility-time');
    assert.equal(ftime.isValidTimeZone('America/New_York'), true);
    assert.equal(ftime.isValidTimeZone('Nowhere/Special'), false);
    assert.equal((await call('PATCH', '/settings', { cookie: mgr, body: { timezone: 'Nowhere/Special' } })).status, 400);
    assert.equal((await call('PATCH', '/settings', { cookie: mgr, body: { meal_hours: { dinner: { start: '19:00', cutoff: '18:00' } } } })).status, 400, 'cutoff before start is refused');
    // Dinner cutoff 30 minutes ago (UTC): the check is due.
    const now = new Date();
    const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
    const cutoffMins = Math.max(1, mins - 30);
    const cutoff = `${String(Math.floor(cutoffMins / 60)).padStart(2, '0')}:${String(cutoffMins % 60).padStart(2, '0')}`;
    const saved = await call('PATCH', '/settings', { cookie: mgr, body: { timezone: 'UTC', meal_hours: { dinner: { start: '00:00', cutoff }, breakfast: { start: '00:00', cutoff: '23:59' } } } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.timezone, 'UTC');
    assert.equal(saved.body.meal_hours.dinner.cutoff, cutoff);
    const due = await call('GET', '/reports/summary?meal_period=dinner', { cookie: mgr });
    assert.equal(due.body.missed_meal_check.cutoff_passed, true);
    assert.ok(Array.isArray(due.body.missed_meals));
    const notDue = await call('GET', '/reports/summary?meal_period=breakfast', { cookie: mgr });
    assert.equal(notDue.body.missed_meal_check.cutoff_passed, false, 'before the cutoff nobody is flagged');
    assert.deepEqual(notDue.body.missed_meals, []);
  });

  test('/me reports the owner-protection facts (RD-134)', async () => {
    const mgr = await login('manager', 'demo-manager');
    const me = await call('GET', '/me', { cookie: mgr });
    assert.equal(me.status, 200);
    assert.equal(typeof me.body.is_owner, 'boolean');
    assert.equal(typeof me.body.totp_enabled, 'boolean');
    assert.ok('email' in me.body);
  });
});

describe('Phase 1 — acceptance script (Quee, RD-146)', () => {
  test('table → peanut resident → safe dish flows to served; peanut dish blocked server-side; per-role matrix', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const kitchen = await login('kitchen', 'demo-kitchen');
    // 1) Add a table (Settings table manager path).
    const table = await call('POST', '/tables', { cookie: mgr, body: { label: 'Acceptance Table', seats_max: 4, venue: 'dining_room', shape: 'rectangle' } });
    assert.equal(table.status, 201);
    // 2) Resident with a peanut allergy via the new form's payload.
    const resident = await call('POST', '/residents', { cookie: mgr, body: { first_name: 'Acceptance', last_name: 'Guest', apartment_number: 'ACC-1' } });
    assert.equal(resident.status, 201);
    const diet = await call('PUT', `/residents/${resident.body.id}/dietary`, {
      cookie: mgr,
      body: { allergies: ['peanuts'], allergy_details: [{ allergen: 'peanuts', severity: 'severe' }], diet_type: 'regular', texture: 'regular', alcohol_allowed: true },
    });
    assert.equal(diet.status, 200);
    // 3) One safe dish + one peanut dish, prices entered in dollars.
    const safe = await call('POST', '/menu', { cookie: mgr, body: { name: 'Acceptance Safe Soup', meal_period: 'lunch', category: 'starter', allergen_tags: [], price_cents: viewkit.dollarsToCents('8.50') } });
    assert.equal(safe.status, 201);
    assert.equal(safe.body.price_cents, 850, '$8.50 stored as 850 cents');
    const peanut = await call('POST', '/menu', { cookie: mgr, body: { name: 'Acceptance Peanut Noodles', meal_period: 'lunch', category: 'entrée', allergen_tags: ['peanuts'], price_cents: viewkit.dollarsToCents('10.25') } });
    assert.equal(peanut.status, 201);
    assert.equal(peanut.body.price_cents, 1025);
    // 4) Server seats the resident and tries the peanut dish first.
    const party = await call('POST', '/parties', { cookie: ava, body: { table_id: table.body.id, meal_period: 'lunch', seats: [{ seat_number: 1, resident_id: resident.body.id }] } });
    assert.equal(party.status, 201);
    const blocked = await call('POST', '/orders', { cookie: ava, body: { party_id: party.body.id, items: [{ seat_id: party.body.seats[0].id, menu_item_id: peanut.body.id }] } });
    assert.equal(blocked.status, 422, 'the peanut dish is blocked server-side');
    assert.ok(blocked.body.blocked && blocked.body.blocked.length === 1);
    // 5) The safe dish flows order → kitchen → served.
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.body.id, items: [{ seat_id: party.body.seats[0].id, menu_item_id: safe.body.id }] } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    assert.equal(order.body.status, 'sent');
    const kview = await call('GET', '/orders?scope=kitchen', { cookie: kitchen });
    assert.ok(kview.body.some((o) => o.id === order.body.id), 'kitchen sees the ticket');
    assert.equal((await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'preparing' } })).status, 200);
    assert.equal((await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'ready' } })).status, 200);
    const served = await call('POST', `/orders/${order.body.id}/status`, { cookie: ava, body: { to: 'served' } });
    assert.equal(served.status, 200);
    assert.equal(served.body.status, 'served');
    // 6) Role matrix: kitchen cannot manage tables or dietary records.
    assert.equal((await call('POST', '/tables', { cookie: kitchen, body: { label: 'Nope' } })).status, 403);
    assert.equal((await call('PUT', `/residents/${resident.body.id}/dietary`, { cookie: kitchen, body: { allergies: [] } })).status, 403);
    // 7) Demo visitor: reads the surfaces, changes nothing.
    const demoAcct = await call('POST', '/staff/demo-account', { cookie: mgr, body: {} });
    assert.ok([200, 201].includes(demoAcct.status), 'demo account created (201) or reset (200)');
    const demo = await login('demo', demoAcct.body.password);
    assert.equal((await call('GET', '/tables', { cookie: demo })).status, 200);
    assert.equal((await call('GET', '/menu', { cookie: demo })).status, 200);
    assert.equal((await call('GET', '/allergens', { cookie: demo })).status, 200);
    assert.equal((await call('POST', '/orders', { cookie: demo, body: {} })).status, 403, 'demo stays read-only');
    assert.equal((await call('DELETE', `/tables/${table.body.id}`, { cookie: demo })).status, 403);
    assert.equal((await call('GET', '/allergens/review', { cookie: demo })).status, 403, 'the review list is manager-only');
  });

  test('dollarsToCents: one conversion for every money form (RD-141)', () => {
    assert.equal(viewkit.dollarsToCents('8.50'), 850);
    assert.equal(viewkit.dollarsToCents(8.5), 850);
    assert.equal(viewkit.dollarsToCents('$10.25'), 1025);
    assert.equal(viewkit.dollarsToCents('19.99'), 1999);
    assert.equal(viewkit.dollarsToCents(''), 0);
    assert.equal(viewkit.dollarsToCents('abc'), 0);
    assert.equal(viewkit.dollarsToCents(-4), 0);
    assert.equal(viewkit.centsToDollars(850), '8.50');
  });
});

describe('Phase 1 — client sources (RD-129/132/135/137/138/139/142/143/144/145)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const pub = (...p) => fs.readFileSync(path.join(__dirname, '..', 'public', ...p), 'utf8');
  const appSrc = pub('app.js');
  const boardSrc = pub('board.js');
  const indexSrc = pub('index.html');
  const cssSrc = pub('styles.css');

  test('zero browser dialog calls remain in public JS (RD-129)', () => {
    for (const [name, src] of [['app.js', appSrc], ['board.js', boardSrc]]) {
      assert.ok(!/(^|[^A-Za-z])(prompt|alert|confirm)\s*\(/.test(src), `${name} still calls a browser dialog`);
    }
    assert.ok(appSrc.includes('function openDialog'), 'the in-app dialog system exists');
    assert.ok(appSrc.includes('function toast'), 'toasts exist');
    assert.ok(appSrc.includes('dlgConfirm') && appSrc.includes('dlgPrompt'), 'confirm/prompt dialogs exist');
    assert.ok(indexSrc.includes('id="dlg-root"') && indexSrc.includes('id="toast-root"'), 'dialog + toast roots are in the shell');
  });

  test('boot shows a loading screen, not the sign-in page (RD-144)', () => {
    assert.ok(indexSrc.includes('id="boot-loading"'), 'the boot splash exists');
    assert.ok(indexSrc.includes('<main id="view-login" class="view login-view" hidden>'), 'the sign-in view starts hidden');
  });

  test('separate views + switcher; demo badge fixed at the CSS root (RD-132/135)', () => {
    assert.ok(indexSrc.includes('id="view-switcher"'), 'the view switcher exists');
    for (const v of ['server', 'kitchen', 'manager']) {
      assert.ok(indexSrc.includes(`data-view="${v}"`), `switcher has the ${v} view`);
    }
    assert.ok(appSrc.includes('function showView'), 'showView drives one-view-at-a-time');
    assert.ok(cssSrc.includes('[hidden]{display:none!important}'), 'the hidden attribute always wins over component display rules');
  });

  test('My Account: back button present; the Invalid Date field is gone (RD-139)', () => {
    assert.ok(indexSrc.includes('id="account-back"'), 'the back button exists');
    assert.ok(!appSrc.includes('last_seen_at'), 'the nonexistent session field is no longer rendered');
    assert.ok(appSrc.includes('function fmtDateTime'), 'dates render through the guarding formatter');
  });

  test('password toggles sit inside the field (RD-145)', () => {
    const wraps = (indexSrc.match(/class="pw-wrap"/g) || []).length;
    assert.ok(wraps >= 8, `at least 8 in-field password toggles, found ${wraps}`);
    assert.ok(cssSrc.includes('.pw-wrap .pw-toggle'), 'the toggle is positioned within the input wrapper');
    assert.ok(cssSrc.includes('position:absolute'), 'the toggle is absolutely positioned inside');
  });

  test('phone layout guards are in the stylesheet (RD-137)', () => {
    assert.ok(cssSrc.includes('overflow-x:hidden'), 'horizontal scrolling is fenced off');
    assert.ok(/@media \(max-width:640px\)\{[^}]*\.topbar\{flex-wrap:wrap/.test(cssSrc.replace(/\s+/g, ' ')) || cssSrc.includes('.topbar{flex-wrap:wrap'), 'the header wraps on phones');
    assert.ok(cssSrc.includes('.who{display:none}'), 'the who-line yields space on phones');
  });

  test('Spanish parity: every en key has an es twin, and every data-i18n key exists in both (RD-138)', () => {
    const start = appSrc.indexOf('const I18N = ');
    const end = appSrc.indexOf('\n};', start);
    assert.ok(start !== -1 && end > start, 'the I18N literal is locatable');
    const I18N = vm.runInNewContext(`(${appSrc.slice(start + 'const I18N = '.length, end + 2)})`);
    const enKeys = Object.keys(I18N.en).sort();
    const esKeys = Object.keys(I18N.es).sort();
    assert.deepEqual(esKeys, enKeys, 'es must carry exactly the en key set');
    for (const k of enKeys) {
      assert.ok(typeof I18N.es[k] === 'string' && I18N.es[k].length > 0, `es.${k} is a real translation`);
    }
    const used = [...indexSrc.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(used.length >= 30, 'the static chrome is dictionary-driven');
    for (const key of new Set(used)) {
      assert.ok(I18N.en[key], `data-i18n="${key}" has an en string`);
      assert.ok(I18N.es[key], `data-i18n="${key}" has an es string`);
    }
    assert.ok(appSrc.includes('ERR_ES'), 'server errors surfaced raw are mapped for Spanish');
  });

  test('Phase 1 surfaces exist: dietary form, photo dialog, table manager, owner guard, SMTP steps', () => {
    assert.ok(appSrc.includes('async function openDietaryForm'), 'the dietary form exists (RD-133)');
    assert.ok(appSrc.includes('liquid_thickness'), 'the form carries the liquid-thickness field');
    assert.ok(appSrc.includes('async function openPhotoDialog'), 'the photo dialog exists (RD-143)');
    assert.ok(appSrc.includes('async function loadTablesManager'), 'the Settings table manager exists (RD-130)');
    assert.ok(appSrc.includes('function renderOwnerGuard'), 'the owner-protection prompt exists (RD-134)');
    assert.ok(appSrc.includes('smtp_step1') && appSrc.includes('SMTP_USER'), 'the SMTP setup steps are written out (RD-134)');
    assert.ok(appSrc.includes('data-legacy-tag'), 'legacy allergen tags resolve by hand in the form (RD-128)');
    assert.ok(!appSrc.includes('photo-row-'), 'the inline photo row is gone — the dialog replaced it (RD-143)');
  });
});

// ---------- Phase 2: three-level safety engine (RD-148) ----------
describe('Phase 2 — three-level engine (unit, RD-148)', () => {
  const settings = { alcohol_enabled: true };
  const reviewed = { reviewed_at: '2027-01-02T00:00:00.000Z', reviewed_by: 'staff-manager' };
  test('reviewed resident + structured-safe dish = green', () => {
    const r = dietary.assessItem({ ...reviewed, allergies: ['peanuts'], diet_type: 'regular', texture: 'regular', iddsi_food_level: 7 },
      { name: 'Soup', allergen_tags: [], nutrition_flags: [], texture: 'regular', category: 'starter', iddsi_level: 7 }, settings, {});
    assert.equal(r.level, 'green');
    assert.equal(r.conflicts.length, 0);
  });
  test('allergen match = red, first conflict is the allergen', () => {
    const r = dietary.assessItem({ ...reviewed, allergies: ['peanuts'], diet_type: 'regular', texture: 'regular' },
      { name: 'Peanut Noodle Bowl', allergen_tags: ['peanuts'], nutrition_flags: [], texture: 'regular', category: 'entrée' }, settings, {});
    assert.equal(r.level, 'red');
    assert.equal(r.conflicts[0].type, 'allergen');
    assert.equal(r.conflicts[0].severity, 'red');
  });
  test('no dietary record = yellow "not reviewed", never green', () => {
    const r = dietary.assessItem(null, { name: 'Garden Salad', allergen_tags: [], nutrition_flags: [], texture: 'regular', category: 'entrée' }, settings, {});
    assert.equal(r.level, 'yellow');
    assert.ok(r.conflicts.some((c) => c.type === 'not-reviewed' && c.severity === 'yellow'));
  });
  test('a record never reviewed = yellow even for an otherwise-safe dish', () => {
    const r = dietary.assessItem({ allergies: [], diet_type: 'regular', texture: 'regular', iddsi_food_level: 7 },
      { name: 'Soup', allergen_tags: [], nutrition_flags: [], texture: 'regular', category: 'starter', iddsi_level: 7 }, settings, {});
    assert.equal(r.level, 'yellow');
    assert.ok(r.conflicts.some((c) => c.type === 'not-reviewed'));
  });
  test('unmapped legacy texture = yellow; the manager mapping turns it green', () => {
    const dish = { name: 'Soft Eggs', allergen_tags: [], nutrition_flags: [], texture: 'mechanical soft', category: 'entrée' };
    const diet = { ...reviewed, allergies: [], diet_type: 'regular', texture: 'mechanical soft' };
    const unmapped = dietary.assessItem(diet, dish, settings, {});
    assert.equal(unmapped.level, 'yellow');
    assert.ok(unmapped.conflicts.some((c) => c.type === 'texture-unmapped'));
    const mapped = dietary.assessItem(diet, dish, settings, { mappings: { food: new Map([['mechanical soft', 6]]), liquid: new Map() } });
    assert.equal(mapped.level, 'green');
  });
  test('IDDSI food: dish harder than the resident level = red; equal = green', () => {
    const diet = { ...reviewed, allergies: [], diet_type: 'regular', texture: 'pureed', iddsi_food_level: 4 };
    const hard = dietary.assessItem(diet, { name: 'Toast', allergen_tags: [], nutrition_flags: [], texture: 'pureed', category: 'side', iddsi_level: 7 }, settings, {});
    assert.equal(hard.level, 'red');
    assert.ok(hard.conflicts.some((c) => c.type === 'iddsi-texture' && c.severity === 'red'));
    const equal = dietary.assessItem(diet, { name: 'Purée', allergen_tags: [], nutrition_flags: [], texture: 'pureed', category: 'side', iddsi_level: 4 }, settings, {});
    assert.equal(equal.level, 'green');
  });
  test('IDDSI drink: wrong thickness = red; unconfirmed thickness = yellow', () => {
    const diet = { ...reviewed, allergies: [], diet_type: 'regular', texture: 'regular', iddsi_drink_level: 2 };
    const wrong = dietary.assessItem(diet, { name: 'Water', allergen_tags: [], nutrition_flags: [], texture: '', category: 'beverage', iddsi_level: 0 }, settings, {});
    assert.equal(wrong.level, 'red');
    assert.ok(wrong.conflicts.some((c) => c.type === 'iddsi-drink'));
    const legacy = { ...reviewed, allergies: [], diet_type: 'regular', texture: 'regular', liquid_thickness: 'nectar thick' };
    const unconfirmed = dietary.assessItem(legacy, { name: 'Juice', allergen_tags: [], nutrition_flags: [], texture: '', category: 'beverage' }, settings, {});
    assert.equal(unconfirmed.level, 'yellow');
    assert.ok(unconfirmed.conflicts.some((c) => c.type === 'liquid-unmapped'));
  });
  test('fluid limit + a drink = yellow caution', () => {
    const r = dietary.assessItem({ ...reviewed, allergies: [], diet_type: 'regular', texture: 'regular', fluid_limit: '1500 ml per day', iddsi_food_level: 7 },
      { name: 'Coffee', allergen_tags: [], nutrition_flags: [], texture: '', category: 'beverage' }, settings, {});
    assert.equal(r.level, 'yellow');
    assert.ok(r.conflicts.some((c) => c.type === 'fluid-limit'));
  });
  test('guest seats: only the facility policy applies', () => {
    const wine = { name: 'Wine', allergen_tags: [], nutrition_flags: [], texture: '', category: 'alcohol' };
    assert.equal(dietary.assessItem(null, wine, { alcohol_enabled: false }, { guest: true }).level, 'red');
    assert.equal(dietary.assessItem(null, wine, settings, { guest: true }).level, 'green');
  });
  test('viewkit mirror agrees on green / red / not-reviewed', () => {
    const viewkit = require('../public/viewkit.js');
    const dish = { name: 'Soup', allergen_tags: [], nutrition_flags: [], texture: 'regular', category: 'starter', iddsi_level: 7 };
    assert.equal(viewkit.assessItem({ ...reviewed, allergies: [], texture: 'regular', iddsi_food_level: 7 }, dish, settings, {}).level, 'green');
    assert.equal(viewkit.assessItem(null, dish, settings, {}).level, 'yellow');
    assert.equal(viewkit.assessItem({ ...reviewed, allergies: ['peanuts'], texture: 'regular' }, { ...dish, allergen_tags: ['peanuts'] }, settings, {}).level, 'red');
    // checkConflicts keeps its red-only contract (RD-148).
    assert.equal(viewkit.checkConflicts({ allergies: [], texture: 'regular' }, dish, settings).length, 0);
  });
});

// ---------- Phase 2: IDDSI mapping API (RD-147) ----------
describe('Phase 2 — IDDSI mappings API (RD-147)', () => {
  test('values in use are listed unmapped; only a manager assigns a level', async () => {
    const ava = await login('ava', 'demo-server');
    const mgr = await login('manager', 'demo-manager');
    const list = await call('GET', '/iddsi/mappings', { cookie: ava });
    assert.equal(list.status, 200);
    assert.ok(list.body.food_levels.some((l) => l.level === 4 && l.en === 'Puréed'));
    assert.ok(list.body.drink_levels.some((l) => l.level === 0));
    const regular = list.body.food.find((r) => r.legacy_value === 'regular');
    assert.ok(regular, 'the in-use texture "regular" is listed');
    assert.equal(regular.iddsi_level, null, 'nothing is auto-mapped');
    assert.equal((await call('PUT', '/iddsi/mappings', { cookie: ava, body: { kind: 'food', legacy_value: 'regular', iddsi_level: 7 } })).status, 403, 'servers cannot map');
    assert.equal((await call('PUT', '/iddsi/mappings', { cookie: mgr, body: { kind: 'food', legacy_value: 'regular', iddsi_level: 2 } })).status, 400, 'food levels are 3–7');
    const set = await call('PUT', '/iddsi/mappings', { cookie: mgr, body: { kind: 'food', legacy_value: 'zzz-test-texture', iddsi_level: 5 } });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    const after = await call('GET', '/iddsi/mappings', { cookie: mgr });
    assert.equal(after.body.food.find((r) => r.legacy_value === 'zzz-test-texture'), undefined, 'a value not in use is not listed as in use');
    const unset = await call('PUT', '/iddsi/mappings', { cookie: mgr, body: { kind: 'food', legacy_value: 'zzz-test-texture', iddsi_level: null } });
    assert.equal(unset.status, 200);
    assert.equal(unset.body.iddsi_level, null, 'unmapping returns the value to "needs mapping"');
  });
  test('menu IDDSI level is validated per category (RD-147)', async () => {
    const mgr = await login('manager', 'demo-manager');
    const badFood = await call('POST', '/menu', { cookie: mgr, body: { name: 'P2 Bad Level Dish', meal_period: 'lunch', category: 'entrée', iddsi_level: 2 } });
    assert.equal(badFood.status, 400, 'a dish cannot take a drink-scale level');
    const goodDrink = await call('POST', '/menu', { cookie: mgr, body: { name: 'P2 Thickened Juice', meal_period: 'lunch', category: 'beverage', iddsi_level: 2 } });
    assert.equal(goodDrink.status, 201);
    assert.equal(goodDrink.body.iddsi_level, 2);
    const patched = await call('PATCH', `/menu/${goodDrink.body.id}`, { cookie: mgr, body: { iddsi_level: 6 } });
    assert.equal(patched.status, 400, 'a drink cannot be patched to a food-scale level');
  });
});

// ---------- Phase 2: reviewed marker + full profile (RD-149/RD-152) ----------
describe('Phase 2 — reviewed marker + full profile (RD-149/RD-152)', () => {
  test('saving the dietary form marks it reviewed; the profile carries history', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const resident = await call('POST', '/residents', { cookie: mgr, body: { first_name: 'Phase', last_name: 'Two', apartment_number: 'P2-1', mobility_needs: 'Walker' } });
    assert.equal(resident.status, 201);
    assert.equal(resident.body.mobility_needs, 'Walker');
    const before = await call('GET', `/residents/${resident.body.id}`, { cookie: mgr });
    assert.equal(before.body.dietary, null, 'no record yet — the profile shows Not reviewed');
    const saved = await call('PUT', `/residents/${resident.body.id}/dietary`, { cookie: mgr, body: { allergies: ['peanuts'], allergy_details: [{ allergen: 'peanuts', severity: 'severe' }], diet_type: 'regular', texture: 'regular', iddsi_food_level: 7, alcohol_allowed: true } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.ok(saved.body.reviewed_at, 'the save set reviewed_at');
    assert.equal(saved.body.reviewed_by, saved.body.updated_by);
    const profile = await call('GET', `/residents/${resident.body.id}`, { cookie: ava });
    assert.equal(profile.status, 200, 'staff roles read the profile');
    assert.equal(profile.body.dietary.reviewed_by_name, 'Demo Manager');
    // Usual table + seat, validated.
    const table = await call('POST', '/tables', { cookie: mgr, body: { label: 'P2 Table', seats: 4 } });
    assert.equal((await call('PATCH', `/residents/${resident.body.id}`, { cookie: mgr, body: { usual_table_id: 'no-such-table' } })).status, 400);
    assert.equal((await call('PATCH', `/residents/${resident.body.id}`, { cookie: mgr, body: { usual_seat: 0 } })).status, 400);
    const patched = await call('PATCH', `/residents/${resident.body.id}`, { cookie: mgr, body: { usual_table_id: table.body.id, usual_seat: 2, mobility_needs: 'Wheelchair' } });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.usual_table_label, 'P2 Table');
    assert.equal(patched.body.mobility_needs, 'Wheelchair');
    // A real order lands in the profile's order history, with its level.
    const party = await call('POST', '/parties', { cookie: ava, body: { table_id: table.body.id, meal_period: 'lunch', seats: [{ seat_number: 1, resident_id: resident.body.id }] } });
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.body.id, items: [{ seat_id: party.body.seats[0].id, menu_item_id: 'mi-garden-salad' }] } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    const after = await call('GET', `/residents/${resident.body.id}`, { cookie: mgr });
    assert.equal(after.body.order_history.length, 1);
    assert.equal(after.body.order_history[0].items[0].item_name, 'Garden Salad');
    assert.equal(after.body.order_history[0].items[0].safety_level, 'yellow', 'unmapped "regular" texture — a recorded caution, honestly not green');
  });
});

// ---------- Phase 2: cautions on every path + override log (RD-150/RD-151) ----------
describe('Phase 2 — cautions recorded + permanent override log (RD-150/RD-151)', () => {
  async function buildPartyP2(cookie, seats, period = 'lunch') {
    const res = await call('POST', '/parties', { cookie, body: { table_id: 'tbl-2', meal_period: period, seats } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body;
  }
  test('a resident with NO dietary record orders with the caution recorded (order + kiosk)', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const kiosk = await login('kiosk', 'demo-kiosk');
    const resident = await call('POST', '/residents', { cookie: mgr, body: { first_name: 'No', last_name: 'Record', apartment_number: 'P2-2' } });
    const party = await buildPartyP2(ava, [{ seat_number: 1, resident_id: resident.body.id }]);
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.id, items: [{ seat_id: party.seats[0].id, menu_item_id: 'mi-garden-salad' }] } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    assert.equal(order.body.cautions.length, 1);
    assert.ok(order.body.cautions[0].conflicts.some((c) => c.type === 'not-reviewed'));
    assert.equal(order.body.items[0].safety_level, 'yellow');
    assert.ok(order.body.items[0].safety_notes.some((c) => c.type === 'not-reviewed'), 'the caution and its reason are recorded on the order item');
    const self = await call('POST', '/self-orders', { cookie: kiosk, body: { resident_id: resident.body.id, meal_period: 'lunch', mode: 'kiosk', items: [{ menu_item_id: 'mi-garden-salad' }] } });
    assert.equal(self.status, 201, JSON.stringify(self.body));
    assert.equal(self.body.items[0].safety_level, 'yellow', 'the kiosk path records the same caution');
  });
  test('override without a reason is refused (400); with a reason it lands in the permanent log', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const party = await buildPartyP2(ava, [{ seat_number: 1, resident_id: 'res-margaret' }]);
    const body = { party_id: party.id, items: [{ seat_id: party.seats[0].id, menu_item_id: 'mi-peanut-noodles' }] };
    assert.equal((await call('POST', '/orders', { cookie: ava, body })).status, 422, 'peanut dish is red for Margaret');
    const noReason = await call('POST', '/orders', { cookie: ava, body: { ...body, override: { login_name: 'manager', password: 'demo-manager' } } });
    assert.equal(noReason.status, 400, 'a valid manager without a reason is refused, not waved through');
    assert.match(noReason.body.error, /needs a reason/);
    const ok = await call('POST', '/orders', { cookie: ava, body: { ...body, override: { login_name: 'manager', password: 'demo-manager', reason: 'Kitchen confirmed a peanut-free preparation for this service.' } } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.items[0].safety_level, 'red');
    assert.equal(ok.body.items[0].dietary_override, true);
    assert.match(ok.body.items[0].override_reason, /peanut-free/);
    const log = await call('GET', '/reports/overrides', { cookie: mgr });
    assert.equal(log.status, 200);
    const row = log.body.find((r) => r.order_id === ok.body.id);
    assert.ok(row, 'the override is in the permanent log');
    assert.equal(row.resident_name, 'Margaret Ellis');
    assert.equal(row.item_name, 'Peanut Noodle Bowl');
    assert.equal(row.original_level, 'red');
    assert.equal(row.override_by_name, 'Demo Manager');
    assert.equal(row.requested_by_name, 'Ava (Demo Server)');
    assert.match(row.reason, /peanut-free/);
    assert.equal((await call('GET', '/reports/overrides', { cookie: ava })).status, 403, 'servers cannot read the log');
    assert.equal((await call('DELETE', '/reports/overrides', { cookie: mgr })).status, 404, 'there is no route that deletes the log');
    // The demo visitor cannot see override details anywhere.
    const demoAcct = await call('POST', '/staff/demo-account', { cookie: mgr, body: {} });
    const demo = await login('demo', demoAcct.body.password);
    assert.equal((await call('GET', '/reports/overrides', { cookie: demo })).status, 403, 'the log is not visible to the demo visitor');
    const demoSummary = await call('GET', '/reports/summary', { cookie: demo });
    assert.equal(demoSummary.status, 200);
    assert.deepEqual(demoSummary.body.dietary_overrides, [], 'the summary withholds override details from demo');
  });
  test('pre-order submit re-checks: a diet change after creation blocks the submit (RD-150)', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const resident = await call('POST', '/residents', { cookie: mgr, body: { first_name: 'Pre', last_name: 'Order', apartment_number: 'P2-3' } });
    await call('PUT', `/residents/${resident.body.id}/dietary`, { cookie: mgr, body: { allergies: [], diet_type: 'regular', texture: 'regular', alcohol_allowed: true } });
    const pre = await call('POST', '/preorders', { cookie: ava, body: { resident_id: resident.body.id, service_date: '2027-01-05', meal_period: 'lunch', items: [{ menu_item_id: 'mi-peanut-noodles' }] } });
    assert.equal(pre.status, 201, JSON.stringify(pre.body));
    // The diet changes after the pre-order was created.
    await call('PUT', `/residents/${resident.body.id}/dietary`, { cookie: mgr, body: { allergies: ['peanuts'], diet_type: 'regular', texture: 'regular', alcohol_allowed: true } });
    const submit = await call('POST', `/preorders/${pre.body.id}/submit`, { cookie: ava, body: {} });
    assert.equal(submit.status, 422, 'submit re-checks and refuses the now-blocked item');
    const submitOv = await call('POST', `/preorders/${pre.body.id}/submit`, { cookie: ava, body: { override: { login_name: 'manager', password: 'demo-manager' } } });
    assert.equal(submitOv.status, 400, 'even at submit, an override needs a reason');
    const submitOk = await call('POST', `/preorders/${pre.body.id}/submit`, { cookie: ava, body: { override: { login_name: 'manager', password: 'demo-manager', reason: 'Family brings the resident’s own safe noodles; kitchen confirmed.' } } });
    assert.equal(submitOk.status, 200, JSON.stringify(submitOk.body));
    assert.equal(submitOk.body.status, 'pending_review');
    const log = await call('GET', '/reports/overrides', { cookie: mgr });
    assert.ok(log.body.some((r) => r.preorder_id === pre.body.id), 'the submit override is in the permanent log against the pre-order');
  });
});

// ---------- Phase 2: diet-change alert + allergy confirmation (RD-153/RD-154) ----------
describe('Phase 2 — diet change during an open order + kitchen allergy confirmation (RD-153/RD-154)', () => {
  test('a mid-order diet change flags the ticket; ready is refused until resolved and confirmed', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const kitchen = await login('kitchen', 'demo-kitchen');
    const resident = await call('POST', '/residents', { cookie: mgr, body: { first_name: 'Mid', last_name: 'Order', apartment_number: 'P2-4' } });
    await call('PUT', `/residents/${resident.body.id}/dietary`, { cookie: mgr, body: { allergies: [], diet_type: 'regular', texture: 'regular', alcohol_allowed: true } });
    const party = await call('POST', '/parties', { cookie: ava, body: { table_id: 'tbl-2', meal_period: 'dinner', seats: [{ seat_number: 1, resident_id: resident.body.id }] } });
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.body.id, items: [{ seat_id: party.body.seats[0].id, menu_item_id: 'mi-shrimp' }] } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    assert.equal(order.body.diet_alert, false);
    // The diet changes while the ticket is open: shellfish is now an allergy.
    await call('PUT', `/residents/${resident.body.id}/dietary`, { cookie: mgr, body: { allergies: ['shellfish'], diet_type: 'regular', texture: 'regular', alcohol_allowed: true } });
    const kview = await call('GET', '/orders?scope=kitchen', { cookie: kitchen });
    const ticket = kview.body.find((o) => o.id === order.body.id);
    assert.ok(ticket, 'kitchen still sees the ticket');
    assert.equal(ticket.diet_alert, true, 'the ticket carries the diet-change alert');
    assert.equal(ticket.items[0].diet_alert, 'blocked', 'the item is flagged do-not-serve');
    assert.equal(ticket.has_allergy_items, true, 'the shrimp is now an allergy item too');
    assert.equal((await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'preparing' } })).status, 200);
    const readyBlocked = await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'ready' } });
    assert.equal(readyBlocked.status, 409, 'ready is refused while the flag stands');
    assert.match(readyBlocked.body.error, /diet changed/);
    assert.equal((await call('POST', `/orders/${order.body.id}/diet-alert/resolve`, { cookie: ava, body: { reason: 'x' } })).status, 403, 'servers cannot resolve flags');
    assert.equal((await call('POST', `/orders/${order.body.id}/diet-alert/resolve`, { cookie: mgr, body: {} })).status, 400, 'resolving needs a reason');
    const resolved = await call('POST', `/orders/${order.body.id}/diet-alert/resolve`, { cookie: mgr, body: { reason: 'Kitchen discarded the shrimp and replated a safe dish.' } });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
    assert.equal(resolved.body.diet_alert, false);
    assert.equal(resolved.body.items[0].diet_alert, 'resolved');
    // Now the allergy gate: the (replated) ticket still carries an
    // allergy item on paper, so ready waits for kitchen confirmation.
    const ready2 = await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'ready' } });
    assert.equal(ready2.status, 409);
    assert.match(ready2.body.error, /allergy items/);
    assert.equal((await call('POST', `/orders/${order.body.id}/allergy-confirm`, { cookie: ava })).status, 403, 'servers cannot confirm for the kitchen');
    const confirmed = await call('POST', `/orders/${order.body.id}/allergy-confirm`, { cookie: kitchen });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    assert.equal(confirmed.body.allergy_confirmed, true);
    assert.equal(confirmed.body.allergy_confirmed_by_name, 'Demo Kitchen');
    assert.equal((await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'ready' } })).status, 200, 'after confirmation the ticket can go ready');
  });
  test('an overridden allergy dish still needs kitchen confirmation before ready (RD-154)', async () => {
    const ava = await login('ava', 'demo-server');
    const kitchen = await login('kitchen', 'demo-kitchen');
    const party = await call('POST', '/parties', { cookie: ava, body: { table_id: 'tbl-2', meal_period: 'lunch', seats: [{ seat_number: 1, resident_id: 'res-margaret' }] } });
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.body.id, items: [{ seat_id: party.body.seats[0].id, menu_item_id: 'mi-peanut-noodles' }], override: { login_name: 'manager', password: 'demo-manager', reason: 'Verified peanut-free batch for this service.' } } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    assert.equal(order.body.has_allergy_items, true, 'an overridden allergy dish is still an allergy item');
    assert.equal(order.body.allergy_confirmed, false);
    await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'preparing' } });
    assert.equal((await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'ready' } })).status, 409);
    await call('POST', `/orders/${order.body.id}/allergy-confirm`, { cookie: kitchen });
    assert.equal((await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'ready' } })).status, 200);
  });
});

// ---------- Phase 2: acceptance script (owner's, extended — RD-156) ----------
describe('Phase 2 — acceptance script (RD-156)', () => {
  test('peanut-allergy resident: green path end-to-end; red on every path; IDDSI levels; demo read-only', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    const kitchen = await login('kitchen', 'demo-kitchen');
    const kiosk = await login('kiosk', 'demo-kiosk');
    // A table and a resident whose peanut allergy (severe) a manager
    // enters and thereby reviews.
    const table = await call('POST', '/tables', { cookie: mgr, body: { label: 'P2 Acceptance', seats: 4 } });
    assert.equal(table.status, 201);
    const resident = await call('POST', '/residents', { cookie: mgr, body: { first_name: 'Accept', last_name: 'PhaseTwo', apartment_number: 'P2-A' } });
    assert.equal(resident.status, 201);
    const diet = await call('PUT', `/residents/${resident.body.id}/dietary`, { cookie: mgr, body: { allergies: ['peanuts'], allergy_details: [{ allergen: 'peanuts', severity: 'severe' }], diet_type: 'regular', texture: 'regular', iddsi_food_level: 7, alcohol_allowed: true } });
    assert.equal(diet.status, 200);
    assert.ok(diet.body.reviewed_at, 'the record is reviewed');
    const safeDish = await call('POST', '/menu', { cookie: mgr, body: { name: 'P2 Safe Soup', meal_period: 'lunch', category: 'starter', allergen_tags: [], texture: 'regular', iddsi_level: 7 } });
    assert.equal(safeDish.status, 201);
    const peanutDish = await call('POST', '/menu', { cookie: mgr, body: { name: 'P2 Peanut Bowl', meal_period: 'lunch', category: 'entrée', allergen_tags: ['peanuts'], texture: 'regular', iddsi_level: 7 } });
    assert.equal(peanutDish.status, 201);
    const seatParty = async () => {
      const p = await call('POST', '/parties', { cookie: ava, body: { table_id: table.body.id, meal_period: 'lunch', seats: [{ seat_number: 1, resident_id: resident.body.id }] } });
      assert.equal(p.status, 201);
      return p.body;
    };
    // GREEN: the safe dish flows order → kitchen → served, recorded green.
    const party = await seatParty();
    const order = await call('POST', '/orders', { cookie: ava, body: { party_id: party.id, items: [{ seat_id: party.seats[0].id, menu_item_id: safeDish.body.id }] } });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    assert.equal(order.body.items[0].safety_level, 'green');
    assert.deepEqual(order.body.cautions, []);
    assert.equal((await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'preparing' } })).status, 200);
    assert.equal((await call('POST', `/orders/${order.body.id}/status`, { cookie: kitchen, body: { to: 'ready' } })).status, 200, 'no allergy items — no confirmation needed');
    assert.equal((await call('POST', `/orders/${order.body.id}/status`, { cookie: ava, body: { to: 'served' } })).status, 200);
    // RED on the order path.
    const party2 = await seatParty();
    const blockedOrder = await call('POST', '/orders', { cookie: ava, body: { party_id: party2.id, items: [{ seat_id: party2.seats[0].id, menu_item_id: peanutDish.body.id }] } });
    assert.equal(blockedOrder.status, 422);
    assert.equal(blockedOrder.body.blocked[0].level, 'red');
    assert.equal(blockedOrder.body.blocked[0].conflicts[0].type, 'allergen');
    // RED on pre-order create.
    const blockedPre = await call('POST', '/preorders', { cookie: ava, body: { resident_id: resident.body.id, service_date: '2027-01-06', meal_period: 'lunch', items: [{ menu_item_id: peanutDish.body.id }] } });
    assert.equal(blockedPre.status, 422, 'pre-order create is red-blocked');
    // RED on pre-order edit: a safe pre-order edited to the peanut dish.
    const pre = await call('POST', '/preorders', { cookie: ava, body: { resident_id: resident.body.id, service_date: '2027-01-06', meal_period: 'lunch', items: [{ menu_item_id: safeDish.body.id }] } });
    assert.equal(pre.status, 201, JSON.stringify(pre.body));
    const blockedEdit = await call('PATCH', `/preorders/${pre.body.id}`, { cookie: ava, body: { items: [{ menu_item_id: peanutDish.body.id }] } });
    assert.equal(blockedEdit.status, 422, 'pre-order edit is red-blocked');
    // RED on the kiosk path (no override exists there at all).
    const blockedKiosk = await call('POST', '/self-orders', { cookie: kiosk, body: { resident_id: resident.body.id, meal_period: 'lunch', mode: 'kiosk', items: [{ menu_item_id: peanutDish.body.id }] } });
    assert.equal(blockedKiosk.status, 422, 'kiosk is red-blocked');
    // IDDSI: the resident drops to food level 4 (texture puréed).
    await call('PUT', `/residents/${resident.body.id}/dietary`, { cookie: mgr, body: { allergies: ['peanuts'], diet_type: 'regular', texture: 'pureed', iddsi_food_level: 4, alcohol_allowed: true } });
    const hardDish = await call('POST', '/menu', { cookie: mgr, body: { name: 'P2 Hard Puree-Labelled', meal_period: 'lunch', category: 'side', allergen_tags: [], texture: 'pureed', iddsi_level: 7 } });
    const party3 = await seatParty();
    const iddsiBlocked = await call('POST', '/orders', { cookie: ava, body: { party_id: party3.id, items: [{ seat_id: party3.seats[0].id, menu_item_id: hardDish.body.id }] } });
    assert.equal(iddsiBlocked.status, 422, 'a level-7 dish for a level-4 resident is red');
    assert.ok(iddsiBlocked.body.blocked[0].conflicts.some((c) => c.type === 'iddsi-texture'));
    const softDish = await call('POST', '/menu', { cookie: mgr, body: { name: 'P2 Level Four Puree', meal_period: 'lunch', category: 'side', allergen_tags: [], texture: 'pureed', iddsi_level: 4 } });
    const party4 = await seatParty();
    const iddsiOk = await call('POST', '/orders', { cookie: ava, body: { party_id: party4.id, items: [{ seat_id: party4.seats[0].id, menu_item_id: softDish.body.id }] } });
    assert.equal(iddsiOk.status, 201, JSON.stringify(iddsiOk.body));
    assert.equal(iddsiOk.body.items[0].safety_level, 'green', 'a level-4 dish for a level-4 resident is green');
    // Unmapped legacy texture = yellow, recorded, never silently green.
    await call('PUT', `/residents/${resident.body.id}/dietary`, { cookie: mgr, body: { allergies: ['peanuts'], diet_type: 'regular', texture: 'fork-mashable', alcohol_allowed: true } });
    const oddDish = await call('POST', '/menu', { cookie: mgr, body: { name: 'P2 Fork-Mashable Special', meal_period: 'lunch', category: 'entrée', allergen_tags: [], texture: 'fork-mashable' } });
    const party5 = await seatParty();
    const yellowOrder = await call('POST', '/orders', { cookie: ava, body: { party_id: party5.id, items: [{ seat_id: party5.seats[0].id, menu_item_id: oddDish.body.id }] } });
    assert.equal(yellowOrder.status, 201, 'yellow never blocks');
    assert.equal(yellowOrder.body.items[0].safety_level, 'yellow');
    assert.ok(yellowOrder.body.cautions[0].conflicts.some((c) => c.type === 'texture-unmapped'));
    // Demo visitor: profile readable, override log hidden, no writes.
    const demoAcct = await call('POST', '/staff/demo-account', { cookie: mgr, body: {} });
    const demo = await login('demo', demoAcct.body.password);
    assert.equal((await call('GET', `/residents/${resident.body.id}`, { cookie: demo })).status, 200);
    assert.equal((await call('GET', '/reports/overrides', { cookie: demo })).status, 403);
    assert.equal((await call('PUT', '/iddsi/mappings', { cookie: demo, body: { kind: 'food', legacy_value: 'regular', iddsi_level: 7 } })).status, 403, 'demo cannot write mappings');
  });
});

// ---------- Phase 2: client sources ----------
describe('Phase 2 — client sources', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const pub = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  test('Phase 2 surfaces exist and the shell is v20', () => {
    const appSrc = pub('app.js');
    const viewSrc = pub('viewkit.js');
    const indexSrc = pub('index.html');
    const swSrc = pub('sw.js');
    assert.ok(viewSrc.includes('function assessItem'), 'the client mirror carries the three-level assessment (RD-148)');
    assert.ok(appSrc.includes('cartAssessments'), 'the order screen shows levels before sending (RD-155)');
    assert.ok(appSrc.includes('override-reason') || indexSrc.includes('override-reason'), 'the override dialog has the required reason field (RD-151)');
    assert.ok(appSrc.includes('loadOverrideLog'), 'Reports renders the permanent override log (RD-151)');
    assert.ok(appSrc.includes('loadIddsiMapping'), 'Settings renders the IDDSI mapping screen (RD-147)');
    assert.ok(appSrc.includes('async function openProfile'), 'the full resident profile exists (RD-152)');
    assert.ok(appSrc.includes('data-allergy-confirm'), 'the kitchen ticket has the allergy-confirm action (RD-154)');
    assert.ok(appSrc.includes('data-resolve-alert'), 'the diet-change resolve action exists (RD-153)');
    assert.ok(appSrc.includes('df-iddsi-food'), 'the dietary form carries the IDDSI fields (RD-149)');
    // Phase 3 (deliberate edit): the shell bumped v18 → v19.
    // Phase 4 (deliberate edit): the shell bumped v19 → v20.
    assert.ok(swSrc.includes("const CACHE = 'residine-shell-v20';"), 'the shell bumped to v20');
    assert.ok(!/prompt\(|alert\(|confirm\(/.test(appSrc.replace(/dlgPrompt|dlgConfirm/g, '')), 'still no browser dialogs');
  });
  test('i18n parity holds with the Phase 2 keys', () => {
    const vm = require('node:vm');
    const src = pub('app.js');
    const start = src.indexOf('const I18N = ');
    const end = src.indexOf('\n};', start);
    const I18N = vm.runInNewContext(`(${src.slice(start + 'const I18N = '.length, end + 2)})`);
    assert.deepEqual(Object.keys(I18N.es).sort(), Object.keys(I18N.en).sort(), 'es carries exactly the en key set');
    for (const key of ['safety_safe', 'safety_caution', 'safety_blocked', 'not_reviewed', 'override_log_title', 'iddsi_mapping_title', 'allergy_confirm', 'diet_alert_banner', 'mobility_label', 'profile']) {
      assert.ok(I18N.en[key], `en has ${key}`);
      assert.ok(I18N.es[key] && I18N.es[key] !== I18N.en[key], `es has a real translation for ${key}`);
    }
  });
});

// ---------- Phase 3: unit — kitchen undo + age bands ----------
describe('Phase 3 — undo + age bands (unit, RD-160/RD-161)', () => {
  const hist = (...tos) => tos.map((to, i) => ({ status: to, at: new Date(Date.now() + i * 1000).toISOString(), by: 'staff-kitchen' }));
  test('canUndo allows only the sent→preparing and preparing→ready steps', () => {
    assert.equal(orders.canUndo({ status: 'preparing', status_history: hist('sent', 'preparing') }, { role: 'kitchen' }).ok, true);
    assert.equal(orders.canUndo({ status: 'ready', status_history: hist('sent', 'preparing', 'ready') }, { role: 'kitchen' }).ok, true);
    assert.equal(orders.canUndo({ status: 'sent', status_history: hist('sent') }, { role: 'kitchen' }).ok, false, 'nothing to undo on a fresh ticket');
    assert.equal(orders.canUndo({ status: 'served', status_history: hist('sent', 'preparing', 'ready', 'served') }, { role: 'manager' }).ok, false, 'served is final for undo');
    assert.equal(orders.canUndo({ status: 'cancelled', status_history: hist('sent', 'cancelled') }, { role: 'kitchen' }).ok, false);
    assert.equal(orders.canUndo({ status: 'preparing', status_history: hist('sent', 'preparing') }, { role: 'server' }).ok, false, 'servers cannot undo kitchen changes');
    // Walk-back: an undo cancels the change it reversed, so a
    // second undo reaches the change before it — never a redo.
    const once = hist('sent', 'preparing', 'ready'); once.push({ status: 'preparing', undo: true, undid_status: 'ready', at: new Date().toISOString(), by: 'staff-kitchen' });
    const back = orders.canUndo({ status: 'preparing', status_history: once }, { role: 'kitchen' });
    assert.equal(back.ok, true, 'the second undo walks back to preparing → sent');
    assert.equal(back.to, 'sent');
    const twice = [...once, { status: 'sent', undo: true, undid_status: 'preparing', at: new Date().toISOString(), by: 'staff-kitchen' }];
    assert.equal(orders.canUndo({ status: 'sent', status_history: twice }, { role: 'kitchen' }).ok, false, 'at sent there is nothing left to undo');
  });
  test('ageBand honors facility thresholds', () => {
    const now = Date.now();
    const at = (mins) => new Date(now - mins * 60000).toISOString();
    assert.equal(orders.ageBand(at(3), now, { warn: 10, late: 20 }), 'fresh');
    assert.equal(orders.ageBand(at(12), now, { warn: 10, late: 20 }), 'aging');
    assert.equal(orders.ageBand(at(25), now, { warn: 10, late: 20 }), 'late');
    assert.equal(orders.ageBand(at(7), now, { warn: 5, late: 9 }), 'aging', 'custom thresholds apply');
    assert.equal(orders.ageBand(at(7), now, null), 'fresh', 'defaults are 10/20');
  });
  test('kitchen thresholds validate as a pair', () => {
    const features = require('../lib/features');
    assert.equal(features.isValidKitchenThresholds(10, 20), true);
    assert.equal(features.isValidKitchenThresholds(20, 10), false, 'warn must precede late');
    assert.equal(features.isValidKitchenThresholds(0, 10), false);
    assert.equal(features.isValidKitchenThresholds(10.5, 20), false, 'whole minutes only');
    assert.deepEqual(features.kitchenThresholds({}), { warn: 10, late: 20 });
    assert.deepEqual(features.kitchenThresholds({ kitchen_warn_minutes: 5, kitchen_late_minutes: 9 }), { warn: 5, late: 9 });
  });
});

// ---------- Phase 3: floor plan view-model ----------
describe('Phase 3 — floor plan view-model (RD-163)', () => {
  const viewkit = require('../public/viewkit');
  test('floorStates carries wait time and the diet-alert attention flag', () => {
    const sentAt = new Date(Date.now() - 12 * 60000).toISOString();
    const tables = [{ id: 't1', label: 'T1', seats: 2, venue: 'dining_room', shape: 'round', pos_x: 20, pos_y: 30 }];
    const feed = [{ id: 'o1', table_id: 't1', status: 'sent', sent_at: sentAt, server_id: 's1', server_name: 'Ava', diet_alert: true }];
    const states = viewkit.floorStates(tables, feed, { now: new Date() });
    assert.equal(states[0].state, 'sent');
    assert.ok(states[0].ageMin >= 11, 'wait comes from the real sent timestamp');
    assert.equal(states[0].attention, true, 'a diet-alert order flags the table');
  });
  test('floorPlanHtml places positioned tables and trays the rest', () => {
    const tables = [
      { id: 't1', label: 'T1', seats: 2, venue: 'dining_room', shape: 'round', pos_x: 20, pos_y: 30 },
      { id: 't2', label: 'T2', seats: 4, venue: 'dining_room', shape: 'square', pos_x: null, pos_y: null },
    ];
    const states = viewkit.floorStates(tables, [], {});
    const html = viewkit.floorPlanHtml(states, (s) => String(s), { editable: true, unplacedLabel: 'Not placed yet:' });
    assert.ok(html.includes('data-plan-table="t1"') && html.includes('left:20%') && html.includes('top:30%'), 'the placed table sits at its saved position');
    assert.ok(html.includes('in-tray') && html.includes('data-plan-table="t2"'), 'the unplaced table waits in the tray, still draggable');
    const ro = viewkit.floorPlanHtml(states, (s) => String(s), { editable: false, unplacedLabel: 'Not placed yet:' });
    assert.ok(ro.includes('data-floor-table="t1"'), 'read-only chips keep the tap path');
    assert.ok(!ro.includes('draggable="true"'), 'read-only chips are not draggable');
  });
});

// ---------- Phase 3: API ----------
describe('Phase 3 — API (RD-157..RD-166)', () => {
  test('floor moves, dish photos, idempotent sends, substitution, undo, all-day, digest — per role', async () => {
    const mgr = await login('manager', 'demo-manager');
    const ava = await login('ava', 'demo-server');
    // An earlier suite's lockout tests leave Ben locked; a manager
    // unlocks him here (the Phase 2 staff rescue) before sign-in.
    await call('POST', '/staff/staff-ben/unlock', { cookie: mgr, body: {} });
    const ben = await login('ben', 'demo-server');
    const kitchen = await login('kitchen', 'demo-kitchen');
    const kiosk = await login('kiosk', 'demo-kiosk');

    // --- Setup: table, peanut-allergy resident, dishes. ---
    const table = await call('POST', '/tables', { cookie: mgr, body: { label: 'P3 Floor', seats: 4, shape: 'round' } });
    assert.equal(table.status, 201);
    const resident = await call('POST', '/residents', { cookie: mgr, body: { first_name: 'Phase', last_name: 'Three', apartment_number: 'P3-A' } });
    assert.equal(resident.status, 201);
    const diet = await call('PUT', `/residents/${resident.body.id}/dietary`, { cookie: mgr, body: { allergies: ['peanuts'], allergy_details: [{ allergen: 'peanuts', severity: 'severe' }], diet_type: 'regular', texture: 'regular', alcohol_allowed: true } });
    assert.equal(diet.status, 200);
    const mkDish = async (name, tags) => {
      const d = await call('POST', '/menu', { cookie: mgr, body: { name, meal_period: 'lunch', category: 'entrée', allergen_tags: tags, texture: 'regular' } });
      assert.equal(d.status, 201, JSON.stringify(d.body));
      return d.body;
    };
    const safeSoup = await mkDish('P3 Safe Soup', []);
    const altSalad = await mkDish('P3 Alt Salad', []);
    const tomatoSoup = await mkDish('P3 Tomato Soup', []);
    const peanutBowl = await mkDish('P3 Peanut Bowl', ['peanuts']);

    // --- RD-163: floor-plan moves are manager-only and audited. ---
    const moved = await call('PATCH', `/tables/${table.body.id}`, { cookie: mgr, body: { pos_x: 22, pos_y: 33 } });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.pos_x, 22); assert.equal(moved.body.pos_y, 33);
    assert.equal((await call('PATCH', `/tables/${table.body.id}`, { cookie: ava, body: { pos_x: 1, pos_y: 1 } })).status, 403, 'a server cannot move a table');
    const afterAva = await call('GET', '/tables', { cookie: mgr });
    assert.equal(afterAva.body.find((x) => x.id === table.body.id).pos_x, 22, 'the refused move changed nothing');
    const audit1 = await call('GET', '/audit', { cookie: mgr });
    assert.ok(audit1.body.some((a) => a.action === 'table_move' && a.entity_id === table.body.id), 'the move is audited as a move');

    // --- RD-157: dish photos, manager-only, validated. ---
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const photo = await call('PUT', `/menu/${safeSoup.id}/photo`, { cookie: mgr, body: { photo_data_url: png } });
    assert.equal(photo.status, 200, JSON.stringify(photo.body));
    assert.equal(photo.body.photo_data_url, png);
    assert.equal((await call('PUT', `/menu/${safeSoup.id}/photo`, { cookie: ava, body: { photo_data_url: png } })).status, 403, 'servers cannot set dish photos');
    assert.equal((await call('PUT', `/menu/${safeSoup.id}/photo`, { cookie: mgr, body: { photo_data_url: 'data:text/html;base64,PHNjcmlwdD4=' } })).status, 400, 'only raster images');
    assert.equal((await call('PUT', `/menu/${safeSoup.id}/photo`, { cookie: mgr, body: { photo_data_url: `data:image/png;base64,${'A'.repeat(700001)}` } })).status, 413, 'oversize refused');
    const menuNow = await call('GET', '/menu', { cookie: ava });
    assert.equal(menuNow.body.find((m) => m.id === safeSoup.id).photo_data_url, png, 'the photo rides the menu feed');
    const photoOff = await call('PUT', `/menu/${safeSoup.id}/photo`, { cookie: mgr, body: { photo_data_url: null } });
    assert.equal(photoOff.status, 200);
    assert.equal(photoOff.body.photo_data_url, null);

    // --- Helpers for the order scenarios. ---
    const seatParty = async (cookie, residentId) => {
      const p = await call('POST', '/parties', { cookie, body: { table_id: table.body.id, meal_period: 'lunch', seats: [{ seat_number: 1, resident_id: residentId }] } });
      assert.equal(p.status, 201, JSON.stringify(p.body));
      return p.body;
    };
    const kitchenCount = async () => (await call('GET', '/orders?scope=kitchen', { cookie: kitchen })).body.length;

    // --- RD-158/RD-166: an idempotent send can never duplicate. ---
    const party1 = await seatParty(ava, resident.body.id);
    const beforeIdem = await kitchenCount();
    const send1 = await call('POST', '/orders', { cookie: ava, body: { party_id: party1.id, client_key: 'p3key-idem-0001', items: [{ seat_id: party1.seats[0].id, menu_item_id: safeSoup.id, quantity: 2 }] } });
    assert.equal(send1.status, 201, JSON.stringify(send1.body));
    const send2 = await call('POST', '/orders', { cookie: ava, body: { party_id: party1.id, client_key: 'p3key-idem-0001', items: [{ seat_id: party1.seats[0].id, menu_item_id: safeSoup.id, quantity: 2 }] } });
    assert.equal(send2.status, 200, 'the retry is a dedupe answer, not a new order');
    assert.equal(send2.body.deduped, true);
    assert.equal(send2.body.id, send1.body.id, 'the retry returns the original order');
    assert.equal(await kitchenCount(), beforeIdem + 1, 'exactly ONE order exists after two sends with one key');
    assert.equal((await call('POST', '/orders', { cookie: ava, body: { party_id: party1.id, client_key: 'bad key!', items: [] } })).status, 400, 'a malformed key is refused');
    // The keyless path is unchanged.
    const partyKeyless = await seatParty(ava, resident.body.id);
    const keyless = await call('POST', '/orders', { cookie: ava, body: { party_id: partyKeyless.id, items: [{ seat_id: partyKeyless.seats[0].id, menu_item_id: tomatoSoup.id, quantity: 1 }] } });
    assert.equal(keyless.status, 201);

    // Self-order dedupe (kiosk channel).
    const beforeSelf = await kitchenCount();
    const self1 = await call('POST', '/self-orders', { cookie: kiosk, body: { resident_id: resident.body.id, meal_period: 'lunch', mode: 'kiosk', client_key: 'p3key-self-0001', items: [{ menu_item_id: safeSoup.id, quantity: 1 }] } });
    assert.equal(self1.status, 201, JSON.stringify(self1.body));
    const self2 = await call('POST', '/self-orders', { cookie: kiosk, body: { resident_id: resident.body.id, meal_period: 'lunch', mode: 'kiosk', client_key: 'p3key-self-0001', items: [{ menu_item_id: safeSoup.id, quantity: 1 }] } });
    assert.equal(self2.status, 200);
    assert.equal(self2.body.deduped, true);
    assert.equal(await kitchenCount(), beforeSelf + 1, 'the kiosk retry also created exactly one order');

    // --- RD-164 (server half): a repeated dish turned red by a diet
    // change is blocked at send, with the reason. ---
    const resident2 = await call('POST', '/residents', { cookie: mgr, body: { first_name: 'Repeat', last_name: 'Tester', apartment_number: 'P3-B' } });
    await call('PUT', `/residents/${resident2.body.id}/dietary`, { cookie: mgr, body: { allergies: [], diet_type: 'regular', texture: 'regular', alcohol_allowed: true } });
    const partyR = await seatParty(ava, resident2.body.id);
    const firstOrder = await call('POST', '/orders', { cookie: ava, body: { party_id: partyR.id, items: [{ seat_id: partyR.seats[0].id, menu_item_id: tomatoSoup.id, quantity: 1 }, { seat_id: partyR.seats[0].id, menu_item_id: peanutBowl.id, quantity: 1 }] } });
    assert.equal(firstOrder.status, 201, 'both dishes were safe for this resident at first');
    const lastOrder = await call('GET', `/residents/${resident2.body.id}/last-order`, { cookie: ava });
    assert.equal(lastOrder.body.items.length, 2, 'the repeat source holds both dishes');
    await call('PUT', `/residents/${resident2.body.id}/dietary`, { cookie: mgr, body: { allergies: ['peanuts'], diet_type: 'regular', texture: 'regular', alcohol_allowed: true } });
    const partyR2 = await seatParty(ava, resident2.body.id);
    const repeatSend = await call('POST', '/orders', { cookie: ava, body: { party_id: partyR2.id, items: lastOrder.body.items.map((i) => ({ seat_id: partyR2.seats[0].id, menu_item_id: i.menu_item_id, quantity: i.quantity })) } });
    assert.equal(repeatSend.status, 422, 'the repeat is re-checked live — the peanut dish now blocks');
    assert.ok(repeatSend.body.blocked.some((b) => b.item_name === 'P3 Peanut Bowl'), 'the block names the dish and its reason rides along');

    // --- RD-159: substitution re-checks, records, and reconciles. ---
    const partyS = await seatParty(ava, resident.body.id);
    const subOrder = await call('POST', '/orders', { cookie: ava, body: { party_id: partyS.id, items: [{ seat_id: partyS.seats[0].id, menu_item_id: safeSoup.id, quantity: 1 }] } });
    assert.equal(subOrder.status, 201);
    const subItem = subOrder.body.items[0];
    const badSub = await call('POST', `/orders/${subOrder.body.id}/items/${subItem.id}/substitute`, { cookie: ava, body: { new_menu_item_id: peanutBowl.id } });
    assert.equal(badSub.status, 422, 'a peanut substitute for a peanut-allergy resident is blocked');
    assert.ok(badSub.body.blocked[0].conflicts.some((c) => c.type === 'allergen'));
    const goodSub = await call('POST', `/orders/${subOrder.body.id}/items/${subItem.id}/substitute`, { cookie: ava, body: { new_menu_item_id: altSalad.id } });
    assert.equal(goodSub.status, 200, JSON.stringify(goodSub.body));
    const subbedRow = goodSub.body.items.find((i) => i.id === subItem.id);
    assert.equal(subbedRow.item_name, 'P3 Alt Salad');
    assert.equal(subbedRow.substituted_from_name, 'P3 Safe Soup', 'the ticket shows subbed: X → Y');
    assert.equal((await call('POST', `/orders/${subOrder.body.id}/items/${subItem.id}/substitute`, { cookie: ben, body: { new_menu_item_id: tomatoSoup.id } })).status, 403, 'another server cannot substitute on this order');
    const audit2 = await call('GET', '/audit', { cookie: mgr });
    assert.ok(audit2.body.some((a) => a.action === 'order_item_substitute' && a.entity_id === subOrder.body.id), 'the substitution is audited');
    // A manager override can substitute past a block — reasoned, logged.
    const partyS2 = await seatParty(ava, resident.body.id);
    const subOrder2 = await call('POST', '/orders', { cookie: ava, body: { party_id: partyS2.id, items: [{ seat_id: partyS2.seats[0].id, menu_item_id: tomatoSoup.id, quantity: 1 }] } });
    const ovSub = await call('POST', `/orders/${subOrder2.body.id}/items/${subOrder2.body.items[0].id}/substitute`, { cookie: ava, body: { new_menu_item_id: peanutBowl.id, override: { login_name: 'manager', password: 'demo-manager', reason: 'Resident insists; epi-pen at the table.' } } });
    assert.equal(ovSub.status, 200, JSON.stringify(ovSub.body));
    const ovLog = await call('GET', '/reports/overrides', { cookie: mgr });
    assert.ok(ovLog.body.some((r) => r.reason && r.reason.includes('epi-pen')), 'the override and its reason are in the permanent log');
    // Substitutions stop once the kitchen is done with the ticket.
    await call('POST', `/orders/${subOrder.body.id}/status`, { cookie: kitchen, body: { to: 'preparing' } });
    await call('POST', `/orders/${subOrder.body.id}/status`, { cookie: kitchen, body: { to: 'ready' } });
    await call('POST', `/orders/${subOrder.body.id}/status`, { cookie: ava, body: { to: 'served' } });
    assert.equal((await call('POST', `/orders/${subOrder.body.id}/items/${subItem.id}/substitute`, { cookie: ava, body: { new_menu_item_id: tomatoSoup.id } })).status, 409, 'no substitutions on a served order');

    // --- RD-160: kitchen undo, server-enforced and audited. ---
    const partyU = await seatParty(ava, resident.body.id);
    const undoOrder = await call('POST', '/orders', { cookie: ava, body: { party_id: partyU.id, items: [{ seat_id: partyU.seats[0].id, menu_item_id: tomatoSoup.id, quantity: 1 }] } });
    assert.equal(undoOrder.status, 201);
    const undoId = undoOrder.body.id;
    const kitchenView = await call('GET', '/orders?scope=kitchen', { cookie: kitchen });
    assert.equal(kitchenView.body.find((o) => o.id === undoId).can_undo, false, 'a fresh ticket offers no undo');
    await call('POST', `/orders/${undoId}/status`, { cookie: kitchen, body: { to: 'preparing' } });
    await call('POST', `/orders/${undoId}/status`, { cookie: kitchen, body: { to: 'ready' } });
    assert.equal((await call('POST', `/orders/${undoId}/undo-status`, { cookie: ava, body: {} })).status, 403, 'servers cannot undo kitchen changes');
    const undone = await call('POST', `/orders/${undoId}/undo-status`, { cookie: kitchen, body: {} });
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    assert.equal(undone.body.status, 'preparing', 'ready → preparing');
    const undone2 = await call('POST', `/orders/${undoId}/undo-status`, { cookie: mgr, body: {} });
    assert.equal(undone2.status, 200);
    assert.equal(undone2.body.status, 'sent', 'preparing → sent');
    assert.equal((await call('POST', `/orders/${undoId}/undo-status`, { cookie: kitchen, body: {} })).status, 409, 'an undo cannot itself be undone');
    const audit3 = await call('GET', '/audit', { cookie: mgr });
    assert.equal(audit3.body.filter((a) => a.action === 'order_status_undo' && a.entity_id === undoId).length, 2, 'both undos are audited');

    // --- RD-161: kitchen thresholds in Settings. ---
    assert.equal((await call('PATCH', '/settings', { cookie: mgr, body: { kitchen_warn_minutes: 30, kitchen_late_minutes: 10 } })).status, 400, 'warn must precede late');
    const thr = await call('PATCH', '/settings', { cookie: mgr, body: { kitchen_warn_minutes: 5, kitchen_late_minutes: 9 } });
    assert.equal(thr.status, 200);
    assert.equal(thr.body.kitchen_warn_minutes, 5);
    await call('PATCH', '/settings', { cookie: mgr, body: { kitchen_warn_minutes: 10, kitchen_late_minutes: 20 } });

    // --- RD-161: all-day count matches the day's orders. ---
    const allDay = await call('GET', '/kitchen/all-day', { cookie: kitchen });
    assert.equal(allDay.status, 200);
    const byName = Object.fromEntries(allDay.body.items.map((i) => [i.name, i]));
    assert.equal(byName['P3 Safe Soup'].quantity, 3, 'soup: 2 (idem order) + 1 (kiosk) — the subbed one left as salad');
    assert.equal(byName['P3 Alt Salad'].quantity, 1, 'the substitution counts the dish actually cooked');
    assert.equal(byName['P3 Tomato Soup'].quantity, 3, 'tomato: keyless 1 + first order 1 + undo order 1 (the override-substituted one left as peanut; the digest section sends one more after this check)');
    assert.equal(byName['P3 Peanut Bowl'].quantity, 2, 'peanut: first order 1 + override-substituted 1');
    assert.equal((await call('GET', '/kitchen/all-day', { cookie: ava })).status, 403, 'the all-day count is kitchen/manager only');

    // --- RD-162: the change digest. ---
    const d1 = await call('GET', '/live/digest', { cookie: ava });
    assert.equal(d1.status, 200);
    assert.ok(typeof d1.body.digest === 'string' && d1.body.digest.length >= 8);
    const d2 = await call('GET', '/live/digest', { cookie: ava });
    assert.equal(d2.body.digest, d1.body.digest, 'no change → same digest');
    const partyD = await seatParty(ava, resident.body.id);
    await call('POST', '/orders', { cookie: ava, body: { party_id: partyD.id, items: [{ seat_id: partyD.seats[0].id, menu_item_id: tomatoSoup.id, quantity: 1 }] } });
    const d3 = await call('GET', '/live/digest', { cookie: ava });
    assert.notEqual(d3.body.digest, d1.body.digest, 'a new order changes the digest');

    // --- Floor feed: state + attention flag ride along. ---
    const floor = await call('GET', '/orders?scope=floor', { cookie: ava });
    assert.equal(floor.status, 200);
    assert.ok(floor.body.every((r) => typeof r.diet_alert === 'boolean'), 'every floor row carries the attention flag');

    // --- Demo visitor: read-only across every Phase 3 surface. ---
    const demoAcct = await call('POST', '/staff/demo-account', { cookie: mgr, body: {} });
    const demo = await login('demo', demoAcct.body.password);
    assert.equal((await call('GET', '/live/digest', { cookie: demo })).status, 200, 'the demo visitor sees live state');
    assert.equal((await call('PATCH', `/tables/${table.body.id}`, { cookie: demo, body: { pos_x: 5, pos_y: 5 } })).status, 403, 'no floor moves');
    assert.equal((await call('POST', `/orders/${undoId}/undo-status`, { cookie: demo, body: {} })).status, 403, 'no undo');
    assert.equal((await call('POST', `/orders/${subOrder.body.id}/items/${subItem.id}/substitute`, { cookie: demo, body: { new_menu_item_id: tomatoSoup.id } })).status, 403, 'no substitutions');
    assert.equal((await call('PUT', `/menu/${safeSoup.id}/photo`, { cookie: demo, body: { photo_data_url: png } })).status, 403, 'no dish photos');
    assert.equal((await call('GET', '/kitchen/all-day', { cookie: demo })).status, 403, 'no all-day count');
    const beforeDemoSend = await kitchenCount();
    assert.equal((await call('POST', '/orders', { cookie: demo, body: { party_id: party1.id, client_key: 'p3key-demo-0001', items: [] } })).status, 403, 'no sends');
    assert.equal(await kitchenCount(), beforeDemoSend, 'the demo attempts created nothing');
  });
});

// ---------- Phase 3: client sources + manifest ----------
describe('Phase 3 — client sources (RD-157..RD-166)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const pub = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  test('Phase 3 surfaces exist', () => {
    const appSrc = pub('app.js');
    const viewSrc = pub('viewkit.js');
    const indexSrc = pub('index.html');
    assert.ok(viewSrc.includes('floorPlanHtml'), 'the floor plan renderer exists (RD-163)');
    assert.ok(appSrc.includes('wireFloorPlan'), 'managers drag; everyone else taps (RD-163)');
    assert.ok(appSrc.includes("api('/live/digest')") && appSrc.includes('startLivePoller'), 'one digest poller drives live updates (RD-162)');
    assert.ok(!appSrc.includes('}, 30000);') || appSrc.includes('data-age-from'), 'the old fixed floor timer is gone');
    assert.ok(appSrc.includes('rd-pending-sends') && appSrc.includes('client_key'), 'pending sends persist on-device with their keys (RD-166)');
    assert.ok(appSrc.includes('sendKeyForCart'), 'one key per cart send (RD-158)');
    assert.ok(appSrc.includes('addItemsWithReport'), 'usual/repeat report what they could not add (RD-164)');
    assert.ok(appSrc.includes('data-course'), 'per-line course picker rides the course-hold (RD-164)');
    assert.ok(appSrc.includes('openSubstituteDialog'), 'the substitution dialog exists (RD-159)');
    assert.ok(appSrc.includes('data-undo') && appSrc.includes('undo-status'), 'the kitchen undo button exists (RD-160)');
    assert.ok(appSrc.includes('/kitchen/all-day'), 'the all-day panel is wired (RD-161)');
    assert.ok(appSrc.includes('kdsBeep') && appSrc.includes('AudioContext'), 'the beep is generated in code — no sound files (RD-161)');
    assert.ok(appSrc.includes('/photo`') || appSrc.includes('/photo\''), 'dish photo upload is wired (RD-157)');
    assert.ok(indexSrc.includes('floor-view-plan'), 'the Plan toggle exists');
    assert.ok(indexSrc.includes('kds-allday') && indexSrc.includes('kds-sound'), 'the kitchen panel + sound toggle exist');
    assert.ok(indexSrc.includes('pending-btn') && indexSrc.includes('net-indicator'), 'the pending/connection indicators exist');
    assert.ok(indexSrc.includes('apple-touch-icon'), 'the home-screen icon is linked (RD-165)');
  });
  test('the manifest is installable-complete (RD-165)', () => {
    const manifest = JSON.parse(pub('manifest.json'));
    assert.equal(manifest.display, 'standalone');
    assert.ok(manifest.name && manifest.short_name && manifest.start_url);
    assert.equal(manifest.theme_color, '#1d3b2a');
    const sizes = manifest.icons.map((i) => i.sizes);
    assert.ok(sizes.includes('192x192') && sizes.includes('512x512'), 'both required icon sizes ship');
    assert.ok(manifest.icons.some((i) => i.purpose === 'maskable'), 'a maskable icon ships');
    for (const icon of manifest.icons) {
      assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', icon.src)), `icon file exists: ${icon.src}`);
    }
    const sw = pub('sw.js');
    assert.ok(sw.includes('/icons/icon-192.png'), 'the icons are in the offline shell');
  });
  test('i18n parity holds with the Phase 3 keys', () => {
    const vm = require('node:vm');
    const src = pub('app.js');
    const start = src.indexOf('const I18N = ');
    const end = src.indexOf('\n};', start);
    const I18N = vm.runInNewContext(`(${src.slice(start + 'const I18N = '.length, end + 2)})`);
    assert.deepEqual(Object.keys(I18N.es).sort(), Object.keys(I18N.en).sort(), 'es carries exactly the en key set');
    for (const key of ['plan_view', 'substitute', 'undo', 'all_day', 'not_sent', 'pending_sends', 'offline', 'draft_found', 'kitchen_times_title']) {
      assert.ok(I18N.en[key], `en has ${key}`);
      assert.ok(I18N.es[key] && I18N.es[key] !== I18N.en[key], `es has a real translation for ${key}`);
    }
  });
});

// ============================================================
// Phase 4 — Residents & Families (RD-168..RD-178)
// ============================================================
function makeApp4() { return createApp(createMemoryStore(buildSeed())); }
async function call4(a, method, path, { cookie, body } = {}) {
  return a.handle({ method, url: `http://x/api${path}`, headers: cookie ? { cookie } : {}, body: body || {} });
}
async function staff4(a, login_name, password) {
  const r = await call4(a, 'POST', '/login', { body: { login_name, password } });
  assert.equal(r.status, 200, `staff login ${login_name}: ${JSON.stringify(r.body)}`);
  return r.headers['Set-Cookie'].split(';')[0];
}
const FAM_PW = 'Family-Pass-1';
async function invite4(a, mgr, { resident_id = 'res-margaret', email = 'dana@example.com', family_name = 'Dana Ellis' } = {}) {
  const inv = await call4(a, 'POST', '/family-admin/invites', { cookie: mgr, body: { resident_id, family_name, email } });
  assert.equal(inv.status, 201, `invite: ${JSON.stringify(inv.body)}`);
  return inv.body;
}
async function familyAccount4(a, mgr, opts = {}) {
  const inv = await invite4(a, mgr, opts);
  const acc = await call4(a, 'POST', '/family/invite/accept', { body: { token: inv.invite_token, password: FAM_PW } });
  assert.equal(acc.status, 201, `accept: ${JSON.stringify(acc.body)}`);
  const loginRes = await call4(a, 'POST', '/family/login', { body: { email: opts.email || 'dana@example.com', password: FAM_PW } });
  assert.equal(loginRes.status, 200, `family login: ${JSON.stringify(loginRes.body)}`);
  return { inv, account: acc.body, cookie: loginRes.headers['Set-Cookie'].split(';')[0] };
}
async function consent4(a, mgr, accountId, resident_id = 'res-margaret') {
  const r = await call4(a, 'POST', '/family-admin/consents', { cookie: mgr, body: { family_account_id: accountId, resident_id, scope: 'menu, guest meals, preferences, reservations', notes: 'Recorded per facility practice.' } });
  assert.equal(r.status, 201, `consent: ${JSON.stringify(r.body)}`);
  return r.body;
}
const today4 = () => new Date().toISOString().slice(0, 10);

describe('Phase 4 — family auth, consent, preferences (RD-170..RD-173)', () => {
  test('no invite, no account: family login and family routes refuse strangers', async () => {
    const a = makeApp4();
    assert.equal((await call4(a, 'POST', '/family/login', { body: { email: 'nobody@example.com', password: 'Whatever-123' } })).status, 401);
    assert.equal((await call4(a, 'GET', '/family/me')).status, 401);
    assert.equal((await call4(a, 'GET', '/family/menu')).status, 401);
    assert.equal((await call4(a, 'POST', '/family/invite/accept', { body: { token: 'not-a-real-token', password: FAM_PW } })).status, 400);
  });

  test('invite tokens are single-use and hashed at rest; the password policy applies', async () => {
    const store = createMemoryStore(buildSeed());
    const a = createApp(store);
    const mgr = await staff4(a, 'manager', 'demo-manager');
    const inv = await invite4(a, mgr);
    const rows = await store.list('family_invites');
    assert.equal(rows.length, 1);
    assert.ok(rows[0].token_hash && rows[0].token_hash !== inv.invite_token, 'the raw token is never stored');
    assert.equal(rows[0].token_hash, auth.hashToken(inv.invite_token), 'the stored value is the token hash');
    const weak = await call4(a, 'POST', '/family/invite/accept', { body: { token: inv.invite_token, password: 'short' } });
    assert.equal(weak.status, 400, 'the facility password policy refuses a weak family password');
    const acc = await call4(a, 'POST', '/family/invite/accept', { body: { token: inv.invite_token, password: FAM_PW } });
    assert.equal(acc.status, 201);
    const reuse = await call4(a, 'POST', '/family/invite/accept', { body: { token: inv.invite_token, password: FAM_PW } });
    assert.equal(reuse.status, 400, 'a used invite cannot create a second account');
    const badPw = await call4(a, 'POST', '/family/login', { body: { email: 'dana@example.com', password: 'Wrong-Pass-9' } });
    assert.equal(badPw.status, 401);
    const good = await call4(a, 'POST', '/family/login', { body: { email: 'dana@example.com', password: FAM_PW } });
    assert.equal(good.status, 200);
    assert.equal(good.body.role, 'family');
  });

  test('no data before consent; consent opens exactly one resident', async () => {
    const a = makeApp4();
    const mgr = await staff4(a, 'manager', 'demo-manager');
    const fam = await familyAccount4(a, mgr);
    const me = await call4(a, 'GET', '/family/me', { cookie: fam.cookie });
    assert.equal(me.status, 200);
    assert.equal(me.body.consent, null);
    assert.equal((await call4(a, 'GET', '/family/menu', { cookie: fam.cookie })).status, 403);
    assert.equal((await call4(a, 'GET', '/family/home', { cookie: fam.cookie })).status, 403);
    assert.equal((await call4(a, 'POST', '/family/preferences', { cookie: fam.cookie, body: { kind: 'like', text: 'x' } })).status, 403);
    await consent4(a, mgr, fam.account.id);
    const home = await call4(a, 'GET', '/family/home', { cookie: fam.cookie });
    assert.equal(home.status, 200);
    assert.equal(home.body.resident.id, 'res-margaret');
    const menu = await call4(a, 'GET', '/family/menu', { cookie: fam.cookie });
    assert.equal(menu.status, 200);
    assert.ok(menu.body.items.length > 0);
    const other = await call4(a, 'POST', '/family/reservations', { cookie: fam.cookie, body: { resident_id: 'res-ruth', table_id: 'tbl-2', service_date: today4(), meal_period: 'lunch', party_size: 2 } });
    assert.equal(other.status, 403, 'a family account can never act for a second resident');
  });

  test('family and staff sessions are different worlds (allowlist, both directions)', async () => {
    const a = makeApp4();
    const mgr = await staff4(a, 'manager', 'demo-manager');
    const fam = await familyAccount4(a, mgr);
    await consent4(a, mgr, fam.account.id);
    assert.equal((await call4(a, 'GET', '/me', { cookie: fam.cookie })).status, 401, 'a family cookie is not a staff session');
    assert.equal((await call4(a, 'GET', '/residents/res-margaret/dietary', { cookie: fam.cookie })).status, 401);
    assert.equal((await call4(a, 'PUT', '/residents/res-margaret/dietary', { cookie: fam.cookie, body: { allergies: [] } })).status, 401, 'family can never write the dietary record');
    assert.equal((await call4(a, 'GET', '/family-admin/preferences', { cookie: fam.cookie })).status, 401, 'family cannot reach the staff review queue');
    assert.equal((await call4(a, 'GET', '/family/me', { cookie: mgr })).status, 401, 'a staff cookie is not a family session');
    assert.equal((await call4(a, 'GET', '/family/anything-else', { cookie: fam.cookie })).status, 404, 'the family surface is an allowlist — unknown paths 404');
  });

  test('preferences: queue → approval writes a resident note + favorite; the dietary record is byte-identical', async () => {
    const a = makeApp4();
    const mgr = await staff4(a, 'manager', 'demo-manager');
    const fam = await familyAccount4(a, mgr);
    await consent4(a, mgr, fam.account.id);
    const dietaryBefore = JSON.stringify((await call4(a, 'GET', '/residents/res-margaret/dietary', { cookie: mgr })).body);
    const sub = await call4(a, 'POST', '/family/preferences', { cookie: fam.cookie, body: { kind: 'like', menu_item_id: 'mi-garden-salad', text: 'She loves the garden salad at lunch.' } });
    assert.equal(sub.status, 201, JSON.stringify(sub.body));
    assert.equal(sub.body.status, 'pending');
    const queue = await call4(a, 'GET', '/family-admin/preferences?status=pending', { cookie: mgr });
    assert.equal(queue.body.length, 1);
    const review = await call4(a, 'POST', `/family-admin/preferences/${sub.body.id}/review`, { cookie: mgr, body: { decision: 'approved' } });
    assert.equal(review.status, 200);
    const resident = await call4(a, 'GET', '/residents/res-margaret', { cookie: mgr });
    assert.ok(resident.body.preference_notes.includes('Family preference'), 'the approved preference became a resident note');
    assert.ok(resident.body.preference_notes.includes('garden salad'), 'with its text');
    assert.ok((resident.body.favorites || []).some((f) => f.menu_item_id === 'mi-garden-salad'), 'an approved like also became a favorite');
    const dietaryAfter = JSON.stringify((await call4(a, 'GET', '/residents/res-margaret/dietary', { cookie: mgr })).body);
    assert.equal(dietaryAfter, dietaryBefore, 'RD-173: preferences never touch the dietary record — byte-identical');
    const mine = await call4(a, 'GET', '/family/preferences', { cookie: fam.cookie });
    assert.equal(mine.body[0].status, 'approved', 'the family member sees the outcome');
  });

  test('guest meals: red is blocked at booking; a safe booking approves and releases to a labeled guest order', async () => {
    const a = makeApp4();
    const mgr = await staff4(a, 'manager', 'demo-manager');
    const ava = await staff4(a, 'ava', 'demo-server');
    const fam = await familyAccount4(a, mgr);
    await consent4(a, mgr, fam.account.id);
    const red = await call4(a, 'POST', '/family/guest-meals', { cookie: fam.cookie, body: { service_date: today4(), meal_period: 'lunch', table_id: 'tbl-1', guest_name: 'Dana', guest_count: 1, resident_items: [{ menu_item_id: 'mi-peanut-noodles', qty: 1 }], override: { reason: 'family says it is fine' } } });
    assert.equal(red.status, 422, 'the engine blocks a peanut dish for a peanut-allergy resident — a family override is ignored');
    assert.ok(red.body.blocked && red.body.blocked.length >= 1);
    const safe = await call4(a, 'POST', '/family/guest-meals', { cookie: fam.cookie, body: { service_date: today4(), meal_period: 'lunch', table_id: 'tbl-1', guest_name: 'Dana', guest_count: 1, resident_items: [{ menu_item_id: 'mi-garden-salad', qty: 1 }], guest_items: [{ menu_item_id: 'mi-fruit-cup', qty: 1 }] } });
    assert.equal(safe.status, 201, JSON.stringify(safe.body));
    assert.equal(safe.body.status, 'pending_review');
    const earlyRelease = await call4(a, 'POST', `/family-admin/guest-meals/${safe.body.id}/release`, { cookie: ava, body: {} });
    assert.equal(earlyRelease.status, 409, 'an unapproved booking cannot be released');
    const famRelease = await call4(a, 'POST', `/family-admin/guest-meals/${safe.body.id}/release`, { cookie: fam.cookie, body: {} });
    assert.equal(famRelease.status, 401, 'family can never release their own booking');
    const approve = await call4(a, 'POST', `/family-admin/guest-meals/${safe.body.id}/review`, { cookie: mgr, body: { decision: 'approved' } });
    assert.equal(approve.status, 200);
    const release = await call4(a, 'POST', `/family-admin/guest-meals/${safe.body.id}/release`, { cookie: ava, body: {} });
    assert.equal(release.status, 201, JSON.stringify(release.body));
    const order = release.body; // the release returns the full order bundle
    const guestItem = order.items.find((i) => i.guest_label && /Dana/.test(i.guest_label));
    assert.ok(guestItem, 'the guest dishes ride a seat labeled with the guest name');
    assert.equal(guestItem.item_name, 'Fresh Fruit Cup');
    const residentItem = order.items.find((i) => i.resident_name === 'Margaret Ellis');
    assert.ok(residentItem && residentItem.item_name === 'Garden Salad', 'the resident dish is on the ticket under the resident');
  });

  test('a diet change between approval and release re-blocks; only a reasoned manager override releases', async () => {
    const a = makeApp4();
    const mgr = await staff4(a, 'manager', 'demo-manager');
    const ava = await staff4(a, 'ava', 'demo-server');
    const fam = await familyAccount4(a, mgr);
    await consent4(a, mgr, fam.account.id);
    const safe = await call4(a, 'POST', '/family/guest-meals', { cookie: fam.cookie, body: { service_date: today4(), meal_period: 'lunch', table_id: 'tbl-2', guest_name: 'Dana', guest_count: 1, resident_items: [{ menu_item_id: 'mi-garden-salad', qty: 1 }] } });
    assert.equal(safe.status, 201, 'the garden salad is safe on the current record');
    await call4(a, 'POST', `/family-admin/guest-meals/${safe.body.id}/review`, { cookie: mgr, body: { decision: 'approved' } });
    const dietaryNow = (await call4(a, 'GET', '/residents/res-margaret/dietary', { cookie: mgr })).body.dietary;
    const put = await call4(a, 'PUT', '/residents/res-margaret/dietary', { cookie: mgr, body: { ...dietaryNow, texture: 'pureed' } });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    const blocked = await call4(a, 'POST', `/family-admin/guest-meals/${safe.body.id}/release`, { cookie: ava, body: {} });
    assert.equal(blocked.status, 422, 'the release re-runs the engine against the CURRENT record');
    const noReason = await call4(a, 'POST', `/family-admin/guest-meals/${safe.body.id}/release`, { cookie: mgr, body: {} });
    assert.equal(noReason.status, 400, 'even a manager needs a typed reason (the engine refuses a reason-less override)');
    const released = await call4(a, 'POST', `/family-admin/guest-meals/${safe.body.id}/release`, { cookie: mgr, body: { override: { reason: 'Care team confirmed a small portion is fine per the care plan note.' } } });
    assert.equal(released.status, 201, JSON.stringify(released.body));
    const log = await call4(a, 'GET', '/reports/overrides', { cookie: mgr });
    assert.ok((log.body.overrides || log.body).some((o) => o.order_id === released.body.id), 'the override is in the permanent log');
  });

  test('revoking consent and deactivating the account cut access immediately', async () => {
    const a = makeApp4();
    const mgr = await staff4(a, 'manager', 'demo-manager');
    const fam = await familyAccount4(a, mgr);
    const consent = await consent4(a, mgr, fam.account.id);
    assert.equal((await call4(a, 'GET', '/family/menu', { cookie: fam.cookie })).status, 200);
    const revoke = await call4(a, 'POST', `/family-admin/consents/${consent.id}/revoke`, { cookie: mgr, body: {} });
    assert.equal(revoke.status, 200);
    assert.equal((await call4(a, 'GET', '/family/menu', { cookie: fam.cookie })).status, 403, 'the very next request is refused');
    await consent4(a, mgr, fam.account.id);
    assert.equal((await call4(a, 'GET', '/family/menu', { cookie: fam.cookie })).status, 200);
    const deact = await call4(a, 'POST', `/family-admin/accounts/${fam.account.id}/deactivate`, { cookie: mgr, body: {} });
    assert.equal(deact.status, 200);
    assert.equal((await call4(a, 'GET', '/family/me', { cookie: fam.cookie })).status, 401, 'deactivation kills the live session too');
  });

  test('the demo visitor stays read-only and out of family administration', async () => {
    const a = makeApp4();
    const mgr = await staff4(a, 'manager', 'demo-manager');
    const demoAcct = await call4(a, 'POST', '/staff/demo-account', { cookie: mgr, body: {} });
    assert.ok([200, 201].includes(demoAcct.status), 'demo account created (201) or reset (200)');
    const demo = await staff4(a, 'demo', demoAcct.body.password);
    assert.equal((await call4(a, 'GET', '/family-admin/preferences', { cookie: demo })).status, 403);
    assert.equal((await call4(a, 'POST', '/family-admin/invites', { cookie: demo, body: { resident_id: 'res-margaret', family_name: 'X', email: 'x@example.com' } })).status, 403);
    assert.equal((await call4(a, 'POST', '/events', { cookie: demo, body: { title: 'X', event_date: today4() } })).status, 403);
  });
});

describe('Phase 4 — reservations, birthdays, events (RD-174..RD-176)', () => {
  test('double-booking a table + meal period is refused; cancelling frees it', async () => {
    const a = makeApp4();
    const mgr = await staff4(a, 'manager', 'demo-manager');
    const body = { resident_id: 'res-margaret', table_id: 'tbl-3', service_date: today4(), meal_period: 'dinner', party_size: 4, guest_count: 2, guest_name: 'Family' };
    const first = await call4(a, 'POST', '/reservations', { cookie: mgr, body });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const clash = await call4(a, 'POST', '/reservations', { cookie: mgr, body: { ...body, resident_id: 'res-ruth' } });
    assert.equal(clash.status, 409);
    assert.match(clash.body.error, /already reserved/);
    const otherPeriod = await call4(a, 'POST', '/reservations', { cookie: mgr, body: { ...body, meal_period: 'lunch' } });
    assert.equal(otherPeriod.status, 201, 'a different meal period is a different slot');
    const cancel = await call4(a, 'POST', `/reservations/${first.body.id}/cancel`, { cookie: mgr, body: {} });
    assert.equal(cancel.status, 200);
    const rebook = await call4(a, 'POST', '/reservations', { cookie: mgr, body });
    assert.equal(rebook.status, 201, 'a cancelled slot can be booked again');
    const list = await call4(a, 'GET', `/reservations?date=${today4()}`, { cookie: mgr });
    assert.ok(list.body.reservations.some((r) => r.id === rebook.body.id && r.resident_name === 'Margaret Ellis'));
  });

  test('family reservations: own resident only, same conflict rule', async () => {
    const a = makeApp4();
    const mgr = await staff4(a, 'manager', 'demo-manager');
    const fam = await familyAccount4(a, mgr);
    await consent4(a, mgr, fam.account.id);
    const staffBook = await call4(a, 'POST', '/reservations', { cookie: mgr, body: { resident_id: 'res-ruth', table_id: 'tbl-4', service_date: today4(), meal_period: 'lunch', party_size: 2 } });
    assert.equal(staffBook.status, 201);
    const clash = await call4(a, 'POST', '/family/reservations', { cookie: fam.cookie, body: { table_id: 'tbl-4', service_date: today4(), meal_period: 'lunch', party_size: 3 } });
    assert.equal(clash.status, 409, 'a family booking hits the same server-side conflict rule');
    const ok = await call4(a, 'POST', '/family/reservations', { cookie: fam.cookie, body: { table_id: 'tbl-5', service_date: today4(), meal_period: 'lunch', party_size: 3, guest_name: 'Dana' } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.resident_id, 'res-margaret', 'the resident always comes from the consent, never the request');
    const mine = await call4(a, 'GET', '/family/reservations', { cookie: fam.cookie });
    assert.equal(mine.body.length, 1);
  });

  test('birthdays: month/day residents appear in the upcoming list; invalid month/day is refused', async () => {
    const a = makeApp4();
    const mgr = await staff4(a, 'manager', 'demo-manager');
    const in10 = new Date(Date.now() + 10 * 86400000);
    const created = await call4(a, 'POST', '/residents', { cookie: mgr, body: { first_name: 'Nadia', last_name: 'Test', apartment_number: 'T10', birth_month: in10.getUTCMonth() + 1, birth_day: in10.getUTCDate() } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const list = await call4(a, 'GET', '/residents/birthdays/upcoming?days=30', { cookie: mgr });
    const nadia = list.body.birthdays.find((b) => b.resident_id === created.body.id);
    assert.ok(nadia, 'the month/day-only resident is listed');
    assert.equal(nadia.days_until, 10);
    assert.equal(nadia.turning_age, null, 'no birth year on file — no invented age');
    const margaret = list.body.birthdays.find((b) => b.resident_id === 'res-margaret');
    assert.ok(margaret && margaret.days_until === 0 && margaret.turning_age === new Date().getUTCFullYear() - 1941, 'the seeded full-date birthday is today with a real turning age');
    const bad = await call4(a, 'POST', '/residents', { cookie: mgr, body: { first_name: 'Bad', last_name: 'Date', apartment_number: 'T11', birth_month: 13, birth_day: 5 } });
    assert.equal(bad.status, 400);
  });

  test('events: manager creates; the board and the family view show it; a server cannot create', async () => {
    const a = makeApp4();
    const mgr = await staff4(a, 'manager', 'demo-manager');
    const ava = await staff4(a, 'ava', 'demo-server');
    const fam = await familyAccount4(a, mgr);
    await consent4(a, mgr, fam.account.id);
    const created = await call4(a, 'POST', '/events', { cookie: mgr, body: { title: 'Spring Tea Social', event_date: today4(), meal_period: 'lunch', venue: 'Main dining room', note: 'Families welcome' } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal((await call4(a, 'POST', '/events', { cookie: ava, body: { title: 'Nope', event_date: today4() } })).status, 403);
    const board = await call4(a, 'GET', '/public/menu-board');
    assert.equal(board.status, 200);
    assert.ok(board.body.events.some((e) => e.title === 'Spring Tea Social'), 'the menu board shows today’s event');
    assert.ok(!JSON.stringify(board.body).includes('resident'), 'the board payload still carries no resident data');
    const home = await call4(a, 'GET', '/family/home', { cookie: fam.cookie });
    assert.ok(home.body.events.some((e) => e.title === 'Spring Tea Social'), 'the family view shows it too');
    const del = await call4(a, 'DELETE', `/events/${created.body.id}`, { cookie: mgr });
    assert.equal(del.status, 200);
  });
});

describe('Phase 4 — upcoming birthdays unit (RD-175)', () => {
  const ft = require('../lib/facility-time');
  const settings = { timezone: 'UTC' };
  test('month/day, full date, year wrap, turning age, inactive excluded', () => {
    const now = new Date('2027-12-28T12:00:00Z');
    const residents = [
      { id: 'a', first_name: 'Wrap', last_name: 'Year', birth_month: 1, birth_day: 5, is_active: true },
      { id: 'b', first_name: 'Full', last_name: 'Date', birth_date: '1950-01-02', is_active: true },
      { id: 'c', first_name: 'Far', last_name: 'Away', birth_month: 6, birth_day: 1, is_active: true },
      { id: 'd', first_name: 'Gone', last_name: 'Inactive', birth_month: 12, birth_day: 30, is_active: false },
      { id: 'e', first_name: 'None', last_name: 'OnFile', is_active: true },
    ];
    const out = ft.upcomingBirthdays(residents, settings, now, 30);
    assert.deepEqual(out.map((x) => x.resident_id), ['b', 'a'], 'sorted by days until, wrapped across the year end');
    assert.equal(out[0].days_until, 5);
    assert.equal(out[0].turning_age, 78);
    assert.equal(out[1].days_until, 8);
    assert.equal(out[1].turning_age, null);
  });
});

describe('Phase 4 — kiosk + client sources (RD-168, RD-169, RD-177)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const pub = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  test('kiosk mode: read-aloud wiring, speaker toggle, ≥64px targets', () => {
    const appSrc = pub('app.js');
    const indexSrc = pub('index.html');
    const css = pub('styles.css');
    assert.ok(appSrc.includes('speechSynthesis'), 'read-aloud uses the built-in speech synthesis (RD-169)');
    assert.ok(appSrc.includes('function speak('), 'one speak helper drives every kiosk prompt');
    assert.ok(indexSrc.includes('id="self-speak"'), 'the speaker toggle is on the kiosk screen');
    assert.ok(appSrc.includes('kiosk-mode'), 'entering the kiosk toggles kiosk mode');
    assert.ok(css.includes('body.kiosk-mode #view-self .btn{min-height:64px'), 'kiosk buttons are at least 64px (RD-168)');
    assert.ok(indexSrc.includes('id="view-family"'), 'the family view ships (RD-177)');
    assert.ok(indexSrc.includes('data-mtab="family"') && indexSrc.includes('id="mtab-family"'), 'the manager Family & events tab ships');
    assert.ok(indexSrc.includes('id="fam-invite-code"'), 'the invite-code entry is on the sign-in screen');
    assert.ok(pub('board.html').includes('id="board-events"'), 'the board has the events strip');
  });
  test('i18n parity holds with the Phase 4 keys, including the spoken kiosk outcomes', () => {
    const vm = require('node:vm');
    const src = pub('app.js');
    const start = src.indexOf('const I18N = ');
    const end = src.indexOf('\n};', start);
    const I18N = vm.runInNewContext(`(${src.slice(start + 'const I18N = '.length, end + 2)})`);
    assert.deepEqual(Object.keys(I18N.es).sort(), Object.keys(I18N.en).sort(), 'es carries exactly the en key set');
    for (const key of ['kiosk_blocked', 'kiosk_not_reviewed', 'kiosk_added', 'kiosk_sent', 'fam_signin_title', 'fam_book_title', 'fam_pref_title', 'mf_title', 'mf_consent_note']) {
      assert.ok(I18N.en[key], `en has ${key}`);
      assert.ok(I18N.es[key] && I18N.es[key] !== I18N.en[key], `es has a real translation for ${key}`);
    }
    assert.match(I18N.en.kiosk_blocked, /isn't safe/, 'the blocked message is plain language in English');
    assert.match(I18N.es.kiosk_blocked, /no es seguro/, 'and in Spanish');
    assert.match(I18N.en.kiosk_not_reviewed, /staff member/, 'the not-reviewed message sends the resident to staff, never a silent pass');
  });
  test('the kiosk engine path still blocks red and passes safe (API level)', async () => {
    const a = makeApp4();
    const kiosk = await staff4(a, 'kiosk', 'demo-kiosk');
    const blocked = await call4(a, 'POST', '/self-orders', { cookie: kiosk, body: { resident_id: 'res-margaret', meal_period: 'lunch', mode: 'kiosk', items: [{ menu_item_id: 'mi-peanut-noodles' }] } });
    assert.equal(blocked.status, 422);
    const ok = await call4(a, 'POST', '/self-orders', { cookie: kiosk, body: { resident_id: 'res-margaret', meal_period: 'lunch', mode: 'kiosk', items: [{ menu_item_id: 'mi-garden-salad' }] } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
  });
});
