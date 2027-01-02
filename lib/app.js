'use strict';
/**
 * ResiDine API application. Framework-free request handler used by the
 * Netlify Function (netlify/functions/api.js) and by the test suite.
 *
 * All business rules are enforced here, server-side: role permissions,
 * dietary HARD STOPS, alcohol gating, order status transitions, lockout.
 * An order is only ever shown as Sent after it is stored here.
 */
const crypto = require('crypto');
const auth = require('./auth');
const totp = require('./totp');
const dietary = require('./dietary');
const orders = require('./orders');
const plans = require('./plans');
const features = require('./features');
const cycles = require('./cycles');
const allergens = require('./allergens');
const iddsi = require('./iddsi');
const facilityTime = require('./facility-time');
const { buildSeed } = require('./seed');
const { createRequestStore } = require('./request-store');

const COOKIE_NAME = 'rd_session';
// Phase 4 (RD-170): family accounts are a SEPARATE account type with
// their own cookie and their own session table. A family session can
// never resolve as a staff session (currentStaff reads only
// rd_session → sessions → staff_accounts), and a staff session can
// never resolve as family — the separation is by construction, not
// by a role check that could be forgotten somewhere.
const FAMILY_COOKIE_NAME = 'rd_family';
const FAMILY_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // an invite link lives a week

function json(status, body, extraHeaders = {}) {
  return { status, body, headers: { 'Content-Type': 'application/json', ...extraHeaders } };
}
function fail(status, message, extra = {}) {
  return json(status, { error: message, ...extra });
}
function sessionCookie(token, maxAgeSeconds) {
  return `${COOKIE_NAME}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}
function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return out;
}
function isTodayCelebration(dateStr, now = new Date()) {
  if (!dateStr) return false;
  // Compare UTC month-day on both sides (the demo seed does the same), so
  // the flag cannot disagree with itself when the host's local date differs
  // from UTC. A per-facility timezone setting is future work.
  return dateStr.slice(5, 10) === now.toISOString().slice(5, 10);
}

// Wave 10: password reset by emailed one-time code. The code lives 10
// minutes, allows 5 wrong confirmations before it burns, and each
// account may request at most 3 codes per hour (plus a soft per-IP cap).
const RESET_CODE_TTL_MS = 10 * 60 * 1000;
const RESET_MAX_ATTEMPTS = 5;
const RESET_MAX_REQUESTS_PER_HOUR = 3;
const RESET_MAX_REQUESTS_PER_IP_HOUR = 10;
const RESET_GENERIC_MESSAGE = 'If an account matches, a code has been sent.';
const RESET_GENERIC_ERROR = 'That code is not valid. Check the code and try again, or request a new one.';

// Wave 15: two-factor sign-in. A correct password on a 2FA-enabled
// account issues NO session — it issues a pending challenge instead:
// a random token whose SHA-256 hash is stored server-side, living 5
// minutes, burned after 5 wrong codes. Only a valid authenticator
// code (or an unused recovery code) trades the challenge for a
// session. The challenge token itself is a bearer secret of the same
// strength as a session token, so it is hashed the same way.
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const CHALLENGE_MAX_ATTEMPTS = 5;
const CHALLENGE_GENERIC_ERROR = 'That code is not correct. Check the code and try again.';
const RECOVERY_CODE_COUNT = 10;

function createApp(baseStore, options = {}) {
  // Wave 11: every request runs against a request-scoped memoizing
  // view of the store (lib/request-store.js). Identical reads within
  // one request reach the real store at most once; writes invalidate
  // that table's cached reads; nothing is cached across requests.
  const store = createRequestStore(baseStore);
  // The mailer is injected like the store (tests pass a fake with an
  // outbox). Without one, password-reset codes are recorded as not sent
  // and the Settings screen says email is not configured — the app
  // never claims an email went out when it did not.
  const mailer = options.mailer || null;
  async function currentStaff(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
    if (!token) return null;
    const session = await store.findOne('sessions', { token_hash: auth.hashToken(token) });
    if (!session || session.revoked_at) return null;
    if (new Date(session.expires_at) < new Date()) return null;
    const staff = await store.getById('staff_accounts', session.staff_id);
    if (!staff || !staff.active) return null;
    return staff;
  }
  function requireRole(staff, roles) {
    if (!staff) return fail(401, 'Sign in required.');
    if (!roles.includes(staff.role)) return fail(403, `This action needs one of: ${roles.join(', ')}.`);
    return null;
  }
  // ---------- Phase 4: family sessions & consent (RD-170/RD-171) ----------
  // The family mirror of currentStaff: same token standards
  // (random token, SHA-256 hash at rest, expiry, revocation), a
  // different cookie and a different session table.
  async function currentFamily(req) {
    const token = parseCookies(req.headers.cookie)[FAMILY_COOKIE_NAME];
    if (!token) return null;
    const session = await store.findOne('family_sessions', { token_hash: auth.hashToken(token) });
    if (!session || session.revoked_at) return null;
    if (new Date(session.expires_at) < new Date()) return null;
    const family = await store.getById('family_accounts', session.family_account_id);
    if (!family || !family.active) return null;
    return family;
  }
  function familySessionCookie(token, maxAgeSeconds) {
    return `${FAMILY_COOKIE_NAME}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
  }
  async function issueFamilySession(account) {
    const token = auth.newSessionToken();
    await Promise.all([
      store.insert('family_sessions', {
        family_account_id: account.id, token_hash: auth.hashToken(token),
        expires_at: new Date(Date.now() + auth.SESSION_TTL_MS).toISOString(), revoked_at: null,
      }),
      familyAudit(account, 'family_login_success', 'family_accounts', account.id, {}),
    ]);
    return json(200, { id: account.id, full_name: account.full_name, email: account.email, role: 'family' },
      { 'Set-Cookie': familySessionCookie(token, auth.SESSION_TTL_MS / 1000) });
  }
  // Family actors are not staff, so their audit rows carry a null
  // staff actor and the family account id inside the detail — the
  // trail stays complete and attributable without pretending a
  // family member is an employee.
  async function familyAudit(family, action, entity, entityId, detail) {
    await audit(null, action, entity, entityId, { ...(detail || {}), family_account_id: family ? family.id : null });
  }
  // The ONE door into family data: the account's active consent.
  // Checked fresh on every family data request, so a manager's
  // revocation takes effect on the very next request.
  async function activeConsent(family) {
    if (!family) return null;
    const rows = await store.list('family_consents', { family_account_id: family.id });
    const active = rows.filter((c) => !c.revoked_at)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    return active[0] || null;
  }
  const FAMILY_CONSENT_PENDING = 'Your family access is not active yet. The facility records a resident consent before a family account can see menus, book meals, or send preferences. Please ask the dining team — once consent is recorded, this screen opens.';
  // ---------- Phase 4: family bundles & reservation builder ----------
  async function guestMealBundle(gm) {
    const names = async (rows) => {
      const out = [];
      for (const r of rows || []) {
        const mi = await store.getById('menu_items', r.menu_item_id);
        out.push({ menu_item_id: r.menu_item_id, item_name: mi ? mi.name : '(removed item)', quantity: r.quantity || 1 });
      }
      return out;
    };
    const resident = await store.getById('residents', gm.resident_id);
    const table = gm.table_id ? await store.getById('dining_tables', gm.table_id) : null;
    return {
      ...gm,
      resident_name: resident ? `${resident.first_name} ${resident.last_name}` : null,
      table_label: table ? table.label : null,
      resident_items: await names(gm.resident_items),
      guest_items: await names(gm.guest_items),
    };
  }
  async function preferenceBundle(pref) {
    const resident = await store.getById('residents', pref.resident_id);
    const mi = pref.menu_item_id ? await store.getById('menu_items', pref.menu_item_id) : null;
    const family = await store.getById('family_accounts', pref.family_account_id);
    const reviewer = pref.reviewed_by ? await store.getById('staff_accounts', pref.reviewed_by) : null;
    return {
      ...pref,
      resident_name: resident ? `${resident.first_name} ${resident.last_name}` : null,
      item_name: mi ? mi.name : null,
      family_name: family ? family.full_name : null,
      family_email: family ? family.email : null,
      reviewed_by_name: reviewer ? reviewer.full_name : null,
    };
  }
  async function withReservationNames(r) {
    const resident = await store.getById('residents', r.resident_id);
    const table = await store.getById('dining_tables', r.table_id);
    return {
      ...r,
      resident_name: resident ? `${resident.first_name} ${resident.last_name}` : null,
      apartment_number: resident ? resident.apartment_number : null,
      table_label: table ? table.label : null,
    };
  }
  function reservationView(r) {
    return {
      id: r.id, resident_id: r.resident_id, resident_name: r.resident_name || null,
      apartment_number: r.apartment_number || null,
      table_id: r.table_id, table_label: r.table_label || null,
      service_date: r.service_date, meal_period: r.meal_period,
      party_size: r.party_size, guest_count: r.guest_count || 0,
      guest_name: r.guest_name || '', note: r.note || '', status: r.status,
      booked_by: r.booked_by_family_id ? 'family' : 'staff',
      created_at: r.created_at,
    };
  }
  /**
   * RD-174: one booked reservation per table + date + meal period.
   * Shared by the staff route and the family route so the conflict
   * rule can never drift between the two doors.
   */
  async function buildReservation(input) {
    if (!input.service_date || !cycles.isValidDateString(input.service_date)) {
      return { error: fail(400, 'service_date must be a date (YYYY-MM-DD).') };
    }
    if (!facilityTime.PERIODS.includes(input.meal_period)) {
      return { error: fail(400, 'meal_period must be breakfast, lunch, or dinner.') };
    }
    const resident = await store.getById('residents', input.resident_id);
    if (!resident || resident.active === false) return { error: fail(400, 'Resident not found or inactive.') };
    const table = input.table_id ? await store.getById('dining_tables', input.table_id) : null;
    if (!table) return { error: fail(400, 'Choose a table for the reservation.') };
    const partySize = Number.isInteger(input.party_size) && input.party_size >= 1 && input.party_size <= 50 ? input.party_size : null;
    if (!partySize) return { error: fail(400, 'party_size must be a whole number between 1 and 50.') };
    const guestCount = Number.isInteger(input.guest_count) && input.guest_count >= 0 && input.guest_count <= 49 ? input.guest_count : 0;
    const clash = (await store.list('reservations', {
      table_id: table.id, service_date: input.service_date, meal_period: input.meal_period,
    })).find((r) => r.status === 'booked');
    if (clash) {
      return { error: fail(409, `${table.label} is already reserved for ${input.meal_period} on ${input.service_date}. Choose another table or another meal.`) };
    }
    const row = await store.insert('reservations', {
      resident_id: resident.id, table_id: table.id, service_date: input.service_date,
      meal_period: input.meal_period, party_size: partySize, guest_count: guestCount,
      guest_name: String(input.guest_name || '').slice(0, 80), note: String(input.note || '').slice(0, 500),
      booked_by_staff_id: input.booked_by_staff_id || null,
      booked_by_family_id: input.booked_by_family_id || null,
      status: 'booked',
    });
    return { row, view: reservationView(await withReservationNames(row)) };
  }
  // Phase 4 (RD-175): validate a submitted month/day-only birthday.
  // Absent fields mean "not provided" (nulls); a half-given pair or
  // an impossible date is a 400 — never silently stored.
  function birthMonthDayFromBody(body) {
    const hasM = body.birth_month !== undefined && body.birth_month !== null && body.birth_month !== '';
    const hasD = body.birth_day !== undefined && body.birth_day !== null && body.birth_day !== '';
    if (!hasM && !hasD) return { month: null, day: null };
    const month = Number(body.birth_month);
    const day = Number(body.birth_day);
    if (!hasM || !hasD || !facilityTime.isValidBirthMonthDay(month, day)) {
      return { error: fail(400, 'birth_month and birth_day must be given together and form a real month and day (for example, month 3, day 14).') };
    }
    return { month, day };
  }
  async function audit(actor, action, entity, entityId, detail) {
    await store.insert('audit_log', {
      actor_staff_id: actor ? actor.id : null, action, entity, entity_id: entityId,
      detail: typeof detail === 'string' ? detail : JSON.stringify(detail || {}),
    });
  }
  // ---------- Wave 15: account & security center helpers ----------
  // Issue a session for an account and return the sign-in response.
  // Shared by the password-only login and the two-factor completion,
  // so both paths produce exactly the same session and response.
  async function issueSession(account, auditDetail) {
    const token = auth.newSessionToken();
    // Wave 16: the session insert and the audit insert are
    // independent writes — neither reads the other's result — so
    // they run together and a sign-in pays one round trip of
    // latency for the pair instead of two in sequence. Both still
    // always happen; a failure of either still fails the sign-in.
    await Promise.all([
      store.insert('sessions', {
        staff_id: account.id, token_hash: auth.hashToken(token),
        expires_at: new Date(Date.now() + auth.SESSION_TTL_MS).toISOString(), revoked_at: null,
      }),
      audit(account, 'login_success', 'staff_accounts', account.id, auditDetail || {}),
    ]);
    return json(200, { id: account.id, full_name: account.full_name, role: account.role },
      { 'Set-Cookie': sessionCookie(token, auth.SESSION_TTL_MS / 1000) });
  }
  // The facility password policy (Wave 15): the manager-set minimum
  // length, enforced at every point a password is set. Returns a fail
  // response, or null when the password satisfies the policy.
  async function passwordPolicyFailure(password, label = 'Password') {
    const min = (await settings()).password_min_length;
    if (!password || String(password).length < min) {
      return fail(400, `${label} must be at least ${min} characters.`);
    }
    return null;
  }
  // Wipe an account's recovery codes (re-enrollment, disable, and the
  // manager reset all start from a clean slate).
  async function clearRecoveryCodes(accountId) {
    for (const row of await store.list('totp_recovery_codes', { staff_id: accountId })) {
      await store.remove('totp_recovery_codes', row.id);
    }
  }
  // The account shape that may leave the API: never the password hash,
  // never the TOTP secret — only the fact that 2FA is on.
  function publicAccount(row) {
    if (!row) return row;
    const { password_hash, totp_secret, ...rest } = row;
    return { ...rest, totp_enabled: !!row.totp_enabled };
  }
  // Wave 15: verify the OWNER account's second factor for its own
  // password change. Returns { via } on success or { failure } with a
  // ready-to-return response. The factor is never skipped: the
  // authenticator code when 2FA is on; otherwise the emailed code
  // (same hash-only, 10-minute, 5-attempt machinery as password
  // reset, under its own purpose); and when neither exists the
  // change is blocked outright — the honest outcome is a refusal
  // with instructions, never a weaker check.
  async function verifyOwnerSecondFactor(account, code) {
    if (account.totp_enabled && account.totp_secret) {
      if (code && totp.verifyTotp(account.totp_secret, code)) return { via: 'totp' };
      return { failure: fail(403, 'The owner account also needs the 6-digit code from your authenticator app to change its password.', { second_factor: 'totp' }) };
    }
    if (!auth.isValidEmail(account.email || '') || !mailer || !mailer.configured) {
      return { failure: fail(403, 'The owner account needs a second check to change its password, and neither is available right now: two-factor sign-in is not on, and a code cannot be emailed (no email on file, or email sending is not configured). Turn on two-factor sign-in first, then change the password.', { second_factor: 'none' }) };
    }
    const bad = () => ({ failure: fail(403, 'That security code is not correct. Check the code from your email and try again, or send a new one.', { second_factor: 'email' }) });
    const rows = (await store.list('password_resets', { staff_id: account.id }))
      .filter((r) => !r.used_at && r.purpose === 'owner_password_change')
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    const row = rows[0];
    if (!row) return bad();
    if (new Date(row.expires_at) < new Date()) return bad();
    if ((row.attempts || 0) >= RESET_MAX_ATTEMPTS) return bad();
    const submitted = auth.hashToken(`${account.id}:${String(code || '').trim()}`);
    if (submitted !== row.code_hash) {
      const attempts = (row.attempts || 0) + 1;
      const patch = { attempts };
      if (attempts >= RESET_MAX_ATTEMPTS) patch.used_at = new Date().toISOString(); // burned
      await store.update('password_resets', row.id, patch);
      return bad();
    }
    await store.update('password_resets', row.id, { used_at: new Date().toISOString() });
    return { via: 'email_code' };
  }
  // ---------- Demo data manifest (Wave 9) ----------
  // A demo-data load (the seeded demo store, or a manager's one-click
  // load in a live facility) records a manifest of the record ids it
  // inserted in demo_loads. "Demo data present" is always derived from
  // records that actually exist in the store — never from the stored
  // demo_data flag alone — so the banner cannot claim demo data that
  // was removed, and cannot miss demo data that is still there.
  async function latestDemoLoad() {
    const loads = await store.list('demo_loads', {});
    if (!loads.length) return null;
    return loads.slice().sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0))[loads.length - 1];
  }
  async function demoManifest() {
    const load = await latestDemoLoad();
    return load ? (load.manifest || {}) : {};
  }
  async function demoIdSet() {
    const set = new Set();
    for (const ids of Object.values(await demoManifest())) for (const id of ids || []) set.add(id);
    return set;
  }
  async function demoRecordsPresent() {
    const manifest = await demoManifest();
    for (const table of ['residents', 'menu_items', 'staff_accounts']) {
      const ids = manifest[table] || [];
      if (!ids.length) continue;
      const rows = await store.list(table, {});
      if (rows.some((r) => ids.includes(r.id))) return true;
    }
    return false;
  }
  // Wave 16: the settings row alone, normalized — the attempt
  // threshold, the lockout length, the feature flags, the password
  // policy. This is all the sign-in path needs. The full settings()
  // below adds the demo-data derivation and the mail flag, which cost
  // extra store reads that a sign-in should never pay: against the
  // production store every read is a sequential network round trip,
  // and sign-in is the most latency-sensitive route in the app.
  async function loginSettings() {
    const row = (await store.findOne('facility_settings', { id: 'facility' })) || { alcohol_enabled: true };
    return { ...features.normalizeSettings(row), lockout_minutes: Math.round(auth.LOCKOUT_MS / 60000) };
  }
  async function settings() {
    // Effective settings (Wave 7): feature states expanded to booleans
    // (default on), the login-attempt threshold validated into range,
    // and the lockout length exposed for display. Callers always read
    // through here so a manager's change takes effect immediately.
    // Wave 11: the reads below are memoized per request (see
    // lib/request-store.js), so the many callers inside one request
    // share a single resolution — "immediately" now means the very
    // next request, never the sixth re-read within this one. Wave 16:
    // built on loginSettings(), whose row read is the same memoized
    // call, so routes that need both pay for the row once.
    const out = await loginSettings();
    out.demo_data = await demoRecordsPresent();
    // Wave 10: real mail-configuration state (SMTP_USER / SMTP_PASS set),
    // so the Settings screen can honestly show when password-reset
    // email cannot be sent.
    out.mail_configured = Boolean(mailer && mailer.configured);
    return out;
  }
  const csvCell = (v) => {
    const s = String(v == null ? '' : v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  async function planSummary(residentId) {
    const account = await store.findOne('resident_plan_accounts', { resident_id: residentId });
    if (!account) return null;
    const plan = await store.getById('meal_plans', account.plan_id);
    if (!plan) return null;
    return {
      account_id: account.id, plan_id: plan.id, plan_name: plan.name, plan_type: plan.plan_type,
      balance: account.balance, balance_display: plans.formatBalance(account, plan),
      period_label: account.period_label, overage_policy: plan.overage_policy,
    };
  }
  // ---------- Menu cycles (Wave 9) ----------
  async function activeCycle() {
    const all = await store.list('menu_cycles', {});
    return all.find((c) => c.active) || null;
  }
  async function deactivateOtherCycles(exceptId) {
    for (const c of await store.list('menu_cycles', {})) {
      if (c.id !== exceptId && c.active) await store.update('menu_cycles', c.id, { active: false });
    }
  }
  async function cycleBundle(cycle) {
    const slots = await store.list('menu_cycle_slots', { cycle_id: cycle.id });
    const grouped = new Map();
    for (const s of slots) {
      const key = `${s.day_index}:${s.meal_period}`;
      if (!grouped.has(key)) grouped.set(key, { day_index: s.day_index, meal_period: s.meal_period, menu_item_ids: [] });
      grouped.get(key).menu_item_ids.push(s.menu_item_id);
    }
    return {
      ...cycle,
      total_days: cycles.totalDays(cycle),
      slots: [...grouped.values()].sort((a, b) => a.day_index - b.day_index || a.meal_period.localeCompare(b.meal_period)),
    };
  }
  // The menu a date actually resolves to: the active cycle's items for
  // that date when the planner module is on and a cycle is active, or
  // null (callers then use the full menu). Resolved items are the real
  // menu_items rows, so dietary hard stops and meal-plan rules keep
  // evaluating through the existing paths unchanged.
  async function resolvedMenu(dateStr) {
    const s = await settings();
    if (!features.featureEnabled(s, 'menu_cycle_planner')) return null;
    const cycle = await activeCycle();
    if (!cycle) return null;
    const slots = await store.list('menu_cycle_slots', { cycle_id: cycle.id });
    const res = cycles.itemsForDate(slots, cycle, dateStr);
    if (!res) return null;
    const all = await store.list('menu_items', {});
    const byId = new Map(all.map((i) => [i.id, i]));
    const items = [];
    for (const period of cycles.PERIODS) {
      for (const id of res.byPeriod[period]) {
        const item = byId.get(id);
        if (item) items.push(item);
      }
    }
    return { cycle, position: res.position, items };
  }
  // ---------- Month-end statements (Wave 9) ----------
  // One resident's month from real rows only: settled checks
  // (check_payments) plus meal-plan ledger rows (plan_transactions).
  // A resident with no rows gets honest zeros, never estimates.
  async function statementFor(resident, month) {
    const inMonth = (ts) => !!ts && String(ts).slice(0, 7) === month;
    const account = await store.findOne('resident_plan_accounts', { resident_id: resident.id });
    const plan = account ? await store.getById('meal_plans', account.plan_id) : null;
    const checks = (await store.list('check_payments', { resident_id: resident.id }))
      .filter((c) => c.status === 'settled' && inMonth(c.settled_at))
      .sort((a, b) => new Date(a.settled_at) - new Date(b.settled_at));
    const txns = (await store.list('plan_transactions', { resident_id: resident.id }))
      .filter((t) => inMonth(t.created_at))
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    const sumKind = (kind) => txns.filter((t) => t.kind === kind).reduce((a, t) => a + (t.amount_units || 0), 0);
    const byMethod = {};
    for (const c of checks) byMethod[c.method || 'unknown'] = (byMethod[c.method || 'unknown'] || 0) + (c.amount_cents || 0);
    return {
      resident, account, plan, checks, txns,
      totals: {
        settled_cents: checks.reduce((a, c) => a + (c.amount_cents || 0), 0),
        settled_count: checks.length,
        by_method: byMethod,
        charges_units: sumKind('charge'),
        overage_units: sumKind('overage'),
        adjustments_units: sumKind('adjustment'),
        refunds_units: sumKind('refund'),
        resets_units: sumKind('reset'),
      },
    };
  }
  async function residentBundle(resident, opts = {}) {
    const diet = await store.findOne('resident_dietary', { resident_id: resident.id });
    const favs = await store.list('resident_favorites', { resident_id: resident.id });
    const { photo_data_url, ...rest } = resident;
    // Phase 1 (RD-133): the dietary form shows who last updated the
    // record and when — resolve the updater's name here so the client
    // never has to guess from a raw account id.
    let dietaryOut = diet || null;
    if (diet && diet.updated_by) {
      const updater = await store.getById('staff_accounts', diet.updated_by);
      dietaryOut = { ...diet, updated_by_name: updater ? updater.full_name : null };
    }
    // Phase 2 (RD-149): who reviewed (confirmed) the dietary record
    // and when — the profile and the dietary form show "Reviewed by
    // …" or "Not reviewed" from these fields.
    if (dietaryOut && diet.reviewed_by) {
      const reviewer = await store.getById('staff_accounts', diet.reviewed_by);
      dietaryOut = { ...dietaryOut, reviewed_by_name: reviewer ? reviewer.full_name : null };
    }
    // Phase 2 (RD-152): the usual table's label, and — on a
    // single-resident read only — the resident's real order history
    // (their most recent orders, newest first, with each item's
    // recorded safety level).
    const usualTable = resident.usual_table_id
      ? await store.getById('dining_tables', resident.usual_table_id)
      : null;
    let orderHistory;
    if (opts.withHistory) {
      const seats = await store.list('party_seats', { resident_id: resident.id });
      const seatById = new Map(seats.map((s) => [s.id, s]));
      const allItems = (await store.list('order_items', {}))
        .filter((it) => seatById.has(it.seat_id));
      const orderIds = [...new Set(allItems.map((it) => it.order_id))];
      const histories = [];
      for (const oid of orderIds) {
        const o = await store.getById('orders', oid);
        if (!o || o.status === 'cancelled') continue;
        const party = await store.getById('parties', o.party_id);
        histories.push({
          order_id: o.id,
          sent_at: o.sent_at,
          meal_period: party ? party.meal_period : null,
          status: o.status,
          items: allItems.filter((it) => it.order_id === oid).map((it) => ({
            item_name: it.item_name_snapshot || null,
            menu_item_id: it.menu_item_id,
            quantity: it.quantity,
            safety_level: it.safety_level || 'green',
          })),
        });
      }
      // Item names: order_items carries no name snapshot, so resolve
      // from the menu (a removed dish reads as such).
      for (const h of histories) {
        for (const it of h.items) {
          if (!it.item_name) {
            const mi = await store.getById('menu_items', it.menu_item_id);
            it.item_name = mi ? mi.name : '(removed item)';
          }
          delete it.menu_item_id;
        }
      }
      orderHistory = histories
        .sort((a, b) => String(b.sent_at).localeCompare(String(a.sent_at)))
        .slice(0, 10);
    }
    return {
      ...rest,
      // B-05: the photo itself is only returned on a single-resident read;
      // lists carry has_photo so screens can show an indicator cheaply.
      has_photo: !!photo_data_url,
      photo_data_url: opts.withPhoto ? photo_data_url || null : undefined,
      dietary: dietaryOut,
      usual_table_label: usualTable ? usualTable.label : null,
      order_history: orderHistory,
      plan: await planSummary(resident.id),
      favorites: favs.sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)),
      celebration: {
        // Phase 4 (RD-175): birthdays honor the month/day-only
        // fields as well as the full birth_date, in facility time.
        birthday_today: facilityTime.isBirthdayToday(resident, await loginSettings()),
        anniversary_today: isTodayCelebration(resident.anniversary_date),
      },
    };
  }
  async function orderBundle(order) {
    const items = await store.list('order_items', { order_id: order.id });
    const party = await store.getById('parties', order.party_id);
    const seats = party ? await store.list('party_seats', { party_id: party.id }) : [];
    const table = party ? await store.getById('dining_tables', party.table_id) : null;
    const server = await store.getById('staff_accounts', order.server_id);
    // Wave 7: nutrition summaries are an optional module. When the
    // manager has it off, the API withholds the values entirely
    // (nutrition: null) rather than merely hiding them in the browser.
    const settingsRow = await settings();
    const nutritionOn = features.featureEnabled(settingsRow, 'nutrition_summaries');
    const enriched = [];
    const nutritionTotals = { calories: 0, sodium_mg: 0, sugar_g: 0, protein_g: 0 };
    let nutritionComplete = true;
    for (const it of items) {
      const seat = seats.find((s) => s.id === it.seat_id);
      const menuItem = await store.getById('menu_items', it.menu_item_id);
      const resident = seat && seat.resident_id ? await store.getById('residents', seat.resident_id) : null;
      const diet = resident ? await store.findOne('resident_dietary', { resident_id: resident.id }) : null;
      const nutrition = menuItem && menuItem.nutrition ? menuItem.nutrition : {};
      const hasNutrition = Object.keys(nutrition).length > 0;
      if (!hasNutrition) nutritionComplete = false;
      if (hasNutrition) {
        for (const k of Object.keys(nutritionTotals)) {
          nutritionTotals[k] += (nutrition[k] || 0) * (it.quantity || 1);
        }
      }
      enriched.push({
        ...it,
        seat_number: seat ? seat.seat_number : null,
        guest_label: seat ? seat.guest_label : null,
        resident_name: resident ? `${resident.first_name} ${resident.last_name}` : null,
        resident_apartment: resident ? resident.apartment_number : null,
        item_name: menuItem ? menuItem.name : '(removed item)',
        station: menuItem ? menuItem.station : 'kitchen',
        allergen_tags: menuItem ? menuItem.allergen_tags : [],
        resident_allergies: diet ? diet.allergies : [],
        // Phase 2 (RD-154): is this item an allergy item for its
        // seat's resident? Same match-token test as the KDS badge.
        allergy_item: isAllergyItem(diet, menuItem),
        // Nutrition values are facility-entered on the menu item; the
        // order totals below sum only entered values (see
        // nutrition_complete) and are labeled as facility-entered.
        nutrition: nutritionOn ? nutrition : null,
        nutrition_source: !nutritionOn ? 'disabled' : (hasNutrition ? 'facility-entered' : 'not-entered'),
      });
    }
    if (enriched.length === 0) nutritionComplete = false;
    // Wave 9: the order's meal feedback, if any (read once here so
    // every surface that renders an order sees the same state).
    const feedbackRow = await store.findOne('order_feedback', { order_id: order.id });
    // Phase 2 (RD-153/RD-154): ticket-level safety state — the
    // diet-change alert (any item flagged do-not-serve) and the
    // kitchen allergy confirmation (required before ready whenever
    // the ticket carries an allergen-flagged item).
    const confirmation = await store.findOne('allergy_confirmations', { order_id: order.id });
    const confirmer = confirmation ? await store.getById('staff_accounts', confirmation.confirmed_by) : null;
    return {
      ...order,
      order_type: order.order_type || 'dine_in',
      diet_alert: enriched.some((i) => i.diet_alert === 'blocked'),
      has_allergy_items: enriched.some((i) => i.allergy_item),
      allergy_confirmed: Boolean(confirmation),
      allergy_confirmed_by_name: confirmer ? confirmer.full_name : null,
      allergy_confirmed_at: confirmation ? confirmation.created_at : null,
      feedback: feedbackRow
        ? { rating: feedbackRow.rating, comment: feedbackRow.comment || '', created_at: feedbackRow.created_at }
        : null,
      table_id: party ? party.table_id : null,
      table_label: table ? table.label : null,
      venue: table ? table.venue || 'dining_room' : null,
      server_name: server ? server.full_name : null,
      meal_period: party ? party.meal_period : null,
      // Phase 3 (RD-161): the age band follows the facility's own
      // kitchen warning thresholds, not fixed numbers.
      age_band: orders.ageBand(order.sent_at, new Date(), {
        warn: settingsRow.kitchen_warn_minutes, late: settingsRow.kitchen_late_minutes,
      }),
      // Phase 3 (RD-160): whether the last recorded status change
      // is one the kitchen may undo (the endpoint re-checks with
      // the real caller; this is the display hint).
      can_undo: orders.canUndo(order, { id: null, role: 'kitchen' }).ok,
      nutrition_totals: nutritionOn ? nutritionTotals : null,
      nutrition_complete: nutritionOn ? nutritionComplete : false,
      nutrition_source: nutritionOn ? 'facility-entered' : 'disabled',
      items: enriched,
    };
  }

  // ---------- Shared send path (dietary hard stops + meal plan charges) ----------
  async function verifyManagerOverride(creds) {
    const ov = creds || {};
    const manager = ov.login_name
      ? await store.findOne('staff_accounts', { login_name: String(ov.login_name).toLowerCase() })
      : null;
    if (manager && manager.role === 'manager' && manager.active
      && auth.verifyPassword(ov.password || '', manager.password_hash)) return manager;
    return null;
  }
  // ---------- Phase 2: resident safety helpers (RD-147..RD-154) ----------
  // The manager-confirmed legacy-texture → IDDSI mappings, in the
  // shape lib/dietary.js consumes. Read fresh per evaluation: a
  // mapping saved a moment ago governs the very next order.
  async function iddsiMaps() {
    return iddsi.buildMaps(await store.list('iddsi_mappings', {}));
  }
  /**
   * Resolve a manager override for a blocked send (RD-151). Two
   * honest paths: a manager's typed credentials in the request (the
   * manager standing at the tablet), or the signed-in manager
   * themselves. Either way a REASON is required — a valid manager
   * without one is a 400, not a silent pass; no manager at all
   * leaves the block standing (the caller answers 422).
   * @returns {{overrideBy: object|null, failure: object|null}}
   */
  async function resolveOverride(override, staff) {
    const ov = override || {};
    const reason = typeof ov.reason === 'string' ? ov.reason.trim() : '';
    let manager = await verifyManagerOverride(ov);
    if (!manager && staff && staff.role === 'manager' && staff.active) manager = staff;
    if (!manager) return { overrideBy: null, failure: null };
    if (!reason) {
      return {
        overrideBy: null,
        failure: fail(400, 'A manager override needs a reason. The manager must type why this blocked item is being served anyway — the reason is kept in the permanent override log.'),
      };
    }
    return { overrideBy: manager, reason, failure: null };
  }
  /**
   * Write the permanent override log (RD-151): one row per blocked
   * entry, append-only — no route in this application updates or
   * deletes dietary_overrides rows. The audit_log rows written
   * alongside keep the older activity surfaces (dashboard counts,
   * summary report) working exactly as before.
   */
  async function logOverrides({ entries, overrideBy, requestedBy, reason, orderId = null, preorderId = null }) {
    for (const e of entries || []) {
      const resident = e.resident_id ? await store.getById('residents', e.resident_id) : null;
      await store.insert('dietary_overrides', {
        order_id: orderId, preorder_id: preorderId,
        resident_id: e.resident_id || null,
        resident_name: resident ? `${resident.first_name} ${resident.last_name}` : '',
        menu_item_id: e.menu_item_id || null,
        item_name: e.item_name || '',
        seat_number: e.seat_number != null ? e.seat_number : null,
        original_level: e.level || 'red',
        conflicts: e.conflicts || [],
        reason,
        override_by: overrideBy.id,
        requested_by: requestedBy ? requestedBy.id : null,
      });
    }
  }
  /**
   * Is this order item an ALLERGY item for its seat's resident
   * (RD-154)? The same test the kitchen display has always used for
   * its allergy badge: the resident's recorded allergies meet the
   * dish's allergen tags on the shared list's match tokens. A
   * manager-overridden allergy dish is still an allergy item — it
   * contains the allergen.
   */
  function isAllergyItem(dietaryRow, menuItem) {
    if (!dietaryRow || !menuItem) return false;
    const tokens = new Set((dietaryRow.allergies || []).map((a) => allergens.matchToken(a)));
    return (menuItem.allergen_tags || []).some((a) => tokens.has(allergens.matchToken(a)));
  }
  /** Every allergen-flagged item on an order, with its seat/resident context. */
  async function allergyItemsForOrder(order) {
    const items = await store.list('order_items', { order_id: order.id });
    const party = await store.getById('parties', order.party_id);
    const seats = party ? await store.list('party_seats', { party_id: party.id }) : [];
    const out = [];
    for (const it of items) {
      const seat = seats.find((s) => s.id === it.seat_id);
      if (!seat || !seat.resident_id) continue;
      const diet = await store.findOne('resident_dietary', { resident_id: seat.resident_id });
      const menuItem = await store.getById('menu_items', it.menu_item_id);
      if (isAllergyItem(diet, menuItem)) out.push({ item: it, seat, menuItem });
    }
    return out;
  }
  /**
   * RD-153: after a resident's dietary record changes, re-check
   * their items on every open (sent / preparing) order. An item
   * that is now red is flagged on its row — the kitchen ticket
   * carries "diet changed — now blocked, do not serve" until a
   * manager resolves it or a later change clears it on re-check.
   */
  async function recheckOpenOrdersForResident(residentId, actor) {
    const seats = await store.list('party_seats', { resident_id: residentId });
    if (!seats.length) return;
    const partyIds = new Set(seats.map((s) => s.party_id));
    const openOrders = (await store.list('orders', {}))
      .filter((o) => partyIds.has(o.party_id) && ['sent', 'preparing'].includes(o.status));
    if (!openOrders.length) return;
    const diet = await store.findOne('resident_dietary', { resident_id: residentId });
    const s = await settings();
    const mappings = await iddsiMaps();
    const now = new Date().toISOString();
    for (const order of openOrders) {
      const items = await store.list('order_items', { order_id: order.id });
      const seatIds = new Set(seats.filter((x) => x.party_id === order.party_id).map((x) => x.id));
      let flagged = 0;
      let cleared = 0;
      for (const it of items) {
        if (!seatIds.has(it.seat_id)) continue;
        const menuItem = await store.getById('menu_items', it.menu_item_id);
        if (!menuItem) continue;
        const result = dietary.assessItem(diet, menuItem, s, { mappings });
        if (result.level === 'red') {
          if (it.diet_alert !== 'blocked') {
            await store.update('order_items', it.id, {
              diet_alert: 'blocked',
              diet_alert_detail: { conflicts: result.conflicts, flagged_at: now, flagged_by: actor ? actor.id : null },
            });
            flagged += 1;
          }
        } else if (it.diet_alert === 'blocked') {
          await store.update('order_items', it.id, {
            diet_alert: '',
            diet_alert_detail: { cleared_at: now, note: 'A later dietary change cleared this flag on re-check.' },
          });
          cleared += 1;
        }
      }
      if (flagged) await audit(actor, 'diet_change_alert', 'orders', order.id, { resident_id: residentId, flagged });
      if (cleared) await audit(actor, 'diet_change_alert_cleared', 'orders', order.id, { resident_id: residentId, cleared });
    }
  }
  async function planContext(seats) {
    const accountsByResident = {};
    const plansById = {};
    for (const s of seats) {
      if (!s.resident_id) continue;
      const account = await store.findOne('resident_plan_accounts', { resident_id: s.resident_id });
      accountsByResident[s.resident_id] = account || null;
      if (account && !plansById[account.plan_id]) {
        plansById[account.plan_id] = await store.getById('meal_plans', account.plan_id);
      }
    }
    return { accountsByResident, plansById };
  }
  /**
   * Evaluate dietary safety AND meal plan eligibility for a set of
   * entries (Phase 2, RD-148/RD-150/RD-151). Returns:
   *   reds       — blocked entries (dietary red + plan blocks); the
   *                send is refused unless a manager overrides WITH a
   *                reason;
   *   cautions   — yellow entries: never blocking, recorded on the
   *                order items and returned to the caller;
   *   charges    — plan charges (apply either way);
   *   overrideBy / overrideReason — set when a valid override with a
   *                reason was supplied (and overrides are allowed on
   *                this channel);
   *   failure    — a ready-to-return 400 when a valid manager tried
   *                to override without a reason.
   * `blocked` is kept as an alias of `reds` for existing callers.
   */
  async function evaluateSend(seats, entries, override, { allowOverride = true, staff = null } = {}) {
    const dietaryBySeat = {};
    for (const s of seats) {
      if (s.resident_id) {
        dietaryBySeat[s.resident_id] = await store.findOne('resident_dietary', { resident_id: s.resident_id });
      }
    }
    const assessed = dietary.assessOrder(seats, dietaryBySeat, entries, await settings(), { mappings: await iddsiMaps() });
    const dietaryBlocked = assessed.filter((e) => e.level === 'red');
    const cautions = assessed.filter((e) => e.level === 'yellow');
    const { accountsByResident, plansById } = await planContext(seats);
    const planEval = plans.evaluatePlanCharges(seats, accountsByResident, plansById, entries);
    const planBlocked = planEval.blocked.map((b) => ({ ...b, level: 'red' }));
    const reds = [...dietaryBlocked, ...planBlocked];
    let overrideBy = null;
    let overrideReason = '';
    let failure = null;
    if (reds.length > 0 && allowOverride) {
      const resolved = await resolveOverride(override, staff);
      if (resolved.failure) failure = resolved.failure;
      else if (resolved.overrideBy) { overrideBy = resolved.overrideBy; overrideReason = resolved.reason; }
    }
    return {
      blocked: reds, reds, cautions, charges: planEval.charges,
      overrideBy, overrideReason, failure, dietaryBlocked, planBlocked,
    };
  }
  function perItemCosts(charges) {
    const map = new Map();
    for (const c of charges) for (const [idx, cost] of c.perItem.entries()) map.set(idx, cost);
    return map;
  }
  async function applyCharges(orderId, charges) {
    for (const c of charges) {
      const balanceAfter = c.account.balance - c.total;
      await store.update('resident_plan_accounts', c.account.id, { balance: balanceAfter });
      await store.insert('plan_transactions', {
        resident_id: c.resident_id, account_id: c.account.id, plan_id: c.plan.id,
        order_id: orderId, kind: 'charge', amount_units: c.total, balance_after: balanceAfter,
        note: `${c.plan.name} charge`,
      });
      if (c.overage > 0) {
        await store.insert('plan_transactions', {
          resident_id: c.resident_id, account_id: c.account.id, plan_id: c.plan.id,
          order_id: orderId, kind: 'overage', amount_units: c.overage, balance_after: balanceAfter,
          note: `Overage under ${c.plan.name} (policy: allow)`,
        });
      }
    }
  }
  /** Reverse an order's plan charges exactly once (used on cancellation). */
  async function refundOrderCharges(orderId, actor) {
    const txns = (await store.list('plan_transactions', { order_id: orderId }))
      .filter((t) => t.kind === 'charge');
    for (const t of txns) {
      const already = (await store.list('plan_transactions', { order_id: orderId }))
        .some((x) => x.kind === 'refund' && x.note && x.note.includes(t.id));
      if (already) continue;
      const account = await store.getById('resident_plan_accounts', t.account_id);
      if (!account) continue;
      const balanceAfter = account.balance + t.amount_units;
      await store.update('resident_plan_accounts', account.id, { balance: balanceAfter });
      await store.insert('plan_transactions', {
        resident_id: t.resident_id, account_id: t.account_id, plan_id: t.plan_id,
        order_id: orderId, kind: 'refund', amount_units: t.amount_units, balance_after: balanceAfter,
        note: `Refund of charge ${t.id} (order cancelled)`,
      });
      await audit(actor, 'plan_refund', 'orders', orderId, { resident_id: t.resident_id, amount_units: t.amount_units });
    }
  }
  /** Build validated entries (menu item lookups + availability) for a send. */
  async function buildEntries(seats, rawItems) {
    const entries = [];
    for (const raw of rawItems) {
      const menuItem = await store.getById('menu_items', raw.menu_item_id);
      if (!menuItem) return { error: fail(400, 'A selected menu item no longer exists.') };
      if (menuItem.is_86d || menuItem.available === false) {
        return { error: fail(409, `${menuItem.name} is no longer available (86'd). Remove it and send again.`) };
      }
      if (!seats.some((s) => s.id === raw.seat_id)) {
        return { error: fail(400, 'An item points at a seat that is not in this party.') };
      }
      entries.push({ seat_id: raw.seat_id, item: menuItem, raw });
    }
    return { entries };
  }
  async function insertOrderItems(order, entries, { blocked, cautions = [], overrideBy, overrideReason = '', charges, requestedBy = null }) {
    const blockedKeys = new Set((blocked || []).map((b) => `${b.seat_id}:${b.menu_item_id}`));
    const cautionByKey = new Map((cautions || []).map((c) => [`${c.seat_id}:${c.menu_item_id}`, c]));
    const costs = perItemCosts(charges || []);
    const inserted = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const wasBlocked = blockedKeys.has(`${e.seat_id}:${e.item.id}`);
      const caution = cautionByKey.get(`${e.seat_id}:${e.item.id}`) || null;
      // Phase 2 (RD-150): every item row carries its safety result —
      // red (only reachable with a manager override), yellow with its
      // caution reasons recorded, or green.
      const safetyLevel = wasBlocked ? 'red' : caution ? 'yellow' : 'green';
      const safetyNotes = wasBlocked
        ? ((blocked.find((b) => b.seat_id === e.seat_id && b.menu_item_id === e.item.id) || {}).conflicts || [])
        : caution ? caution.conflicts : [];
      const course = Number.isInteger(e.raw.course) && e.raw.course >= 1 ? e.raw.course : 1;
      const row = await store.insert('order_items', {
        order_id: order.id, seat_id: e.seat_id, menu_item_id: e.item.id,
        quantity: e.raw.quantity || 1, modifiers: e.raw.modifiers || '',
        special_instructions: e.raw.special_instructions || '',
        course, course_status: orders.initialCourseStatus(course),
        price_cents: e.item.price_cents || 0,
        plan_charge_units: costs.get(i) || 0,
        dietary_override: wasBlocked, override_by: wasBlocked && overrideBy ? overrideBy.id : null,
        safety_level: safetyLevel, safety_notes: safetyNotes,
        override_reason: wasBlocked && overrideBy ? overrideReason : '',
      });
      inserted.push(row);
      if (wasBlocked && overrideBy) {
        const conflict = blocked.find((b) => b.seat_id === e.seat_id && b.menu_item_id === e.item.id)
          || blocked.find((b) => b.resident_id && b.seat_id === e.seat_id);
        await audit(overrideBy, 'dietary_override', 'orders', order.id, {
          item: e.item.name, seat_number: conflict ? conflict.seat_number : null,
          resident_id: conflict ? conflict.resident_id : null,
          conflicts: conflict ? conflict.conflicts : [],
          reason: overrideReason,
        });
      }
    }
    // Phase 2 (RD-151): the permanent override log — one row per
    // blocked entry (per item, or the resident-level plan entry),
    // written whenever a manager override carried a send past a red.
    if (overrideBy && (blocked || []).length > 0) {
      await logOverrides({ entries: blocked, overrideBy, requestedBy, reason: overrideReason, orderId: order.id });
    }
    // A plan-balance override blocks at the resident level, not on one
    // item; make sure it still leaves an audit row.
    if (overrideBy && (blocked || []).length > 0 && !inserted.some((r) => r.dietary_override)) {
      await audit(overrideBy, 'dietary_override', 'orders', order.id, {
        item: 'Meal plan', seat_number: blocked[0].seat_number, resident_id: blocked[0].resident_id,
        conflicts: blocked.flatMap((b) => b.conflicts),
        reason: overrideReason,
      });
    }
    return inserted;
  }

  function clientIp(req) {
    const h = req.headers || {};
    return h['x-nf-client-connection-ip']
      || String(h['x-forwarded-for'] || '').split(',')[0].trim()
      || null;
  }

  // ---------- Phase 3: idempotent sends (RD-158) ----------
  // A send may carry a client-generated key. If that key already
  // has an order, the retry IS that order — returned as-is — so a
  // send whose confirmation was lost to a dropped connection can
  // be retried any number of times and still produce exactly one
  // order. The database carries a unique partial index on the key
  // as the second layer; the lookup here is the first.
  function validClientKey(v) {
    return typeof v === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(v) ? v : null;
  }
  async function orderForClientKey(key) {
    if (!key) return null;
    return store.findOne('orders', { client_key: key });
  }
  async function dedupedBundle(order) {
    const bundle = await orderBundle(order);
    bundle.deduped = true;
    return json(200, bundle);
  }
  /** Small stable string hash for the live digest (RD-162). */
  function fnv1a(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16);
  }

  async function handle(req) {
    // Each request gets a fresh memoization cache (see
    // lib/request-store.js); the routing below is unchanged.
    return store.runInRequest(() => route(req));
  }

  async function route(req) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname.replace(/^\/api/, '') || '/';
    const method = req.method;
    const body = req.body || {};
    const staff = await currentStaff(req);
    const seg = path.split('/').filter(Boolean);

    // ---------- Auth ----------
    if (path === '/setup/state' && method === 'GET') {
      // Public first-run check: reveals only whether any staff account
      // exists yet, nothing else. The frontend uses it to show the
      // one-time "create the first manager" form instead of sign-in.
      const existing = await store.list('staff_accounts', {});
      return json(200, { setup_complete: existing.length > 0 });
    }
    if (path === '/setup' && method === 'POST') {
      const existing = await store.list('staff_accounts', {});
      if (existing.length > 0) return fail(403, 'Setup is complete. The first manager already exists.');
      if (!body.full_name || !body.login_name || !body.password) return fail(400, 'full_name, login_name and password are required.');
      // Wave 10: the first manager must have an email on file — it is
      // the address password-reset codes are sent to.
      if (!auth.isValidEmail(body.email || '')) return fail(400, 'A valid email is required — password reset codes are sent to it.');
      // Wave 15: the facility password policy (manager-set minimum
      // length, default 8) governs the very first password too.
      const setupPolicy = await passwordPolicyFailure(body.password);
      if (setupPolicy) return setupPolicy;
      const created = await store.insert('staff_accounts', {
        full_name: body.full_name, login_name: String(body.login_name).toLowerCase(),
        email: String(body.email).trim().toLowerCase(),
        password_hash: auth.hashPassword(body.password), role: 'manager', active: true,
        failed_attempts: 0, locked_until: null,
        // Wave 15: the first manager created at setup is the protected
        // owner account (see the owner rules in the My Account and
        // Staff routes below). The flag is durable — it is a column,
        // not a login-name convention.
        is_owner: true,
      });
      return json(201, { id: created.id, full_name: created.full_name, role: created.role, email: created.email, is_owner: true });
    }
    if (path === '/login' && method === 'POST') {
      // Wave 16: the sign-in identifier is the account's login name OR
      // the email address on the account — the benchmark pattern
      // (Toast and Square sign in by email; MealSuite by operator ID;
      // the field accepts either of the two identifiers ResiDine
      // already holds). Resolution order: login name first; an email
      // resolves only when it belongs to exactly one account. An
      // address shared by two or more accounts is ambiguous and is
      // treated as a login-name attempt, so it can never sign anyone
      // in. Everything below — lockout, failure counting, audit, the
      // two-factor challenge — runs on the resolved account exactly
      // as it did for a login-name sign-in.
      const ident = String(body.login_name || body.identifier || '').trim().toLowerCase();
      let account = ident ? await store.findOne('staff_accounts', { login_name: ident }) : null;
      if (!account && ident.includes('@')) {
        const byEmail = await store.list('staff_accounts', { email: ident });
        if (byEmail.length === 1) account = byEmail[0];
      }
      if (!account || !account.active) return fail(401, 'Login name or password is not correct.');
      // Wave 7: the attempts-before-lockout threshold is the facility
      // setting the manager controls (3–10, default 5), read fresh on
      // every login so a change takes effect without a restart.
      // Wave 16: read through loginSettings() — the settings row
      // only. The full settings() also derives demo-data presence,
      // which costs at least one more store round trip that sign-in
      // never uses.
      const s = await loginSettings();
      const lockMinutes = s.lockout_minutes;
      if (auth.isLocked(account)) {
        await audit(account, 'login_failure', 'staff_accounts', account.id, { reason: 'account_locked' });
        return fail(423, `This account is locked for ${lockMinutes} minutes after too many failed attempts. Ask a manager for help.`);
      }
      if (!auth.verifyPassword(body.password || '', account.password_hash)) {
        const patch = auth.recordFailure(account, new Date(), s.login_attempts);
        // Wave 16: the failure-count update and the audit insert are
        // independent writes; they run together (one round trip of
        // latency for the pair). Both always happen, in full.
        await Promise.all([
          store.update('staff_accounts', account.id, patch),
          audit(account, 'login_failure', 'staff_accounts', account.id, { reason: 'wrong_password' }),
        ]);
        if (patch.locked_until) return fail(423, `Too many failed attempts. This account is locked for ${lockMinutes} minutes.`);
        return fail(401, 'Login name or password is not correct.');
      }
      await store.update('staff_accounts', account.id, auth.recordSuccess());
      // Wave 15: two-factor sign-in. A correct password on an account
      // with 2FA on (and the security center module enabled) earns a
      // pending challenge, NOT a session: the session exists only
      // after POST /login/totp proves the second factor.
      if (account.totp_enabled && account.totp_secret && s.features.security_center !== false) {
        const challengeToken = auth.newSessionToken();
        await store.insert('login_challenges', {
          staff_id: account.id, token_hash: auth.hashToken(challengeToken),
          expires_at: new Date(Date.now() + CHALLENGE_TTL_MS).toISOString(),
          attempts: 0, used_at: null,
        });
        return json(200, {
          two_factor_required: true, challenge_token: challengeToken,
          id: account.id, full_name: account.full_name, role: account.role,
        });
      }
      return issueSession(account, {});
    }
    // ---------- Two-factor completion (Wave 15, public with challenge) ----------
    // The challenge token is the credential here: it is random, hashed
    // at rest, single-use, and dead after 5 minutes or 5 wrong codes.
    // Every failure answers with the same generic message.
    if (path === '/login/totp' && method === 'POST') {
      const generic = fail(401, CHALLENGE_GENERIC_ERROR);
      const challenge = body.challenge_token
        ? await store.findOne('login_challenges', { token_hash: auth.hashToken(String(body.challenge_token)) })
        : null;
      if (!challenge || challenge.used_at) return generic;
      if (new Date(challenge.expires_at) < new Date()) return generic;
      if ((challenge.attempts || 0) >= CHALLENGE_MAX_ATTEMPTS) return generic;
      const account = await store.getById('staff_accounts', challenge.staff_id);
      if (!account || !account.active || !account.totp_enabled || !account.totp_secret) return generic;
      const submitted = String(body.code || '').trim();
      // A recovery code is single-use: it signs in once, is marked
      // used, and is audit-logged as a recovery-code sign-in.
      let viaRecovery = null;
      if (submitted && !/^\d{6}$/.test(submitted)) {
        const hash = auth.hashToken(totp.normalizeRecoveryCode(submitted));
        const rows = await store.list('totp_recovery_codes', { staff_id: account.id });
        viaRecovery = rows.find((r) => !r.used_at && r.code_hash === hash) || null;
      }
      const viaTotp = !viaRecovery && totp.verifyTotp(account.totp_secret, submitted);
      if (!viaTotp && !viaRecovery) {
        const attempts = (challenge.attempts || 0) + 1;
        const patch = { attempts };
        if (attempts >= CHALLENGE_MAX_ATTEMPTS) patch.used_at = new Date().toISOString(); // burned
        await store.update('login_challenges', challenge.id, patch);
        return generic;
      }
      await store.update('login_challenges', challenge.id, { used_at: new Date().toISOString() });
      if (viaRecovery) {
        await store.update('totp_recovery_codes', viaRecovery.id, { used_at: new Date().toISOString() });
        await audit(account, 'recovery_code_used', 'staff_accounts', account.id, {});
      }
      return issueSession(account, { two_factor: viaRecovery ? 'recovery_code' : 'totp' });
    }
    if (path === '/logout' && method === 'POST') {
      const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
      if (token) {
        const session = await store.findOne('sessions', { token_hash: auth.hashToken(token) });
        if (session) await store.update('sessions', session.id, { revoked_at: new Date().toISOString() });
      }
      return json(200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
    }
    // ---------- Password reset by emailed code (Wave 10, public) ----------
    // Both routes answer generically so they cannot be used to probe
    // which login names or emails exist. Only the code's SHA-256 hash is
    // stored; the code itself exists only in the email and the request.
    if (path === '/password-reset/request' && method === 'POST') {
      const generic = json(200, { ok: true, message: RESET_GENERIC_MESSAGE });
      const loginName = String(body.login_name || '').trim().toLowerCase();
      if (!loginName) return generic;
      const account = await store.findOne('staff_accounts', { login_name: loginName });
      if (!account || !account.active || !auth.isValidEmail(account.email || '')) return generic;
      const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      // Wave 15: reset codes share their table with the owner
      // account's password-change codes (purpose column). The reset
      // flow only ever counts, retires, and consumes its own purpose.
      const isResetRow = (r) => (r.purpose || 'password_reset') === 'password_reset';
      const recent = (await store.list('password_resets', { staff_id: account.id }))
        .filter((r) => isResetRow(r) && r.created_at > hourAgo);
      if (recent.length >= RESET_MAX_REQUESTS_PER_HOUR) return generic;
      const ip = clientIp(req);
      if (ip) {
        const ipRecent = (await store.list('password_resets', {}))
          .filter((r) => isResetRow(r) && r.request_ip === ip && r.created_at > hourAgo);
        if (ipRecent.length >= RESET_MAX_REQUESTS_PER_IP_HOUR) return generic;
      }
      // One active code per account: a new request retires the old code.
      for (const r of await store.list('password_resets', { staff_id: account.id })) {
        if (!r.used_at && isResetRow(r)) await store.update('password_resets', r.id, { used_at: new Date().toISOString() });
      }
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      let delivery = 'sent';
      if (!mailer || !mailer.configured) {
        delivery = 'not_configured';
        console.error(`[residine] password reset for ${account.login_name}: email sending is not configured; no code was sent.`);
      } else {
        try {
          await mailer.sendPasswordReset({ to: account.email, code, login_name: account.login_name });
        } catch (err) {
          delivery = 'failed';
          console.error(`[residine] password reset email for ${account.login_name} failed: ${err.message}`);
        }
      }
      await store.insert('password_resets', {
        staff_id: account.id, code_hash: auth.hashToken(`${account.id}:${code}`),
        expires_at: new Date(Date.now() + RESET_CODE_TTL_MS).toISOString(),
        attempts: 0, used_at: null, request_ip: ip, delivery_status: delivery,
        purpose: 'password_reset',
      });
      await audit(null, 'password_reset_requested', 'staff_accounts', account.id, { channel: 'email-otp', delivery_status: delivery });
      return generic;
    }
    if (path === '/password-reset/confirm' && method === 'POST') {
      const genericError = fail(400, RESET_GENERIC_ERROR);
      // Wave 15: the reset password must satisfy the facility policy
      // (manager-set minimum length, default 8) like every other
      // password that gets set.
      const resetPolicy = await passwordPolicyFailure(body.new_password, 'New password');
      if (resetPolicy) return resetPolicy;
      const loginName = String(body.login_name || '').trim().toLowerCase();
      const account = loginName ? await store.findOne('staff_accounts', { login_name: loginName }) : null;
      if (!account || !account.active) return genericError;
      const rows = (await store.list('password_resets', { staff_id: account.id }))
        .filter((r) => !r.used_at && (r.purpose || 'password_reset') === 'password_reset')
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      const reset = rows[0];
      if (!reset) return genericError;
      if (new Date(reset.expires_at) < new Date()) return genericError;
      if ((reset.attempts || 0) >= RESET_MAX_ATTEMPTS) return genericError;
      const submitted = auth.hashToken(`${account.id}:${String(body.code || '').trim()}`);
      if (submitted !== reset.code_hash) {
        const attempts = (reset.attempts || 0) + 1;
        const patch = { attempts };
        if (attempts >= RESET_MAX_ATTEMPTS) patch.used_at = new Date().toISOString(); // burned
        await store.update('password_resets', reset.id, patch);
        return genericError;
      }
      await store.update('password_resets', reset.id, { used_at: new Date().toISOString() });
      await store.update('staff_accounts', account.id, {
        password_hash: auth.hashPassword(body.new_password),
        failed_attempts: 0, locked_until: null,
      });
      // A reset signs the account out everywhere: every live session is
      // revoked, so a stolen session cannot survive the password change.
      for (const s of await store.list('sessions', { staff_id: account.id })) {
        if (!s.revoked_at) await store.update('sessions', s.id, { revoked_at: new Date().toISOString() });
      }
      await audit(account, 'password_reset', 'staff_accounts', account.id, { channel: 'email-otp' });
      return json(200, { ok: true, message: 'Your password has been reset. Sign in with the new password.' });
    }
    if (path === '/me' && method === 'GET') {
      if (!staff) return fail(401, 'Sign in required.');
      // Phase 1 (RD-134): is_owner / totp_enabled ride along so the
      // client can show the owner-protection prompt (no email or 2FA
      // off) without an extra round trip. Facts only — never secrets.
      return json(200, {
        id: staff.id, full_name: staff.full_name, role: staff.role, email: staff.email || null,
        is_owner: !!staff.is_owner, totp_enabled: !!staff.totp_enabled,
      });
    }
    // Wave 5: family-facing menu viewing. Public by design and menu-only:
    // no resident, dietary-profile, order, or staff data is ever exposed
    // here — just the menu a family member would read on a visit.
    if (path === '/public/menu' && method === 'GET') {
      const s = await settings();
      const nutritionOn = s.features.nutrition_summaries !== false;
      // Wave 9: when a menu cycle is active, the family menu shows the
      // cycle's menu for today, like every other surface.
      const resolved = await resolvedMenu(new Date().toISOString().slice(0, 10));
      let items = (resolved ? resolved.items : await store.list('menu_items', {})).filter((i) => i.available !== false);
      const period = url.searchParams.get('meal_period');
      if (period) items = items.filter((i) => i.meal_period === period);
      return json(200, {
        facility_name: s.facility_name || 'Dining Room',
        demo_data: !!s.demo_data,
        menu_source: resolved ? 'cycle' : 'full',
        cycle_name: resolved ? resolved.cycle.name : null,
        nutrition_source: 'facility-entered',
        nutrition_enabled: nutritionOn,
        items: items.map((i) => ({
          id: i.id, name: i.name, description: i.description || '', meal_period: i.meal_period,
          category: i.category, allergen_tags: i.allergen_tags || [], station: i.station || 'kitchen',
          nutrition: nutritionOn ? (i.nutrition || {}) : {}, is_86d: !!i.is_86d,
        })),
      });
    }
    // Wave 7: dining-room menu board data. Public and menu-only, under
    // the same privacy rule as /public/menu — no resident, dietary,
    // order, or staff data. The board page (/board.html) polls this
    // route. It is an optional module: when the manager turns the menu
    // board off in Features & Plugins, this route answers 404.
    if (path === '/public/menu-board' && method === 'GET') {
      const s = await settings();
      if (s.features.menu_board === false) return fail(404, 'The dining room menu board is not enabled.');
      // Wave 9: the board shows the active cycle's menu for today
      // when a cycle is active (board label names the cycle).
      const resolved = await resolvedMenu(new Date().toISOString().slice(0, 10));
      let items = (resolved ? resolved.items : await store.list('menu_items', {})).filter((i) => i.available !== false);
      const period = url.searchParams.get('meal_period');
      if (period) items = items.filter((i) => i.meal_period === period);
      const periods = {};
      for (const p of ['breakfast', 'lunch', 'dinner']) {
        const rows = items.filter((i) => i.meal_period === p);
        if (rows.length) {
          periods[p] = rows.map((i) => ({
            id: i.id, name: i.name, description: i.description || '', category: i.category,
            allergen_tags: i.allergen_tags || [], is_86d: !!i.is_86d,
          }));
        }
      }
      // Phase 4 (RD-176): today's facility events ride the board.
      // Event rows carry NO resident data (title, date, period,
      // note, venue only), so the board's menu-only privacy rule
      // holds exactly as before.
      const todayLocal = facilityTime.zonedParts(new Date(), s.timezone).dateStr;
      const periodOrder = { breakfast: 0, lunch: 1, dinner: 2 };
      const events = (await store.list('facility_events', { event_date: todayLocal }))
        .sort((a, b) => (periodOrder[a.meal_period] ?? -1) - (periodOrder[b.meal_period] ?? -1)
          || String(a.title).localeCompare(String(b.title)))
        .map((e) => ({
          id: e.id, title: e.title, date: e.event_date, meal_period: e.meal_period || null,
          note: e.note || '', venue: e.venue || '',
        }));
      return json(200, {
        facility_name: s.facility_name || 'Dining Room',
        demo_data: !!s.demo_data,
        menu_source: resolved ? 'cycle' : 'full',
        cycle_name: resolved ? resolved.cycle.name : null,
        date: new Date().toISOString().slice(0, 10),
        generated_at: new Date().toISOString(),
        periods,
        events,
      });
    }

    // ---------- Phase 4: family auth (RD-170) ----------
    // Invitation acceptance and family sign-in are public routes
    // (the credential IS the invite token / the family password),
    // held to the same standards as staff auth: tokens hashed at
    // rest, single-use, expiring; passwords scrypt-hashed and
    // policy-checked; lockout per the facility setting.
    if (path === '/family/invite/accept' && method === 'POST') {
      const generic = fail(400, 'That invite is not valid — it may have expired, already been used, or been withdrawn. Ask the dining team for a new invite.');
      const token = String(body.token || '').trim();
      if (!token) return generic;
      const invite = await store.findOne('family_invites', { token_hash: auth.hashToken(token) });
      if (!invite || invite.used_at || invite.revoked_at) return generic;
      if (new Date(invite.expires_at) < new Date()) return generic;
      const policy = await passwordPolicyFailure(body.password, 'Your password');
      if (policy) return policy;
      const email = String(invite.email || '').toLowerCase();
      const existing = await store.findOne('family_accounts', { email });
      if (existing) return fail(409, 'An account already exists for this email address. Sign in with it instead — or ask the dining team for help.');
      const account = await store.insert('family_accounts', {
        email, full_name: invite.family_name, password_hash: auth.hashPassword(body.password),
        active: true, failed_attempts: 0, locked_until: null, invite_id: invite.id,
      });
      await store.update('family_invites', invite.id, {
        used_at: new Date().toISOString(), used_family_account_id: account.id,
      });
      await familyAudit(account, 'family_invite_accepted', 'family_invites', invite.id, { resident_id: invite.resident_id });
      // No session is issued here: accepting an invite creates the
      // account; the family member then signs in — and sees data
      // only once consent is recorded (RD-171).
      return json(201, { id: account.id, full_name: account.full_name, email: account.email });
    }
    if (path === '/family/login' && method === 'POST') {
      const email = String(body.email || '').trim().toLowerCase();
      const account = email ? await store.findOne('family_accounts', { email }) : null;
      if (!account || !account.active) return fail(401, 'Email or password is not correct.');
      const s = await loginSettings();
      if (auth.isLocked(account)) {
        await familyAudit(account, 'family_login_failure', 'family_accounts', account.id, { reason: 'account_locked' });
        return fail(423, `This account is locked for ${s.lockout_minutes} minutes after too many failed attempts. Ask the dining team for help.`);
      }
      if (!auth.verifyPassword(body.password || '', account.password_hash)) {
        const patch = auth.recordFailure(account, new Date(), s.login_attempts);
        await Promise.all([
          store.update('family_accounts', account.id, patch),
          familyAudit(account, 'family_login_failure', 'family_accounts', account.id, { reason: 'wrong_password' }),
        ]);
        if (patch.locked_until) return fail(423, `Too many failed attempts. This account is locked for ${s.lockout_minutes} minutes.`);
        return fail(401, 'Email or password is not correct.');
      }
      await store.update('family_accounts', account.id, auth.recordSuccess());
      return issueFamilySession(account);
    }

    // ---------- Phase 4: the family allowlist (RD-171) ----------
    // A family session can reach ONLY the routes in this block.
    // Every staff route above and below answers a family cookie
    // with 401 (it never resolves as staff), and anything under
    // /family/ that is not listed here is a 404. Consent is checked
    // fresh inside this block on every data route.
    if (path === '/family' || path.startsWith('/family/')) {
      const family = await currentFamily(req);
      if (path === '/family/logout' && method === 'POST') {
        if (family) {
          const token = parseCookies(req.headers.cookie)[FAMILY_COOKIE_NAME];
          const session = token ? await store.findOne('family_sessions', { token_hash: auth.hashToken(token) }) : null;
          if (session) await store.update('family_sessions', session.id, { revoked_at: new Date().toISOString() });
          await familyAudit(family, 'family_logout', 'family_accounts', family.id, {});
        }
        return json(200, { ok: true }, { 'Set-Cookie': familySessionCookie('', 0) });
      }
      if (!family) return fail(401, 'Family sign in required.');
      if (path === '/family/me' && method === 'GET') {
        const consent = await activeConsent(family);
        let resident = null;
        if (consent) {
          const r = await store.getById('residents', consent.resident_id);
          if (r) resident = { id: r.id, name: `${r.first_name} ${r.last_name}`, apartment_number: r.apartment_number };
        }
        return json(200, {
          id: family.id, full_name: family.full_name, email: family.email, role: 'family',
          consent: consent ? {
            id: consent.id, resident_id: consent.resident_id, scope: consent.scope,
            granted_at: consent.created_at,
          } : null,
          resident,
        });
      }
      // Everything past this line needs an ACTIVE consent. The
      // resident for every family action comes from the consent —
      // never from the request body.
      const consent = await activeConsent(family);
      if (!consent) return fail(403, FAMILY_CONSENT_PENDING);
      const famResident = await store.getById('residents', consent.resident_id);
      if (!famResident || famResident.active === false) {
        return fail(403, 'The resident linked to your account is not currently active. Please ask the dining team for help.');
      }
      const famSettings = await settings();

      if (path === '/family/menu' && method === 'GET') {
        // The family menu: the same menu-only payload as the public
        // family menu (plus dish photos), for the consented
        // resident's family member. No resident data rides it.
        const nutritionOn = famSettings.features.nutrition_summaries !== false;
        const resolved = await resolvedMenu(new Date().toISOString().slice(0, 10));
        let items = (resolved ? resolved.items : await store.list('menu_items', {})).filter((i) => i.available !== false);
        const period = url.searchParams.get('meal_period');
        if (period) items = items.filter((i) => i.meal_period === period);
        return json(200, {
          facility_name: famSettings.facility_name || 'Dining Room',
          menu_source: resolved ? 'cycle' : 'full',
          cycle_name: resolved ? resolved.cycle.name : null,
          nutrition_enabled: nutritionOn,
          items: items.map((i) => ({
            id: i.id, name: i.name, description: i.description || '', meal_period: i.meal_period,
            category: i.category, allergen_tags: i.allergen_tags || [], station: i.station || 'kitchen',
            nutrition: nutritionOn ? (i.nutrition || {}) : {}, is_86d: !!i.is_86d,
            photo_data_url: i.photo_data_url || null, price_cents: i.price_cents || 0,
          })),
        });
      }
      if (path === '/family/home' && method === 'GET') {
        const sRow = await loginSettings();
        const todayLocal = facilityTime.zonedParts(new Date(), sRow.timezone).dateStr;
        const nextBirthday = facilityTime.upcomingBirthdays([famResident], sRow, new Date(), 365)[0] || null;
        const events = (await store.list('facility_events', {}))
          .filter((e) => e.event_date >= todayLocal)
          .sort((a, b) => String(a.event_date).localeCompare(String(b.event_date)))
          .slice(0, 10)
          .map((e) => ({ id: e.id, title: e.title, date: e.event_date, meal_period: e.meal_period || null, note: e.note || '', venue: e.venue || '' }));
        const reservations = await Promise.all((await store.list('reservations', { resident_id: famResident.id }))
          .filter((r) => r.status === 'booked' && r.service_date >= todayLocal)
          .sort((a, b) => String(a.service_date).localeCompare(String(b.service_date)))
          .map(async (r) => reservationView(await withReservationNames(r))));
        // Tables ride the home payload: a family session cannot
        // call the staff /tables route, and booking needs the list.
        // Table labels and seat counts are not sensitive data.
        const tables = (await store.list('dining_tables', {}))
          .filter((tb) => (tb.venue || 'dining_room') !== 'in_room')
          .map((tb) => ({ id: tb.id, label: tb.label, seats_max: tb.seats_max, venue: tb.venue || 'dining_room' }));
        return json(200, {
          resident: {
            id: famResident.id, name: `${famResident.first_name} ${famResident.last_name}`,
            apartment_number: famResident.apartment_number,
            birthday_today: facilityTime.isBirthdayToday(famResident, sRow),
            next_birthday: nextBirthday,
          },
          events, reservations, tables,
        });
      }
      if (path === '/family/guest-meals' && method === 'POST') {
        // RD-172: the resident's dishes are evaluated by the SAME
        // evaluator staff pre-orders use. A red dish refuses the
        // booking outright — a family request carries NO override,
        // and any override field in the body is ignored on purpose.
        if (!body.service_date || !body.meal_period) return fail(400, 'service_date and meal_period are required.');
        if (!cycles.isValidDateString(body.service_date)) return fail(400, 'service_date must be a date (YYYY-MM-DD).');
        if (!facilityTime.PERIODS.includes(body.meal_period)) return fail(400, 'meal_period must be breakfast, lunch, or dinner.');
        const residentItems = Array.isArray(body.resident_items) ? body.resident_items : [];
        const guestItems = Array.isArray(body.guest_items) ? body.guest_items : [];
        if (!residentItems.length && !guestItems.length) return fail(400, 'Choose at least one dish — for the resident, for a guest, or both.');
        let cautions = [];
        if (residentItems.length) {
          const ev = await evaluatePreorderItems(famResident.id, residentItems);
          if (ev.error) return ev.error;
          if (ev.blocked.length > 0) {
            return fail(422, 'A dish chosen for the resident conflicts with their dietary record, so this booking cannot be saved. Please choose a different dish — the dining team can help.', { blocked: ev.blocked, cautions: ev.cautions });
          }
          cautions = ev.cautions;
        }
        // Guest dishes are the guests' own: validated for existence
        // and availability here, and re-checked by the full send
        // evaluation (as a guest seat) when staff release the meal.
        for (const raw of guestItems) {
          const mi = await store.getById('menu_items', raw.menu_item_id);
          if (!mi) return fail(400, 'A selected guest dish no longer exists.');
          if (mi.is_86d || mi.available === false) return fail(409, `${mi.name} is no longer available (86'd). Choose another dish.`);
        }
        let tableId = null;
        if (body.table_id) {
          const table = await store.getById('dining_tables', body.table_id);
          if (!table) return fail(400, 'The chosen table does not exist.');
          tableId = table.id;
        }
        const guestCount = Number.isInteger(body.guest_count) && body.guest_count >= 1 && body.guest_count <= 20 ? body.guest_count : 1;
        const cleanItems = (rows) => rows.map((r) => ({
          menu_item_id: r.menu_item_id,
          quantity: Number.isInteger(r.quantity) && r.quantity >= 1 && r.quantity <= 20 ? r.quantity : 1,
        }));
        const created = await store.insert('family_guest_meals', {
          family_account_id: family.id, resident_id: famResident.id,
          service_date: body.service_date, meal_period: body.meal_period, table_id: tableId,
          guest_name: String(body.guest_name || '').slice(0, 80), guest_count: guestCount,
          resident_items: cleanItems(residentItems), guest_items: cleanItems(guestItems),
          cautions, status: 'pending_review', reviewed_by: null, review_note: '', released_order_id: null,
        });
        await familyAudit(family, 'family_guest_meal_booked', 'family_guest_meals', created.id, { resident_id: famResident.id, service_date: body.service_date, meal_period: body.meal_period });
        const bundle = await guestMealBundle(created);
        bundle.cautions = cautions;
        return json(201, bundle);
      }
      if (path === '/family/guest-meals' && method === 'GET') {
        const rows = (await store.list('family_guest_meals', { family_account_id: family.id }))
          .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
        return json(200, await Promise.all(rows.map(guestMealBundle)));
      }
      if (seg[0] === 'family' && seg[1] === 'guest-meals' && seg[2] && seg[3] === 'cancel' && method === 'POST') {
        const gm = await store.getById('family_guest_meals', seg[2]);
        if (!gm || gm.family_account_id !== family.id) return fail(404, 'Booking not found.');
        if (!['pending_review', 'approved'].includes(gm.status)) return fail(409, `A booking that is ${gm.status} cannot be cancelled.`);
        const updated = await store.update('family_guest_meals', gm.id, { status: 'cancelled' });
        await familyAudit(family, 'family_guest_meal_cancelled', 'family_guest_meals', gm.id, {});
        return json(200, await guestMealBundle(updated));
      }
      if (path === '/family/preferences' && method === 'POST') {
        // RD-173: preferences go to a staff review queue. They can
        // become resident preference notes / favorites on approval —
        // they can NEVER write to the dietary record: this route
        // touches family_preferences only, and no family route
        // touches resident_dietary at all.
        const kind = ['like', 'dislike', 'note'].includes(body.kind) ? body.kind : null;
        if (!kind) return fail(400, 'kind must be like, dislike, or note.');
        const text = String(body.text || '').trim().slice(0, 1000);
        if (!text) return fail(400, 'Write the preference first — a sentence is plenty.');
        let menuItemId = null;
        if (body.menu_item_id) {
          const mi = await store.getById('menu_items', body.menu_item_id);
          if (!mi) return fail(400, 'The chosen dish no longer exists.');
          menuItemId = mi.id;
        }
        const created = await store.insert('family_preferences', {
          family_account_id: family.id, resident_id: famResident.id,
          kind, text, menu_item_id: menuItemId, status: 'pending',
          reviewed_by: null, review_note: '', reviewed_at: null,
        });
        await familyAudit(family, 'family_preference_submitted', 'family_preferences', created.id, { resident_id: famResident.id, kind });
        return json(201, await preferenceBundle(created));
      }
      if (path === '/family/preferences' && method === 'GET') {
        const rows = (await store.list('family_preferences', { family_account_id: family.id }))
          .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
        return json(200, await Promise.all(rows.map(preferenceBundle)));
      }
      if (path === '/family/reservations' && method === 'POST') {
        // RD-174: a family member books only for their consented
        // resident — the resident comes from the consent, and a
        // different resident_id in the body is refused, never used.
        if (body.resident_id && body.resident_id !== famResident.id) {
          return fail(403, 'You can only book for the resident linked to your account.');
        }
        const built = await buildReservation({
          resident_id: famResident.id, table_id: body.table_id, service_date: body.service_date,
          meal_period: body.meal_period, party_size: body.party_size, guest_count: body.guest_count,
          guest_name: body.guest_name, note: body.note, booked_by_family_id: family.id, booked_by_staff_id: null,
        });
        if (built.error) return built.error;
        await familyAudit(family, 'family_reservation_booked', 'reservations', built.row.id, { resident_id: famResident.id, service_date: built.row.service_date, meal_period: built.row.meal_period });
        return json(201, built.view);
      }
      if (path === '/family/reservations' && method === 'GET') {
        const rows = (await store.list('reservations', { resident_id: famResident.id }))
          .sort((a, b) => String(b.service_date).localeCompare(String(a.service_date)));
        return json(200, await Promise.all(rows.map(async (r) => reservationView(await withReservationNames(r)))));
      }
      if (seg[0] === 'family' && seg[1] === 'reservations' && seg[2] && seg[3] === 'cancel' && method === 'POST') {
        const r = await store.getById('reservations', seg[2]);
        if (!r || r.resident_id !== famResident.id || r.booked_by_family_id !== family.id) return fail(404, 'Reservation not found.');
        if (r.status !== 'booked') return fail(409, `A reservation that is ${r.status} cannot be cancelled.`);
        const updated = await store.update('reservations', r.id, { status: 'cancelled' });
        await familyAudit(family, 'family_reservation_cancelled', 'reservations', r.id, {});
        return json(200, reservationView(updated));
      }
      return fail(404, 'Route not found.');
    }

    // Everything below requires a session.
    if (!staff) return fail(401, 'Sign in required.');

    // ---------- Demo visitor gate (Wave 15) ----------
    // The demo account exists so the owner can post a login publicly
    // (e.g., on LinkedIn) and let visitors explore a working dining
    // room. It is READ-ONLY, enforced here on the server — the client
    // also hides the controls, but this gate is the boundary: every
    // non-GET request is refused, and so are the GET surfaces that
    // are themselves sensitive or exportable (staff list, feature
    // board, audit log, CSV exports). What remains is exactly the
    // exploration surface: floor, menu, residents, kitchen, reports.
    if (staff.role === 'demo') {
      const blockedGet = path === '/staff' || path.startsWith('/staff/')
        || path === '/features' || path === '/audit' || path.endsWith('.csv')
        // Phase 4: family administration carries family emails and
        // consent records — never part of the demo exploration surface.
        || path.startsWith('/family-admin');
      if (method !== 'GET' || blockedGet) {
        return fail(403, 'Demo visitor accounts are read-only. Sign in with a staff account to make changes.');
      }
    }

    // ---------- Shared allergen list (Phase 1, RD-128) ----------
    // The ONE list both dietary records and dish tags use. Any
    // signed-in staff role may read it (the checklist renders in
    // forms across roles); the review list is manager-only because
    // resolving it means editing care records.
    if (path === '/allergens' && method === 'GET') {
      return json(200, { allergens: allergens.ALLERGENS, severities: allergens.SEVERITIES });
    }
    if (path === '/allergens/review' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      // Every stored tag that is neither a canonical allergen nor a
      // deliberate custom entry, with where it lives. These are NEVER
      // auto-mapped: 'dairy' is not 'milk', 'egg' is not 'eggs', and
      // 'gluten' is not 'wheat'. A manager resolves each one by hand
      // in the dietary form or the menu form; until then the tag
      // keeps matching by its own text, so hard stops are unaffected.
      const byTag = new Map();
      const note = (tag, kind, ref) => {
        const key = allergens.normalizeText(tag);
        if (!byTag.has(key)) byTag.set(key, { tag: key, residents: [], menu_items: [] });
        byTag.get(key)[kind].push(ref);
      };
      for (const d of await store.list('resident_dietary', {})) {
        for (const tag of d.allergies || []) {
          if (allergens.classifyTag(tag).kind === 'legacy') {
            const r = await store.getById('residents', d.resident_id);
            note(tag, 'residents', { id: d.resident_id, name: r ? `${r.first_name} ${r.last_name}` : d.resident_id });
          }
        }
      }
      for (const item of await store.list('menu_items', {})) {
        for (const tag of item.allergen_tags || []) {
          if (allergens.classifyTag(tag).kind === 'legacy') {
            note(tag, 'menu_items', { id: item.id, name: item.name });
          }
        }
      }
      return json(200, { needs_review: [...byTag.values()].sort((a, b) => a.tag.localeCompare(b.tag)) });
    }

    // ---------- Settings ----------
    if (path === '/settings' && method === 'GET') return json(200, await settings());
    if (path === '/settings' && method === 'PATCH') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const current = await settings();
      const patch = {};
      if (typeof body.alcohol_enabled === 'boolean') patch.alcohol_enabled = body.alcohol_enabled;
      if (body.facility_name) patch.facility_name = body.facility_name;
      // Wave 7: failed-login attempts before lockout (3–10). The login
      // route reads this setting fresh on every attempt, so a change
      // takes effect immediately, with no restart.
      if (body.login_attempts !== undefined) {
        if (!features.isValidLoginAttempts(body.login_attempts)) {
          return fail(400, `login_attempts must be a whole number from ${features.MIN_LOGIN_ATTEMPTS} to ${features.MAX_LOGIN_ATTEMPTS}.`);
        }
        patch.login_attempts = body.login_attempts;
      }
      // Wave 15: the password policy — minimum length every new
      // password must meet (8–20, default 8), enforced by the API at
      // setup, staff creation, emailed-code reset, and change-my-
      // password. Read fresh through settings() at each set-point.
      if (body.password_min_length !== undefined) {
        if (!features.isValidPasswordMinLength(body.password_min_length)) {
          return fail(400, `password_min_length must be a whole number from ${features.MIN_PASSWORD_MIN_LENGTH} to ${features.MAX_PASSWORD_MIN_LENGTH}.`);
        }
        patch.password_min_length = body.password_min_length;
      }
      // Phase 1 (RD-140): facility time zone + meal hours. Validated
      // here; used by displayed times and the missed-meal check.
      if (body.timezone !== undefined) {
        if (!facilityTime.isValidTimeZone(body.timezone)) {
          return fail(400, 'timezone must be a valid IANA time zone name (for example America/New_York).');
        }
        patch.timezone = body.timezone;
      }
      if (body.meal_hours !== undefined) {
        const norm = facilityTime.normalizeMealHours(body.meal_hours, current.meal_hours);
        if (norm.error) return fail(400, norm.error);
        patch.meal_hours = norm.value;
      }
      // Phase 3 (RD-161): kitchen ticket age-warning thresholds —
      // the minute a ticket turns amber, then red. Validated as a
      // pair against the current values, so a manager may change
      // one at a time.
      if (body.kitchen_warn_minutes !== undefined || body.kitchen_late_minutes !== undefined) {
        const warn = body.kitchen_warn_minutes !== undefined ? body.kitchen_warn_minutes : current.kitchen_warn_minutes;
        const late = body.kitchen_late_minutes !== undefined ? body.kitchen_late_minutes : current.kitchen_late_minutes;
        if (!features.isValidKitchenThresholds(warn, late)) {
          return fail(400, `kitchen warning times must be whole minutes from ${features.MIN_KITCHEN_MINUTES} to ${features.MAX_KITCHEN_MINUTES}, with the warning time before the late time.`);
        }
        patch.kitchen_warn_minutes = warn;
        patch.kitchen_late_minutes = late;
      }
      // Wave 7: Features & Plugins states. Only known module ids with
      // boolean values are accepted — anything else is refused rather
      // than silently stored.
      if (body.features !== undefined) {
        if (!body.features || typeof body.features !== 'object' || Array.isArray(body.features)) {
          return fail(400, 'features must be an object of module states.');
        }
        for (const [id, value] of Object.entries(body.features)) {
          if (!features.FEATURE_IDS.includes(id)) return fail(400, `Unknown feature module: ${id}.`);
          if (typeof value !== 'boolean') return fail(400, `Feature ${id} must be true or false.`);
        }
        patch.features = { ...(current.features || {}), ...body.features };
      }
      if (current.id) await store.update('facility_settings', current.id, patch);
      else await store.insert('facility_settings', { id: 'facility', ...patch });
      await audit(staff, 'settings_update', 'facility_settings', 'facility', patch);
      return json(200, await settings());
    }
    // ---------- Features & Plugins board (Wave 7, manager) ----------
    if (path === '/features' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      return json(200, { features: features.featureBoard(await settings()) });
    }

    // ---------- My Account & security center (Wave 15) ----------
    // Self-service for the signed-in account, whatever its role: own
    // password, own email, own sessions, own two-factor enrollment.
    // A staff member can only ever touch their OWN record here — the
    // manager's cross-account controls stay on the Staff screen.
    if (path === '/my-account' && method === 'GET') {
      const s = await settings();
      const mySessions = (await store.list('sessions', { staff_id: staff.id }))
        .filter((x) => !x.revoked_at && new Date(x.expires_at) > new Date())
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      const currentHash = auth.hashToken(parseCookies(req.headers.cookie)[COOKIE_NAME] || '');
      const recoveryRows = await store.list('totp_recovery_codes', { staff_id: staff.id });
      // Wave 15: the owner account's password change needs a second
      // factor. Tell the client which one applies so it can render
      // the right step: the authenticator code when 2FA is on, an
      // emailed code when mail can actually be sent, or 'none' —
      // in which case the change is blocked until 2FA is turned on
      // (the rule is never silently skipped).
      let ownerSecondFactor = null;
      if (staff.is_owner) {
        if (staff.totp_enabled) ownerSecondFactor = 'totp';
        else if (auth.isValidEmail(staff.email || '') && mailer && mailer.configured) ownerSecondFactor = 'email';
        else ownerSecondFactor = 'none';
      }
      return json(200, {
        id: staff.id, full_name: staff.full_name, login_name: staff.login_name,
        role: staff.role, email: staff.email || null,
        is_owner: !!staff.is_owner,
        owner_second_factor: ownerSecondFactor,
        totp_enabled: !!staff.totp_enabled,
        totp_pending: Boolean(staff.totp_secret && !staff.totp_enabled),
        recovery_codes_remaining: recoveryRows.filter((r) => !r.used_at).length,
        security_center_enabled: s.features.security_center !== false,
        password_min_length: s.password_min_length,
        sessions: mySessions.map((x) => ({
          id: x.id, created_at: x.created_at, expires_at: x.expires_at,
          current: x.token_hash === currentHash,
        })),
      });
    }
    if (path === '/my-account/password' && method === 'POST') {
      // Changing your own password requires proving the current one.
      // On success every OTHER session is revoked (a session on a
      // lost device dies with the password change); this session
      // stays signed in.
      if (!auth.verifyPassword(body.current_password || '', staff.password_hash)) {
        return fail(401, 'Your current password is not correct.');
      }
      const policy = await passwordPolicyFailure(body.new_password, 'New password');
      if (policy) return policy;
      // Wave 15: the OWNER account additionally proves a second
      // factor (authenticator code, or an emailed code when 2FA is
      // off) — the owner login is the one login that must never be
      // shareable or changeable on a single factor.
      let secondFactor = null;
      if (staff.is_owner) {
        const check = await verifyOwnerSecondFactor(staff, body.second_factor);
        if (check.failure) return check.failure;
        secondFactor = check.via;
      }
      await store.update('staff_accounts', staff.id, { password_hash: auth.hashPassword(body.new_password) });
      const currentHash = auth.hashToken(parseCookies(req.headers.cookie)[COOKIE_NAME] || '');
      for (const x of await store.list('sessions', { staff_id: staff.id })) {
        if (!x.revoked_at && x.token_hash !== currentHash) {
          await store.update('sessions', x.id, { revoked_at: new Date().toISOString() });
        }
      }
      await audit(staff, 'password_changed', 'staff_accounts', staff.id,
        secondFactor ? { via: 'my_account', second_factor: secondFactor } : { via: 'my_account' });
      return json(200, { ok: true });
    }
    // Wave 15: send the owner account its emailed second-factor code
    // (used by the password change above when 2FA is off). Honest
    // states throughout: no email on file, or email sending not
    // configured, are reported as exactly that — no code exists in
    // those cases and the password change stays blocked.
    if (path === '/my-account/password/code-request' && method === 'POST') {
      if (!staff.is_owner) return fail(400, 'Emailed security codes are only used for the owner account password change.');
      if (staff.totp_enabled) return fail(400, 'Your account uses the authenticator app for its second check — enter the code it shows instead.');
      if (!auth.isValidEmail(staff.email || '')) {
        return json(200, { sent: false, mail_configured: Boolean(mailer && mailer.configured), message: 'There is no email address on the owner account, so a code cannot be sent. Add your email above, or turn on two-factor sign-in.' });
      }
      if (!mailer || !mailer.configured) {
        return json(200, { sent: false, mail_configured: false, message: 'Email sending is not configured on this site, so a code cannot be sent. Turn on two-factor sign-in below — that becomes the second check for the owner password change.' });
      }
      const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const recent = (await store.list('password_resets', { staff_id: staff.id }))
        .filter((r) => r.purpose === 'owner_password_change' && r.created_at > hourAgo);
      if (recent.length >= RESET_MAX_REQUESTS_PER_HOUR) {
        return fail(429, 'Too many codes requested. Wait a while, then send a new one.');
      }
      // One active code: a new request retires the previous code.
      for (const r of await store.list('password_resets', { staff_id: staff.id })) {
        if (!r.used_at && r.purpose === 'owner_password_change') {
          await store.update('password_resets', r.id, { used_at: new Date().toISOString() });
        }
      }
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      let delivery = 'sent';
      try {
        const send = typeof mailer.sendSecurityCode === 'function'
          ? mailer.sendSecurityCode.bind(mailer)
          : mailer.sendPasswordReset.bind(mailer);
        await send({ to: staff.email, code, login_name: staff.login_name });
      } catch (err) {
        delivery = 'failed';
        console.error(`[residine] owner security code email for ${staff.login_name} failed: ${err.message}`);
      }
      await store.insert('password_resets', {
        staff_id: staff.id, code_hash: auth.hashToken(`${staff.id}:${code}`),
        expires_at: new Date(Date.now() + RESET_CODE_TTL_MS).toISOString(),
        attempts: 0, used_at: null, request_ip: clientIp(req), delivery_status: delivery,
        purpose: 'owner_password_change',
      });
      await audit(staff, 'password_change_code_requested', 'staff_accounts', staff.id, { channel: 'email', delivery_status: delivery });
      if (delivery !== 'sent') {
        return json(200, { sent: false, mail_configured: true, message: 'The code email could not be sent. Check with your manager, or turn on two-factor sign-in instead.' });
      }
      return json(200, { sent: true, mail_configured: true, message: 'A 6-digit security code is on its way to the email on your account. It works for 10 minutes.' });
    }
    if (path === '/my-account/email' && method === 'POST') {
      if (!auth.isValidEmail(body.email || '')) {
        return fail(400, 'That email does not look valid. Password reset codes are sent to it, so check it carefully.');
      }
      const email = String(body.email).trim().toLowerCase();
      await store.update('staff_accounts', staff.id, { email });
      // The audit row records that the address changed, never the
      // address itself (the Wave 10 convention).
      await audit(staff, 'email_changed', 'staff_accounts', staff.id, { via: 'my_account' });
      return json(200, { ok: true, email });
    }
    if (path === '/my-account/sessions/revoke-others' && method === 'POST') {
      const currentHash = auth.hashToken(parseCookies(req.headers.cookie)[COOKIE_NAME] || '');
      let revoked = 0;
      for (const x of await store.list('sessions', { staff_id: staff.id })) {
        if (!x.revoked_at && x.token_hash !== currentHash) {
          await store.update('sessions', x.id, { revoked_at: new Date().toISOString() });
          revoked += 1;
        }
      }
      await audit(staff, 'other_sessions_revoked', 'staff_accounts', staff.id, { revoked });
      return json(200, { ok: true, revoked });
    }
    // Two-factor enrollment: step 1 generates the secret and the ten
    // recovery codes. The secret is stored on the account row right
    // away but 2FA stays OFF until step 2 proves the authenticator
    // was set up — a half-finished enrollment never locks anyone out.
    // The recovery codes are returned exactly once, here; only their
    // SHA-256 hashes are stored.
    if (path === '/my-account/totp/enroll' && method === 'POST') {
      const s = await settings();
      if (s.features.security_center === false) return fail(403, 'The account & security center is turned off. A manager can turn it back on under Features & Plugins.');
      const secret = totp.generateSecret();
      await clearRecoveryCodes(staff.id);
      const codes = [];
      for (let i = 0; i < RECOVERY_CODE_COUNT; i++) {
        const code = totp.generateRecoveryCode();
        codes.push(code);
        await store.insert('totp_recovery_codes', {
          staff_id: staff.id, code_hash: auth.hashToken(totp.normalizeRecoveryCode(code)), used_at: null,
        });
      }
      await store.update('staff_accounts', staff.id, { totp_secret: secret, totp_enabled: false });
      return json(200, {
        secret,
        otpauth_url: totp.otpauthUrl({ account: staff.login_name, secret }),
        recovery_codes: codes,
      });
    }
    if (path === '/my-account/totp/activate' && method === 'POST') {
      if (!staff.totp_secret) return fail(400, 'Start two-factor setup first, then enter the code your app shows.');
      if (staff.totp_enabled) return fail(400, 'Two-factor sign-in is already on for your account.');
      if (!totp.verifyTotp(staff.totp_secret, body.code || '')) {
        return fail(401, 'That code is not correct. Check the code in your authenticator app and try again.');
      }
      await store.update('staff_accounts', staff.id, { totp_enabled: true });
      await audit(staff, 'totp_enrolled', 'staff_accounts', staff.id, {});
      return json(200, { ok: true, totp_enabled: true });
    }
    if (path === '/my-account/totp/disable' && method === 'POST') {
      // Turning 2FA off is a sensitive change: it requires the
      // account password, like changing the password itself.
      if (!auth.verifyPassword(body.current_password || '', staff.password_hash)) {
        return fail(401, 'Your current password is not correct.');
      }
      await store.update('staff_accounts', staff.id, { totp_secret: null, totp_enabled: false });
      await clearRecoveryCodes(staff.id);
      await audit(staff, 'totp_disabled', 'staff_accounts', staff.id, {});
      return json(200, { ok: true, totp_enabled: false });
    }

    // ---------- Residents ----------
    if (path === '/residents' && method === 'GET') {
      const found = await store.searchResidents(url.searchParams.get('q') || '');
      const active = found.filter((r) => r.active !== false);
      return json(200, await Promise.all(active.map(residentBundle)));
    }
    if (path === '/residents' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (!body.first_name || !body.last_name || !body.apartment_number) {
        return fail(400, 'first_name, last_name and apartment_number are required.');
      }
      // Phase 4 (RD-175): a month/day-only birthday may ride along
      // with (or instead of) the full birth date.
      const birthMd = birthMonthDayFromBody(body);
      if (birthMd.error) return birthMd.error;
      const created = await store.insert('residents', {
        first_name: body.first_name, last_name: body.last_name, apartment_number: String(body.apartment_number),
        care_notes: body.care_notes || '', preference_notes: body.preference_notes || '',
        mobility_needs: typeof body.mobility_needs === 'string' ? body.mobility_needs : '',
        birth_date: body.birth_date || null, anniversary_date: body.anniversary_date || null, active: true,
        birth_month: birthMd.month, birth_day: birthMd.day,
      });
      await audit(staff, 'resident_create', 'residents', created.id, created.first_name + ' ' + created.last_name);
      return json(201, await residentBundle(created));
    }
    if (seg[0] === 'residents' && seg[1] && method === 'GET' && seg.length === 2) {
      const resident = await store.getById('residents', seg[1]);
      if (!resident) return fail(404, 'Resident not found.');
      return json(200, await residentBundle(resident, { withPhoto: true, withHistory: true }));
    }
    // B-05: resident photo. Manager-only. A photo may only be stored when
    // the manager confirms consent was given by the resident or their
    // representative; the consent, uploader, and time are kept on the
    // record and the upload is audit-logged (see docs/ARCHITECTURE.md,
    // "Photo handling and consent"). Photos are stored as data URLs in
    // the resident record and are returned only on single-resident reads.
    if (seg[0] === 'residents' && seg[1] && seg[2] === 'photo' && method === 'PUT') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const resident = await store.getById('residents', seg[1]);
      if (!resident) return fail(404, 'Resident not found.');
      if (body.photo_data_url === null) {
        const updated = await store.update('residents', seg[1], {
          photo_data_url: null, photo_consent: false, photo_uploaded_by: null, photo_uploaded_at: null,
        });
        await audit(staff, 'resident_photo_remove', 'residents', seg[1], {});
        return json(200, await residentBundle(updated, { withPhoto: true }));
      }
      if (body.consent_confirmed !== true) {
        return fail(400, 'Photo upload requires consent_confirmed: record that the resident or their representative consented to the photo being stored.');
      }
      const dataUrl = String(body.photo_data_url || '');
      if (!/^data:image\/(png|jpeg|jpg|webp);base64,/.test(dataUrl)) {
        return fail(400, 'photo_data_url must be an image data URL (png, jpeg, or webp).');
      }
      if (dataUrl.length > 700000) {
        return fail(413, 'Photo is too large. Please use a smaller image (under ~500 KB).');
      }
      const updated = await store.update('residents', seg[1], {
        photo_data_url: dataUrl, photo_consent: true,
        photo_uploaded_by: staff.id, photo_uploaded_at: new Date().toISOString(),
      });
      await audit(staff, 'resident_photo_upload', 'residents', seg[1], { consent: true });
      return json(200, await residentBundle(updated, { withPhoto: true }));
    }
    if (seg[0] === 'residents' && seg[1] && method === 'PATCH' && seg.length === 2) {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const patch = {};
      for (const k of ['first_name', 'last_name', 'apartment_number', 'care_notes', 'preference_notes', 'birth_date', 'anniversary_date', 'active']) {
        if (body[k] !== undefined) patch[k] = body[k];
      }
      // Phase 4 (RD-175): month/day-only birthday, validated as a pair.
      if (body.birth_month !== undefined || body.birth_day !== undefined) {
        if (body.birth_month === null && body.birth_day === null) {
          patch.birth_month = null; patch.birth_day = null;
        } else {
          const md = birthMonthDayFromBody(body);
          if (md.error) return md.error;
          patch.birth_month = md.month; patch.birth_day = md.day;
        }
      }
      // Phase 2 (RD-152): mobility needs and the usual table + seat.
      if (body.mobility_needs !== undefined) patch.mobility_needs = String(body.mobility_needs || '');
      if (body.usual_table_id !== undefined) {
        if (body.usual_table_id === null || body.usual_table_id === '') {
          patch.usual_table_id = null;
        } else {
          const table = await store.getById('dining_tables', body.usual_table_id);
          if (!table) return fail(400, 'The usual table chosen does not exist.');
          patch.usual_table_id = table.id;
        }
      }
      if (body.usual_seat !== undefined) {
        if (body.usual_seat === null || body.usual_seat === '') patch.usual_seat = null;
        else if (Number.isInteger(body.usual_seat) && body.usual_seat >= 1) patch.usual_seat = body.usual_seat;
        else return fail(400, 'usual_seat must be a whole seat number (1 or more), or empty.');
      }
      const updated = await store.update('residents', seg[1], patch);
      if (!updated) return fail(404, 'Resident not found.');
      await audit(staff, 'resident_update', 'residents', seg[1], patch);
      return json(200, await residentBundle(updated));
    }
    if (seg[0] === 'residents' && seg[2] === 'dietary' && method === 'PUT') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const existing = await store.findOne('resident_dietary', { resident_id: seg[1] });
      // Phase 1 (RD-128/RD-133): allergies come from the ONE shared
      // checklist — canonical ids or deliberate custom entries.
      // Anything else is refused, never guessed into a match. The
      // `keep_legacy` list is the one exception, and it is explicit:
      // the dietary form shows unmapped legacy tags and the manager
      // may choose to keep one as-is while resolving the rest; a kept
      // tag is stored verbatim and keeps matching by its own text.
      const norm = allergens.normalizeSubmittedList(body.allergies || []);
      if (norm.errors.length) return fail(400, norm.errors.join(' '));
      const keptLegacy = [];
      for (const raw of Array.isArray(body.keep_legacy) ? body.keep_legacy : []) {
        const tag = allergens.normalizeText(raw);
        if (tag && allergens.classifyTag(tag).kind === 'legacy' && !keptLegacy.includes(tag)) keptLegacy.push(tag);
      }
      const allergyTokens = [...new Set([...norm.tokens, ...keptLegacy])];
      // Phase 2 (RD-147/RD-149): structured IDDSI levels. Absent
      // fields keep the stored value; explicit null clears; anything
      // outside the IDDSI scales is refused, never coerced.
      const iddsiFood = body.iddsi_food_level === undefined
        ? (existing ? existing.iddsi_food_level ?? null : null) : body.iddsi_food_level;
      const iddsiDrink = body.iddsi_drink_level === undefined
        ? (existing ? existing.iddsi_drink_level ?? null : null) : body.iddsi_drink_level;
      if (iddsiFood !== null && !iddsi.isValidFoodLevel(iddsiFood)) {
        return fail(400, 'iddsi_food_level must be an IDDSI food level (3, 4, 5, 6, or 7), or empty.');
      }
      if (iddsiDrink !== null && !iddsi.isValidDrinkLevel(iddsiDrink)) {
        return fail(400, 'iddsi_drink_level must be an IDDSI drink level (0, 1, 2, 3, or 4), or empty.');
      }
      const nowIso = new Date().toISOString();
      const row = {
        resident_id: seg[1], diet_type: body.diet_type || 'regular', texture: body.texture || 'regular',
        allergies: allergyTokens,
        allergy_details: allergens.normalizeDetails(body.allergy_details, allergyTokens),
        liquid_thickness: typeof body.liquid_thickness === 'string' ? body.liquid_thickness : (existing ? existing.liquid_thickness || '' : ''),
        fluid_limit: typeof body.fluid_limit === 'string' ? body.fluid_limit : (existing ? existing.fluid_limit || '' : ''),
        dislikes: typeof body.dislikes === 'string' ? body.dislikes : (existing ? existing.dislikes || '' : ''),
        other_restrictions: body.other_restrictions || '',
        alcohol_allowed: body.alcohol_allowed !== false,
        iddsi_food_level: iddsiFood, iddsi_drink_level: iddsiDrink,
        updated_by: staff.id, updated_at: nowIso,
        // RD-149: saving this form IS the manager's confirmation —
        // the record is reviewed by the saver, as of now.
        reviewed_by: staff.id, reviewed_at: nowIso,
      };
      const saved = existing
        ? await store.update('resident_dietary', existing.id, row)
        : await store.insert('resident_dietary', row);
      await audit(staff, 'dietary_update', 'resident_dietary', seg[1], row);
      // RD-153: a changed diet can change what is safe on orders
      // already in the kitchen — re-check them now.
      await recheckOpenOrdersForResident(seg[1], staff);
      return json(200, saved);
    }
    // ---------- IDDSI legacy-value mapping (RD-147) ----------
    // Every legacy free-text texture / liquid-thickness value in use,
    // with its manager-confirmed IDDSI level or null ("needs
    // mapping"). Values are NEVER auto-mapped: a manager assigns each
    // one by hand, and until then comparisons that fall back to it
    // report a caution (lib/dietary.js).
    if (path === '/iddsi/mappings' && method === 'GET') {
      const rows = await store.list('iddsi_mappings', {});
      const mapped = new Map(rows.map((r) => [`${r.kind}:${iddsi.normalizeValue(r.legacy_value)}`, r]));
      const dietaryRows = await store.list('resident_dietary', {});
      const menuRows = await store.list('menu_items', {});
      const collect = (values) => {
        const counts = new Map();
        for (const v of values) {
          const raw = String(v == null ? '' : v).trim();
          if (!raw) continue;
          const key = iddsi.normalizeValue(raw);
          const cur = counts.get(key) || { value: raw, uses: 0 };
          cur.uses += 1;
          counts.set(key, cur);
        }
        return [...counts.values()].sort((a, b) => a.value.localeCompare(b.value));
      };
      const describe = (kind) => (entry) => {
        const row = mapped.get(`${kind}:${iddsi.normalizeValue(entry.value)}`);
        return {
          kind, legacy_value: entry.value, uses: entry.uses,
          iddsi_level: row ? row.iddsi_level : null,
          mapped_by: row ? row.mapped_by : null,
          updated_at: row ? row.updated_at : null,
        };
      };
      return json(200, {
        food_levels: iddsi.FOOD_LEVELS, drink_levels: iddsi.DRINK_LEVELS,
        food: collect([...dietaryRows.map((d) => d.texture), ...menuRows.filter((m) => iddsi.itemKind(m) === 'food').map((m) => m.texture)]).map(describe('food')),
        liquid: collect(dietaryRows.map((d) => d.liquid_thickness)).map(describe('liquid')),
      });
    }
    if (path === '/iddsi/mappings' && method === 'PUT') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const kind = body.kind;
      if (!['food', 'liquid'].includes(kind)) return fail(400, 'kind must be "food" or "liquid".');
      const legacyValue = String(body.legacy_value || '').trim();
      if (!legacyValue) return fail(400, 'legacy_value is required.');
      const existing = (await store.list('iddsi_mappings', { kind }))
        .find((r) => iddsi.normalizeValue(r.legacy_value) === iddsi.normalizeValue(legacyValue));
      if (body.iddsi_level === null || body.iddsi_level === undefined || body.iddsi_level === '') {
        // Unmapping is a deliberate manager act too: the value goes
        // back to "needs mapping" and its orders caution again.
        if (existing) await store.remove('iddsi_mappings', existing.id);
        await audit(staff, 'iddsi_mapping_remove', 'iddsi_mappings', existing ? existing.id : null, { kind, legacy_value: legacyValue });
        return json(200, { kind, legacy_value: legacyValue, iddsi_level: null });
      }
      if (!iddsi.isValidLevelForKind(kind === 'liquid' ? 'drink' : 'food', body.iddsi_level)) {
        return fail(400, kind === 'liquid'
          ? 'iddsi_level must be an IDDSI drink level (0, 1, 2, 3, or 4).'
          : 'iddsi_level must be an IDDSI food level (3, 4, 5, 6, or 7).');
      }
      const patch = { kind, legacy_value: legacyValue, iddsi_level: body.iddsi_level, mapped_by: staff.id, updated_at: new Date().toISOString() };
      const saved = existing
        ? await store.update('iddsi_mappings', existing.id, patch)
        : await store.insert('iddsi_mappings', patch);
      await audit(staff, 'iddsi_mapping_set', 'iddsi_mappings', saved.id, { kind, legacy_value: legacyValue, iddsi_level: body.iddsi_level });
      return json(200, saved);
    }
    if (seg[0] === 'residents' && seg[2] === 'favorites' && method === 'POST') {
      const denied = requireRole(staff, ['manager', 'server']); if (denied) return denied;
      const created = await store.insert('resident_favorites', {
        resident_id: seg[1], menu_item_id: body.menu_item_id, source: 'manual', sort_order: body.sort_order || 99,
      });
      return json(201, created);
    }
    if (seg[0] === 'residents' && seg[2] === 'last-order' && method === 'GET') {
      const residentOrders = (await store.list('orders', {}))
        .filter((o) => o.status !== 'cancelled')
        .sort((a, b) => new Date(b.sent_at) - new Date(a.sent_at));
      for (const o of residentOrders) {
        const items = await store.list('order_items', { order_id: o.id });
        const seats = await store.list('party_seats', { party_id: o.party_id });
        const seatIds = new Set(seats.filter((s) => s.resident_id === seg[1]).map((s) => s.id));
        const mine = items.filter((i) => seatIds.has(i.seat_id));
        if (mine.length) {
          const detailed = [];
          for (const i of mine) {
            const mi = await store.getById('menu_items', i.menu_item_id);
            detailed.push({ ...i, item_name: mi ? mi.name : '(removed item)' });
          }
          return json(200, { order_id: o.id, sent_at: o.sent_at, items: detailed });
        }
      }
      return json(200, { order_id: null, items: [] });
    }

    // ---------- Menu ----------
    if (path === '/menu' && method === 'GET') {
      // Wave 9: with an active menu cycle, the menu for a date (order
      // entry, kitchen, planner) resolves from the cycle. ?date=
      // defaults to today; without an active cycle — or with the
      // planner module off — the full menu is returned, unchanged.
      const date = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
      const resolved = cycles.isValidDateString(date) ? await resolvedMenu(date) : null;
      let items = resolved ? resolved.items : await store.list('menu_items', {});
      const period = url.searchParams.get('meal_period');
      const category = url.searchParams.get('category');
      if (period) items = items.filter((i) => i.meal_period === period);
      if (category) items = items.filter((i) => i.category === category);
      return json(200, items);
    }
    if (path === '/menu' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (!body.name || !body.meal_period || !body.category) return fail(400, 'name, meal_period and category are required.');
      // Phase 1 (RD-128): dish tags come from the same shared
      // checklist as resident allergies — canonical ids or custom
      // entries only; unknown tags are refused, never guessed.
      const tagNorm = allergens.normalizeSubmittedList(body.allergen_tags || []);
      if (tagNorm.errors.length) return fail(400, tagNorm.errors.join(' '));
      // Phase 2 (RD-147): the dish's IDDSI level, validated against
      // the scale for its category (food 3–7, drinks 0–4).
      if (body.iddsi_level !== undefined && body.iddsi_level !== null
        && !iddsi.isValidLevelForKind(iddsi.itemKind(body), body.iddsi_level)) {
        return fail(400, iddsi.itemKind(body) === 'drink'
          ? 'iddsi_level for a drink must be an IDDSI drink level (0, 1, 2, 3, or 4).'
          : 'iddsi_level for a dish must be an IDDSI food level (3, 4, 5, 6, or 7).');
      }
      const created = await store.insert('menu_items', {
        name: body.name, description: body.description || '', meal_period: body.meal_period, category: body.category,
        allergen_tags: tagNorm.tokens,
        nutrition_flags: body.nutrition_flags || [], texture: body.texture || 'regular',
        iddsi_level: body.iddsi_level === undefined ? null : body.iddsi_level,
        station: body.station || (body.category === 'alcohol' ? 'bar' : 'kitchen'),
        price_cents: Number.isInteger(body.price_cents) ? body.price_cents : 0,
        plan_cost_units: Number.isInteger(body.plan_cost_units) ? body.plan_cost_units : 1,
        plan_eligible: body.plan_eligible !== false,
        // Nutrition values are entered by the facility; never invented.
        nutrition: body.nutrition && typeof body.nutrition === 'object' ? body.nutrition : {},
        available: body.available !== false, is_86d: false,
      });
      await audit(staff, 'menu_create', 'menu_items', created.id, created.name);
      return json(201, created);
    }
    if (seg[0] === 'menu' && seg[1] && method === 'PATCH') {
      // The 86 board: kitchen and manager can mark an item sold out mid-service.
      const is86Only = Object.keys(body).every((k) => k === 'is_86d');
      const denied = requireRole(staff, is86Only ? ['manager', 'kitchen'] : ['manager']);
      if (denied) return denied;
      const patch = {};
      for (const k of ['name', 'description', 'meal_period', 'category', 'nutrition_flags', 'texture', 'station', 'available', 'is_86d', 'price_cents', 'plan_cost_units', 'plan_eligible', 'nutrition']) {
        if (body[k] !== undefined) patch[k] = body[k];
      }
      // Phase 2 (RD-147): IDDSI level edits are validated against
      // the dish's (possibly also-being-changed) category.
      if (body.iddsi_level !== undefined) {
        if (body.iddsi_level !== null) {
          const existingItem = await store.getById('menu_items', seg[1]);
          const kind = iddsi.itemKind({ category: body.category || (existingItem ? existingItem.category : '') });
          if (!iddsi.isValidLevelForKind(kind, body.iddsi_level)) {
            return fail(400, kind === 'drink'
              ? 'iddsi_level for a drink must be an IDDSI drink level (0, 1, 2, 3, or 4).'
              : 'iddsi_level for a dish must be an IDDSI food level (3, 4, 5, 6, or 7).');
          }
        }
        patch.iddsi_level = body.iddsi_level;
      }
      // Phase 1 (RD-128): allergen tag edits go through the shared
      // checklist normalization, with the same explicit keep_legacy
      // escape the dietary form uses for unmapped tags under review.
      if (body.allergen_tags !== undefined) {
        const tagNorm = allergens.normalizeSubmittedList(body.allergen_tags || []);
        if (tagNorm.errors.length) return fail(400, tagNorm.errors.join(' '));
        const keptLegacy = [];
        for (const raw of Array.isArray(body.keep_legacy) ? body.keep_legacy : []) {
          const tag = allergens.normalizeText(raw);
          if (tag && allergens.classifyTag(tag).kind === 'legacy' && !keptLegacy.includes(tag)) keptLegacy.push(tag);
        }
        patch.allergen_tags = [...new Set([...tagNorm.tokens, ...keptLegacy])];
      }
      const updated = await store.update('menu_items', seg[1], patch);
      if (!updated) return fail(404, 'Menu item not found.');
      if (patch.is_86d !== undefined) await audit(staff, patch.is_86d ? 'menu_86' : 'menu_un86', 'menu_items', seg[1], updated.name);
      return json(200, updated);
    }
    // Phase 3 (RD-157): dish photo — the resident-photo pattern
    // (B-05) applied to a dish: manager-only, a validated image data
    // URL stored on the row, uploader and time kept, upload and
    // removal audit-logged. A dish needs no consent, so there is no
    // consent step; where no photo exists the screens keep the
    // drawn category art.
    if (seg[0] === 'menu' && seg[1] && seg[2] === 'photo' && method === 'PUT') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const item = await store.getById('menu_items', seg[1]);
      if (!item) return fail(404, 'Menu item not found.');
      if (body.photo_data_url === null) {
        const updated = await store.update('menu_items', seg[1], {
          photo_data_url: null, photo_uploaded_by: null, photo_uploaded_at: null,
        });
        await audit(staff, 'menu_photo_remove', 'menu_items', seg[1], { name: item.name });
        return json(200, updated);
      }
      const dataUrl = String(body.photo_data_url || '');
      if (!/^data:image\/(png|jpeg|jpg|webp);base64,/.test(dataUrl)) {
        return fail(400, 'photo_data_url must be an image data URL (png, jpeg, or webp).');
      }
      if (dataUrl.length > 700000) {
        return fail(413, 'Photo is too large. Please use a smaller image (under ~500 KB).');
      }
      const updated = await store.update('menu_items', seg[1], {
        photo_data_url: dataUrl,
        photo_uploaded_by: staff.id, photo_uploaded_at: new Date().toISOString(),
      });
      await audit(staff, 'menu_photo_upload', 'menu_items', seg[1], { name: item.name });
      return json(200, updated);
    }

    // ---------- Staff & roster ----------
    if (path === '/staff' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const all = await store.list('staff_accounts', {});
      // Wave 15: publicAccount also strips the TOTP secret — the list
      // may say THAT 2FA is on, never what the secret is.
      return json(200, all.map(publicAccount));
    }
    // Wave 15: the locked-accounts list — who is locked out right
    // now, with the failed-attempt count that got them there, so the
    // manager can rescue a locked-out colleague without waiting out
    // the lock or resetting a password they may not want changed.
    if (path === '/staff/locked' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const now = new Date();
      const all = await store.list('staff_accounts', {});
      const locked = all
        .filter((a) => a.locked_until && new Date(a.locked_until) > now)
        .map((a) => ({
          id: a.id, full_name: a.full_name, login_name: a.login_name, role: a.role,
          failed_attempts: a.failed_attempts || 0, locked_until: a.locked_until,
        }));
      return json(200, locked);
    }
    // Wave 15: the demo visitor account — a single, dedicated,
    // read-only login the owner can safely post in public (e.g., on
    // LinkedIn) so visitors can explore the app. This action creates
    // it or resets its password; the password is returned in THIS
    // response only, because the manager needs it to share — it is
    // the password of a read-only demo login, never of a staff or
    // owner account. The demo gate above enforces the read-only rule
    // on every request the account makes.
    if (path === '/staff/demo-account' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const password = body.password ? String(body.password) : `demo-${crypto.randomInt(100000, 1000000)}`;
      const policy = await passwordPolicyFailure(password);
      if (policy) return policy;
      const existing = await store.findOne('staff_accounts', { login_name: 'demo' });
      if (existing) {
        const updated = await store.update('staff_accounts', existing.id, {
          password_hash: auth.hashPassword(password), role: 'demo', active: true,
          failed_attempts: 0, locked_until: null, totp_secret: null, totp_enabled: false,
        });
        await clearRecoveryCodes(existing.id);
        await audit(staff, 'demo_account_reset', 'staff_accounts', existing.id, { login_name: 'demo' });
        return json(200, { ...publicAccount(updated), password, reset: true });
      }
      const created = await store.insert('staff_accounts', {
        full_name: 'Demo Visitor', login_name: 'demo', email: null,
        password_hash: auth.hashPassword(password), role: 'demo', active: true,
        failed_attempts: 0, locked_until: null, is_owner: false,
      });
      await audit(staff, 'demo_account_created', 'staff_accounts', created.id, { login_name: 'demo' });
      return json(201, { ...publicAccount(created), password, reset: false });
    }
    if (path === '/staff' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (!body.full_name || !body.login_name || !body.password || !body.role) {
        return fail(400, 'full_name, login_name, password and role are required.');
      }
      // Wave 15: the demo visitor login is managed only by its own
      // action above, so there is exactly one of it.
      if (body.role === 'demo') {
        return fail(400, 'Use the demo visitor action to create or reset the demo login — there is a single shared demo account.');
      }
      // Wave 15: a created account's first password must satisfy the
      // facility password policy like every other password.
      const createPolicy = await passwordPolicyFailure(body.password);
      if (createPolicy) return createPolicy;
      const dupe = await store.findOne('staff_accounts', { login_name: String(body.login_name).toLowerCase() });
      if (dupe) return fail(409, 'That login name is already in use.');
      // Wave 10: an email is optional at creation, but when given it
      // must be valid — password-reset codes are sent to it.
      if (body.email !== undefined && body.email !== null && body.email !== '' && !auth.isValidEmail(body.email)) {
        return fail(400, 'That email does not look valid. Password reset codes are sent to it, so check it carefully.');
      }
      const created = await store.insert('staff_accounts', {
        full_name: body.full_name, login_name: String(body.login_name).toLowerCase(),
        email: body.email ? String(body.email).trim().toLowerCase() : null,
        password_hash: auth.hashPassword(body.password), role: body.role, active: true,
        failed_attempts: 0, locked_until: null,
      });
      await audit(staff, 'staff_create', 'staff_accounts', created.id, created.login_name);
      return json(201, publicAccount(created));
    }
    if (seg[0] === 'staff' && seg[1] && method === 'PATCH') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const target = await store.getById('staff_accounts', seg[1]);
      if (!target) return fail(404, 'Staff account not found.');
      // Wave 15: the owner account is protected. NOBODY changes it
      // from the Staff screen — not another manager, and not the
      // owner either: the owner's password, email, and two-factor
      // settings change only in My Account, where the password
      // change requires the current password plus a second factor.
      if (target.is_owner) {
        return fail(403, 'The owner account is protected. Its password, email, and two-factor settings can only be changed by the owner in My Account.');
      }
      // Wave 15: the demo login's credentials are managed only by
      // the demo visitor action (activation can still be toggled).
      if (target.role === 'demo' && (body.password || body.email !== undefined || body.role)) {
        return fail(400, 'Use the demo visitor action to reset the demo login password — it is a single shared account.');
      }
      const patch = {};
      if (body.active !== undefined) patch.active = body.active;
      if (body.full_name) patch.full_name = body.full_name;
      if (body.role) patch.role = body.role;
      // Wave 10: the manager sets or clears an account's email (the
      // address password-reset codes go to). The audit row records that
      // the field changed (via Object.keys below), never the address.
      if (body.email !== undefined) {
        if (body.email === null || body.email === '') patch.email = null;
        else if (!auth.isValidEmail(body.email)) return fail(400, 'That email does not look valid. Password reset codes are sent to it, so check it carefully.');
        else patch.email = String(body.email).trim().toLowerCase();
      }
      if (body.password) {
        // Wave 15: a manager-set password satisfies the same facility
        // policy as every other password.
        const patchPolicy = await passwordPolicyFailure(body.password);
        if (patchPolicy) return patchPolicy;
        patch.password_hash = auth.hashPassword(body.password); patch.failed_attempts = 0; patch.locked_until = null;
      }
      const updated = await store.update('staff_accounts', seg[1], patch);
      if (!updated) return fail(404, 'Staff account not found.');
      await audit(staff, 'staff_update', 'staff_accounts', seg[1], Object.keys(patch));
      // Wave 15: the named security events get their own audit rows
      // alongside the general staff_update row.
      if (patch.password_hash) await audit(staff, 'password_changed', 'staff_accounts', seg[1], { via: 'manager_reset' });
      if (patch.email !== undefined) await audit(staff, 'email_changed', 'staff_accounts', seg[1], { via: 'manager' });
      return json(200, publicAccount(updated));
    }
    // Wave 15: unlock a locked account (manager-only). Clears the
    // failure counter and the lock; the password is NOT changed —
    // this is the rescue for a colleague who simply typo'd too often.
    if (seg[0] === 'staff' && seg[1] && seg[2] === 'unlock' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const target = await store.getById('staff_accounts', seg[1]);
      if (!target) return fail(404, 'Staff account not found.');
      const updated = await store.update('staff_accounts', seg[1], { failed_attempts: 0, locked_until: null });
      await audit(staff, 'account_unlocked', 'staff_accounts', seg[1], { login_name: target.login_name });
      return json(200, publicAccount(updated));
    }
    // Wave 15: reset a staff member's two-factor enrollment
    // (manager-only) — the lockout rescue path for a lost phone or
    // authenticator app. Clears the secret, the enabled flag, and
    // every recovery code; the staff member enrolls again from My
    // Account when they have a new device.
    if (seg[0] === 'staff' && seg[1] && seg[2] === 'totp-reset' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const target = await store.getById('staff_accounts', seg[1]);
      if (!target) return fail(404, 'Staff account not found.');
      // Wave 15: the owner account's 2FA is the owner's own to manage
      // (My Account, behind their password) — never a Staff-screen
      // reset, by anyone.
      if (target.is_owner) {
        return fail(403, 'The owner account is protected. Its two-factor settings can only be changed by the owner in My Account.');
      }
      const updated = await store.update('staff_accounts', seg[1], { totp_secret: null, totp_enabled: false });
      await clearRecoveryCodes(seg[1]);
      await audit(staff, 'totp_reset', 'staff_accounts', seg[1], { login_name: target.login_name });
      return json(200, publicAccount(updated));
    }
    if (path === '/shifts' && method === 'GET') {
      const date = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
      const rows = (await store.list('shifts', { service_date: date }));
      const out = [];
      for (const s of rows) {
        const person = await store.getById('staff_accounts', s.staff_id);
        out.push({ ...s, staff_name: person ? person.full_name : null });
      }
      return json(200, out);
    }
    if (path === '/shifts' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const created = await store.insert('shifts', {
        service_date: body.service_date, meal_period: body.meal_period,
        staff_id: body.staff_id, role_on_shift: body.role_on_shift || 'server',
      });
      return json(201, created);
    }
    if (path === '/tables' && method === 'GET') {
      let tables = await store.list('dining_tables', {});
      const venue = url.searchParams.get('venue');
      if (venue) tables = tables.filter((t) => (t.venue || 'dining_room') === venue);
      return json(200, tables);
    }
    if (path === '/tables' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (!body.label) return fail(400, 'label is required.');
      const venues = ['dining_room', 'bistro', 'cafe', 'in_room'];
      const venue = venues.includes(body.venue) ? body.venue : 'dining_room';
      // Phase 1 (RD-130): shape + floor position ride along from the
      // Settings table manager (the drag-drop floor plan is Phase 3;
      // the fields are stored now so it can attach without a rebuild).
      const shapes = ['rectangle', 'round', 'square', 'booth'];
      const created = await store.insert('dining_tables', {
        label: body.label, seats_max: Number.isInteger(body.seats_max) ? body.seats_max : 12, venue,
        shape: shapes.includes(body.shape) ? body.shape : 'rectangle',
        pos_x: Number.isInteger(body.pos_x) ? body.pos_x : null,
        pos_y: Number.isInteger(body.pos_y) ? body.pos_y : null,
      });
      await audit(staff, 'table_create', 'dining_tables', created.id, { label: created.label, venue });
      return json(201, created);
    }
    if (seg[0] === 'tables' && seg[1] && method === 'PATCH') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const table = await store.getById('dining_tables', seg[1]);
      if (!table) return fail(404, 'Table not found.');
      const venues = ['dining_room', 'bistro', 'cafe', 'in_room'];
      const shapes = ['rectangle', 'round', 'square', 'booth'];
      const patch = {};
      if (body.label !== undefined) {
        if (!String(body.label).trim()) return fail(400, 'label cannot be empty.');
        patch.label = String(body.label).trim();
      }
      if (body.seats_max !== undefined) {
        if (!Number.isInteger(body.seats_max) || body.seats_max < 1) return fail(400, 'seats_max must be a whole number of at least 1.');
        patch.seats_max = body.seats_max;
      }
      if (body.venue !== undefined) {
        if (!venues.includes(body.venue)) return fail(400, `venue must be one of: ${venues.join(', ')}.`);
        patch.venue = body.venue;
      }
      if (body.shape !== undefined) {
        if (!shapes.includes(body.shape)) return fail(400, `shape must be one of: ${shapes.join(', ')}.`);
        patch.shape = body.shape;
      }
      if (body.pos_x !== undefined) patch.pos_x = Number.isInteger(body.pos_x) ? body.pos_x : null;
      if (body.pos_y !== undefined) patch.pos_y = Number.isInteger(body.pos_y) ? body.pos_y : null;
      const updated = await store.update('dining_tables', seg[1], patch);
      // Phase 3 (RD-163): a position-only patch is a floor-plan
      // move (a drag, or a keyboard nudge) and audits as one, with
      // where the table came from and where it landed.
      const keys = Object.keys(patch);
      const positionOnly = keys.length > 0 && keys.every((k) => k === 'pos_x' || k === 'pos_y');
      if (positionOnly) {
        await audit(staff, 'table_move', 'dining_tables', seg[1], {
          label: table.label,
          from: { pos_x: table.pos_x != null ? table.pos_x : null, pos_y: table.pos_y != null ? table.pos_y : null },
          to: { pos_x: updated.pos_x != null ? updated.pos_x : null, pos_y: updated.pos_y != null ? updated.pos_y : null },
        });
      } else {
        await audit(staff, 'table_update', 'dining_tables', seg[1], patch);
      }
      return json(200, updated);
    }
    if (seg[0] === 'tables' && seg[1] && method === 'DELETE') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const table = await store.getById('dining_tables', seg[1]);
      if (!table) return fail(404, 'Table not found.');
      // Phase 1 (RD-130): a table with open work is never deleted
      // out from under a service — an open party, or any order that
      // has not reached a final state, refuses the delete with a
      // plain reason. Finished history does not block: past orders
      // keep their own table label snapshot in reports.
      const parties = await store.list('parties', { table_id: seg[1] });
      if (parties.some((p) => p.status === 'open')) {
        return fail(409, `Table ${table.label} has a party still open. Finish or send that party before deleting the table.`);
      }
      const partyIds = new Set(parties.map((p) => p.id));
      const liveStates = ['sent', 'preparing', 'ready', 'out_for_delivery'];
      const live = (await store.list('orders', {})).filter((o) => partyIds.has(o.party_id) && liveStates.includes(o.status));
      if (live.length) {
        return fail(409, `Table ${table.label} has ${live.length} order(s) still in service. Let them finish (or cancel them) before deleting the table.`);
      }
      await store.remove('dining_tables', seg[1]);
      await audit(staff, 'table_delete', 'dining_tables', seg[1], { label: table.label });
      return json(200, { ok: true, deleted: seg[1] });
    }

    // ---------- Parties ----------
    if (path === '/parties' && method === 'POST') {
      const denied = requireRole(staff, ['server', 'manager']); if (denied) return denied;
      const seatErrors = orders.validatePartySeats(body.seats || []);
      if (seatErrors.length) return fail(400, seatErrors.join(' '), { errors: seatErrors });
      const table = await store.getById('dining_tables', body.table_id);
      if (!table) return fail(400, 'Table not found.');
      for (const s of body.seats) {
        if (s.resident_id) {
          const r = await store.getById('residents', s.resident_id);
          if (!r || r.active === false) return fail(400, `Seat ${s.seat_number}: resident not found or inactive.`);
        }
      }
      const party = await store.insert('parties', {
        table_id: body.table_id, server_id: staff.id,
        meal_period: body.meal_period, status: 'open',
      });
      const seats = [];
      for (const s of body.seats) {
        seats.push(await store.insert('party_seats', {
          party_id: party.id, seat_number: s.seat_number,
          resident_id: s.resident_id || null, guest_label: s.guest_label || null,
        }));
      }
      return json(201, { ...party, seats });
    }
    if (seg[0] === 'parties' && seg[1] && method === 'GET') {
      const party = await store.getById('parties', seg[1]);
      if (!party) return fail(404, 'Party not found.');
      const seats = await store.list('party_seats', { party_id: party.id });
      const detailed = [];
      for (const s of seats) {
        const resident = s.resident_id ? await store.getById('residents', s.resident_id) : null;
        detailed.push({ ...s, resident: resident ? await residentBundle(resident) : null, is_guest: !s.resident_id });
      }
      return json(200, { ...party, seats: detailed });
    }

    // ---------- Orders ----------
    if (path === '/orders' && method === 'POST') {
      const denied = requireRole(staff, ['server', 'manager']); if (denied) return denied;
      // RD-158: a retry carrying a known client_key returns the
      // original order BEFORE any state check (the party is long
      // sent by then — that is the point of the retry).
      if (body.client_key !== undefined && !validClientKey(body.client_key)) {
        return fail(400, 'client_key must be 8–80 letters, numbers, dashes, or underscores.');
      }
      const clientKey = validClientKey(body.client_key);
      const dupe = await orderForClientKey(clientKey);
      if (dupe) return dedupedBundle(dupe);
      const party = await store.getById('parties', body.party_id);
      if (!party) return fail(400, 'Party not found.');
      if (party.status !== 'open') return fail(409, 'This party has already been sent.');
      if (staff.role === 'server' && party.server_id !== staff.id) return fail(403, 'This party belongs to another server.');
      const seats = await store.list('party_seats', { party_id: party.id });
      if (!Array.isArray(body.items) || body.items.length === 0) return fail(400, 'Add at least one item before sending.');
      const built = await buildEntries(seats, body.items);
      if (built.error) return built.error;
      const entries = built.entries;

      // HARD STOPS: dietary conflicts and meal-plan eligibility are both
      // evaluated server-side before anything is stored. A manager
      // override (credentials in the request) is the only way past, and
      // every overridden item is audit-logged.
      // Phase 2 (RD-148/RD-150/RD-151): the same evaluation now
      // returns three levels — reds block (or are overridden WITH a
      // typed reason, written to the permanent override log), and
      // yellows ride along as `cautions`, recorded on the order items
      // and returned so the server sees exactly what was recorded.
      const ev = await evaluateSend(seats, entries, body.override || {}, { staff });
      if (ev.failure) return ev.failure;
      if (ev.blocked.length > 0 && !ev.overrideBy) {
        return fail(422, 'Hard stop: this order conflicts with a resident dietary record or meal plan. A manager override is required.', { blocked: ev.blocked, cautions: ev.cautions });
      }

      const table = await store.getById('dining_tables', party.table_id);
      const orderType = body.order_type === 'in_room' || (table && table.venue === 'in_room') ? 'in_room' : 'dine_in';
      // Wave 7: in-room delivery is an optional module, enforced here —
      // when the manager has it off, an in-room order is refused.
      if (orderType === 'in_room' && !features.featureEnabled(await settings(), 'in_room_delivery')) {
        return fail(403, 'In-room delivery is turned off in Features & Plugins. Ask a manager if it should be available.');
      }
      const now = new Date().toISOString();
      let order;
      try {
        order = await store.insert('orders', {
          party_id: party.id, server_id: party.server_id, status: 'sent', sent_at: now,
          order_type: orderType, client_key: clientKey,
          status_history: [{ status: 'sent', by: staff.id, at: now }],
        });
      } catch (e) {
        // RD-158: the unique index fired — a twin of this send won
        // the race. Return the winner's order, never a second one.
        const winner = await orderForClientKey(clientKey);
        if (winner) return dedupedBundle(winner);
        return fail(500, 'The order could not be saved. Please try sending again.');
      }
      await insertOrderItems(order, entries, { ...ev, requestedBy: staff });
      await applyCharges(order.id, ev.charges);
      await store.update('parties', party.id, { status: 'sent' });
      const bundle = await orderBundle(order);
      bundle.cautions = ev.cautions;
      return json(201, bundle);
    }
    if (path === '/orders' && method === 'GET') {
      const scope = url.searchParams.get('scope') || (staff.role === 'kitchen' ? 'kitchen' : 'mine');
      let all = await store.list('orders', {});
      if (scope === 'floor') {
        // Wave 8: dining-room floor view. Light, room-wide state for
        // every table today — status, server, seats, age — with no
        // resident names and no item detail, so any signed-in staff
        // role may read it. Cancelled orders free their table.
        const today = new Date().toISOString().slice(0, 10);
        const todays = all.filter((o) => o.sent_at.slice(0, 10) === today && o.status !== 'cancelled');
        todays.sort((a, b) => new Date(a.sent_at) - new Date(b.sent_at));
        // Wave 11: the floor needs only counts and labels per order,
        // so the joins are batched — one list per table for the whole
        // room, joined in memory — instead of a full orderBundle (a
        // dozen store calls) per order. The fields below are exactly
        // the ones orderBundle derives them from.
        const [allItems, allParties, allTables, allStaff] = await Promise.all([
          store.list('order_items', {}),
          store.list('parties', {}),
          store.list('dining_tables', {}),
          store.list('staff_accounts', {}),
        ]);
        const partyById = new Map(allParties.map((p) => [p.id, p]));
        const tableById = new Map(allTables.map((t) => [t.id, t]));
        const staffById = new Map(allStaff.map((s) => [s.id, s]));
        const itemsByOrder = new Map();
        for (const it of allItems) {
          const arr = itemsByOrder.get(it.order_id);
          if (arr) arr.push(it); else itemsByOrder.set(it.order_id, [it]);
        }
        return json(200, todays.map((o) => {
          const party = partyById.get(o.party_id) || null;
          const table = party ? tableById.get(party.table_id) || null : null;
          const server = staffById.get(o.server_id) || null;
          const items = itemsByOrder.get(o.id) || [];
          return {
            id: o.id, party_id: o.party_id, table_id: party ? party.table_id || null : null,
            table_label: table ? table.label : null,
            venue: table ? table.venue || 'dining_room' : null,
            status: o.status,
            server_name: server ? server.full_name : null,
            meal_period: party ? party.meal_period : null,
            sent_at: o.sent_at, order_type: o.order_type || 'dine_in',
            seats: new Set(items.map((i) => i.seat_id)).size,
            items_count: items.length,
            // Phase 3 (RD-163): the floor's needs-attention state —
            // a diet-changed, now-blocked item stands on this table.
            diet_alert: items.some((i) => i.diet_alert === 'blocked'),
          };
        }));
      }
      if (scope === 'mine') all = all.filter((o) => o.server_id === staff.id);
      if (scope === 'kitchen') {
        const denied = requireRole(staff, ['kitchen', 'manager']); if (denied) return denied;
        all = all.filter((o) => ['sent', 'preparing', 'ready'].includes(o.status));
      }
      all.sort((a, b) => new Date(a.sent_at) - new Date(b.sent_at));
      let bundles = await Promise.all(all.map(orderBundle));
      // Station routing: a station screen (grill, salad, bar, dessert)
      // sees only its own items; orders with nothing for that station
      // drop off that screen. Wave 7: station routing is an optional
      // module — when it is off, the station parameter is ignored and
      // every screen sees the full ticket.
      const station = features.featureEnabled(await settings(), 'station_routing')
        ? url.searchParams.get('station') : null;
      if (station) {
        bundles = bundles
          .map((b) => ({ ...b, items: b.items.filter((i) => i.station === station) }))
          .filter((b) => b.items.length > 0);
      }
      const venue = url.searchParams.get('venue');
      if (venue) bundles = bundles.filter((b) => b.venue === venue);
      return json(200, bundles);
    }
    if (seg[0] === 'orders' && seg[1] && seg[2] === 'status' && method === 'POST') {
      const order = await store.getById('orders', seg[1]);
      if (!order) return fail(404, 'Order not found.');
      const check = orders.canTransition(order, body.to, staff);
      if (!check.ok) return fail(403, check.reason);
      // Phase 2 gates on the ready transition (RD-153/RD-154). A
      // ticket with a diet-changed, now-blocked item must not be
      // marked ready — the item is flagged do-not-serve until a
      // manager resolves it. A ticket with allergen-flagged items
      // must not be marked ready until the kitchen has explicitly
      // confirmed the allergy items. Both refusals are 409: the
      // order is fine, its safety state is not yet clear.
      if (body.to === 'ready') {
        const items = await store.list('order_items', { order_id: order.id });
        if (items.some((i) => i.diet_alert === 'blocked')) {
          return fail(409, 'This ticket has an item flagged "diet changed — now blocked, do not serve". A manager must resolve the flag before the ticket can be marked ready.');
        }
        const allergyItems = await allergyItemsForOrder(order);
        if (allergyItems.length > 0) {
          const confirmed = await store.findOne('allergy_confirmations', { order_id: order.id });
          if (!confirmed) {
            return fail(409, 'This ticket has allergy items. Confirm the allergy items before marking it ready.');
          }
        }
      }
      const history = [...(order.status_history || []), { status: body.to, by: staff.id, at: new Date().toISOString() }];
      const updated = await store.update('orders', order.id, { status: body.to, status_history: history });
      if (body.to === 'cancelled') {
        await audit(staff, 'order_cancel', 'orders', order.id, order.status);
        await refundOrderCharges(order.id, staff);
      }
      return json(200, await orderBundle(updated));
    }
    // Phase 2 (RD-154): the kitchen confirms this ticket's allergy
    // items — who and when are recorded; without it the ready
    // transition is refused (see the status route above).
    if (seg[0] === 'orders' && seg[1] && seg[2] === 'allergy-confirm' && method === 'POST') {
      const denied = requireRole(staff, ['kitchen', 'manager']); if (denied) return denied;
      const order = await store.getById('orders', seg[1]);
      if (!order) return fail(404, 'Order not found.');
      if (!['sent', 'preparing'].includes(order.status)) {
        return fail(409, 'Allergy items can only be confirmed while the ticket is being prepared.');
      }
      const allergyItems = await allergyItemsForOrder(order);
      if (allergyItems.length === 0) {
        return fail(400, 'This ticket has no allergy items to confirm.');
      }
      const existing = await store.findOne('allergy_confirmations', { order_id: order.id });
      if (!existing) {
        await store.insert('allergy_confirmations', { order_id: order.id, confirmed_by: staff.id });
        await audit(staff, 'allergy_confirmed', 'orders', order.id, {
          items: allergyItems.map((a) => a.item.id),
        });
      }
      return json(200, await orderBundle(order));
    }
    // Phase 2 (RD-153): a manager resolves a ticket's diet-change
    // flags. The reason is required and is kept on each flagged item
    // row and in the audit log; resolving is the manager's recorded
    // decision that the kitchen may proceed.
    if (seg[0] === 'orders' && seg[1] && seg[2] === 'diet-alert' && seg[3] === 'resolve' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const order = await store.getById('orders', seg[1]);
      if (!order) return fail(404, 'Order not found.');
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (!reason) return fail(400, 'Resolving a diet-change flag needs a reason — it is kept with the ticket record.');
      const items = await store.list('order_items', { order_id: order.id });
      const flagged = items.filter((i) => i.diet_alert === 'blocked');
      if (flagged.length === 0) return fail(409, 'This ticket has no unresolved diet-change flags.');
      const now = new Date().toISOString();
      for (const it of flagged) {
        await store.update('order_items', it.id, {
          diet_alert: 'resolved',
          diet_alert_detail: { ...(it.diet_alert_detail || {}), resolved_by: staff.id, resolved_at: now, resolve_reason: reason },
        });
      }
      await audit(staff, 'diet_alert_resolve', 'orders', order.id, { items: flagged.map((i) => i.id), reason });
      return json(200, await orderBundle(order));
    }
    if (seg[0] === 'orders' && seg[1] && seg[2] === 'recall' && method === 'POST') {
      const order = await store.getById('orders', seg[1]);
      if (!order) return fail(404, 'Order not found.');
      const check = orders.canRecall(order, staff);
      if (!check.ok) return fail(403, check.reason);
      const history = [...(order.status_history || []), { status: check.to, by: staff.id, at: new Date().toISOString(), recall: true }];
      const updated = await store.update('orders', order.id, { status: check.to, status_history: history });
      await audit(staff, 'order_recall', 'orders', order.id, order.status);
      return json(200, await orderBundle(updated));
    }
    // Phase 3 (RD-160): kitchen UNDO — reverse the last recorded
    // status change (sent -> preparing, preparing -> ready only;
    // lib/orders.js canUndo owns the rule). The reversal is itself
    // recorded in the history and the audit log, so the ticket's
    // story stays complete and honest.
    if (seg[0] === 'orders' && seg[1] && seg[2] === 'undo-status' && method === 'POST') {
      const denied = requireRole(staff, ['kitchen', 'manager']); if (denied) return denied;
      const order = await store.getById('orders', seg[1]);
      if (!order) return fail(404, 'Order not found.');
      const check = orders.canUndo(order, staff);
      if (!check.ok) return fail(409, check.reason);
      const history = [...(order.status_history || []), { status: check.to, by: staff.id, at: new Date().toISOString(), undo: true, undid_status: check.from }];
      const updated = await store.update('orders', order.id, { status: check.to, status_history: history });
      await audit(staff, 'order_status_undo', 'orders', order.id, { from: check.from, to: check.to });
      return json(200, await orderBundle(updated));
    }
    // Phase 3 (RD-159): SUBSTITUTION — swap one dish on a live
    // ticket for another. The swap runs the FULL send evaluation
    // for that seat and dish (dietary three-level + meal plan), so
    // a red substitute is refused, or passes only through the same
    // reasoned manager override a send would need — logged to the
    // permanent override log. The row keeps its identity and gains
    // the sub record the ticket prints ("subbed: X → Y"); the plan
    // ledger is adjusted by the exact cost delta, never re-charged.
    if (seg[0] === 'orders' && seg[1] && seg[2] === 'items' && seg[3] && seg[4] === 'substitute' && method === 'POST') {
      const denied = requireRole(staff, ['server', 'manager']); if (denied) return denied;
      const order = await store.getById('orders', seg[1]);
      if (!order) return fail(404, 'Order not found.');
      if (staff.role === 'server' && order.server_id !== staff.id) {
        return fail(403, 'This order belongs to another server.');
      }
      if (!['sent', 'preparing'].includes(order.status)) {
        return fail(409, `A substitution can only be made while the order is being prepared (it is ${order.status}).`);
      }
      const item = await store.getById('order_items', seg[3]);
      if (!item || item.order_id !== order.id) return fail(404, 'Order item not found.');
      const newItem = await store.getById('menu_items', body.new_menu_item_id);
      if (!newItem) return fail(400, 'The substitute dish no longer exists.');
      if (newItem.id === item.menu_item_id) return fail(400, 'That dish is already on the ticket.');
      if (newItem.is_86d || newItem.available === false) {
        return fail(409, `${newItem.name} is no longer available (86'd). Choose another substitute.`);
      }
      const party = await store.getById('parties', order.party_id);
      const seats = party ? await store.list('party_seats', { party_id: party.id }) : [];
      const seat = seats.find((s) => s.id === item.seat_id);
      if (!seat) return fail(400, 'The seat for this item no longer exists.');
      const oldItem = await store.getById('menu_items', item.menu_item_id);
      const entries = [{ seat_id: seat.id, item: newItem, raw: { quantity: item.quantity || 1, course: item.course || 1 } }];
      const ev = await evaluateSend([seat], entries, body.override || {}, { staff });
      if (ev.failure) return ev.failure;
      if (ev.blocked.length > 0 && !ev.overrideBy) {
        return fail(422, 'Hard stop: the substitute conflicts with a resident dietary record or meal plan. A manager override is required.', { blocked: ev.blocked, cautions: ev.cautions });
      }
      const wasBlocked = ev.blocked.length > 0;
      const caution = (ev.cautions || []).find((c) => c.seat_id === seat.id && c.menu_item_id === newItem.id) || null;
      const blockedEntry = wasBlocked
        ? (ev.blocked.find((b) => b.seat_id === seat.id && b.menu_item_id === newItem.id) || ev.blocked[0])
        : null;
      // Plan ledger: adjust by the exact delta between the new
      // dish's evaluated cost and the cost recorded on the row.
      const newCost = perItemCosts(ev.charges).get(0) || 0;
      const oldCost = item.plan_charge_units || 0;
      const delta = newCost - oldCost;
      if (delta !== 0 && seat.resident_id) {
        const account = await store.findOne('resident_plan_accounts', { resident_id: seat.resident_id });
        if (account) {
          const balanceBefore = account.balance;
          const balanceAfter = balanceBefore - delta;
          await store.update('resident_plan_accounts', account.id, { balance: balanceAfter });
          const plan = await store.getById('meal_plans', account.plan_id);
          await store.insert('plan_transactions', {
            resident_id: seat.resident_id, account_id: account.id, plan_id: account.plan_id,
            order_id: order.id, kind: delta > 0 ? 'charge' : 'refund', amount_units: Math.abs(delta),
            balance_after: balanceAfter,
            note: `Substitution: ${oldItem ? oldItem.name : 'dish'} → ${newItem.name}`,
          });
          const overageDelta = Math.max(0, -balanceAfter) - Math.max(0, -balanceBefore);
          if (delta > 0 && overageDelta > 0 && plan && plan.overage_policy === 'allow') {
            await store.insert('plan_transactions', {
              resident_id: seat.resident_id, account_id: account.id, plan_id: account.plan_id,
              order_id: order.id, kind: 'overage', amount_units: overageDelta, balance_after: balanceAfter,
              note: `Overage under ${plan.name} (policy: allow) — substitution`,
            });
          }
        }
      }
      const now = new Date().toISOString();
      const updatedItem = await store.update('order_items', item.id, {
        menu_item_id: newItem.id,
        price_cents: newItem.price_cents || 0,
        plan_charge_units: newCost,
        safety_level: wasBlocked ? 'red' : caution ? 'yellow' : 'green',
        safety_notes: wasBlocked ? (blockedEntry ? blockedEntry.conflicts || [] : []) : caution ? caution.conflicts : [],
        dietary_override: wasBlocked, override_by: wasBlocked && ev.overrideBy ? ev.overrideBy.id : null,
        override_reason: wasBlocked && ev.overrideBy ? ev.overrideReason : '',
        // The diet-change flag described the OLD dish against the
        // current record; the new dish was just assessed, so the
        // flag clears (a later dietary change re-runs the recheck).
        diet_alert: '', diet_alert_detail: {},
        substituted_from_item_id: item.menu_item_id,
        substituted_from_name: oldItem ? oldItem.name : '',
        substituted_at: now, substituted_by: staff.id,
      });
      if (wasBlocked && ev.overrideBy) {
        await audit(ev.overrideBy, 'dietary_override', 'orders', order.id, {
          item: newItem.name, seat_number: seat.seat_number,
          resident_id: seat.resident_id || null,
          conflicts: blockedEntry ? blockedEntry.conflicts : [],
          reason: ev.overrideReason, substitution: true,
        });
        await logOverrides({ entries: ev.blocked, overrideBy: ev.overrideBy, requestedBy: staff, reason: ev.overrideReason, orderId: order.id });
      }
      // Allergy confirmation: it was given for the OLD ticket. If
      // the swap touches the ticket's allergy items on either side,
      // the kitchen confirms the new ticket afresh.
      if (seat.resident_id) {
        const diet = await store.findOne('resident_dietary', { resident_id: seat.resident_id });
        if (isAllergyItem(diet, oldItem) || isAllergyItem(diet, newItem)) {
          const confirmation = await store.findOne('allergy_confirmations', { order_id: order.id });
          if (confirmation) {
            await store.remove('allergy_confirmations', confirmation.id);
            await audit(staff, 'allergy_confirmation_invalidated', 'orders', order.id, { reason: 'substitution', item_id: item.id });
          }
        }
      }
      await audit(staff, 'order_item_substitute', 'orders', order.id, {
        item_id: item.id, seat_number: seat.seat_number,
        from_item: oldItem ? oldItem.name : item.menu_item_id, to_item: newItem.name,
        resident_id: seat.resident_id || null,
      });
      const bundle = await orderBundle(order);
      bundle.cautions = ev.cautions;
      bundle.substituted = updatedItem;
      return json(200, bundle);
    }
    if (path === '/kitchen/load' && method === 'GET') {
      const all = await store.list('orders', {});
      const open = all.filter((o) => ['sent', 'preparing', 'ready'].includes(o.status));
      const todayStr = new Date().toISOString().slice(0, 10);
      const readyToday = all.filter((o) => o.sent_at.slice(0, 10) === todayStr
        && (o.status_history || []).some((h) => h.status === 'ready'));
      let avgPrepMinutes = null;
      if (readyToday.length) {
        const total = readyToday.reduce((sum, o) => {
          const readyAt = o.status_history.find((h) => h.status === 'ready').at;
          return sum + (new Date(readyAt) - new Date(o.sent_at)) / 60000;
        }, 0);
        avgPrepMinutes = Math.round((total / readyToday.length) * 10) / 10;
      }
      return json(200, {
        open_tickets: open.length,
        by_status: {
          sent: open.filter((o) => o.status === 'sent').length,
          preparing: open.filter((o) => o.status === 'preparing').length,
          ready: open.filter((o) => o.status === 'ready').length,
        },
        avg_prep_minutes_today: avgPrepMinutes,
        completed_today: readyToday.length,
      });
    }
    // Phase 3 (RD-161): the ALL-DAY COUNT — how many of each dish
    // the kitchen has on today's orders, counted from real order
    // items (cancelled orders excluded), with "today" read in the
    // facility's own time zone. It is a count of what was ordered,
    // never a forecast.
    if (path === '/kitchen/all-day' && method === 'GET') {
      const denied = requireRole(staff, ['kitchen', 'manager']); if (denied) return denied;
      const { timezone } = facilityTime.effective(await settings());
      const today = facilityTime.zonedParts(new Date(), timezone).dateStr;
      const todays = (await store.list('orders', {})).filter((o) => o.status !== 'cancelled'
        && facilityTime.zonedParts(new Date(o.sent_at), timezone).dateStr === today);
      const ids = new Set(todays.map((o) => o.id));
      const items = (await store.list('order_items', {})).filter((i) => ids.has(i.order_id));
      const byDish = new Map();
      for (const it of items) {
        const rec = byDish.get(it.menu_item_id) || { menu_item_id: it.menu_item_id, quantity: 0, orders: new Set() };
        rec.quantity += it.quantity || 1;
        rec.orders.add(it.order_id);
        byDish.set(it.menu_item_id, rec);
      }
      const out = [];
      for (const rec of byDish.values()) {
        const mi = await store.getById('menu_items', rec.menu_item_id);
        out.push({
          menu_item_id: rec.menu_item_id, name: mi ? mi.name : '(removed item)',
          station: mi ? mi.station : 'kitchen', quantity: rec.quantity, orders: rec.orders.size,
        });
      }
      out.sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name));
      return json(200, { date: today, timezone, total_items: out.reduce((a, r) => a + r.quantity, 0), items: out });
    }
    // Phase 3 (RD-162): the LIVE DIGEST — one cheap fingerprint of
    // everything the floor, server, and kitchen screens show, so a
    // device polls THIS (a hash and counts, no resident data) and
    // refetches its full view only when the fingerprint changes.
    if (path === '/live/digest' && method === 'GET') {
      const { timezone } = facilityTime.effective(await settings());
      const today = facilityTime.zonedParts(new Date(), timezone).dateStr;
      const [allOrders, allItems, tables, menu] = await Promise.all([
        store.list('orders', {}), store.list('order_items', {}),
        store.list('dining_tables', {}), store.list('menu_items', {}),
      ]);
      const todays = allOrders.filter((o) => facilityTime.zonedParts(new Date(o.sent_at), timezone).dateStr === today);
      const orderIds = new Set(todays.map((o) => o.id));
      const parts = [];
      for (const o of todays) parts.push(`o:${o.id}:${o.status}:${(o.status_history || []).length}`);
      for (const i of allItems) {
        if (orderIds.has(i.order_id)) parts.push(`i:${i.id}:${i.menu_item_id}:${i.quantity}:${i.course_status}:${i.substituted_from_item_id || ''}:${i.diet_alert || ''}`);
      }
      for (const tb of tables) parts.push(`t:${tb.id}:${tb.label}:${tb.venue || ''}:${tb.pos_x}:${tb.pos_y}`);
      for (const m of menu) parts.push(`m:${m.id}:${m.is_86d ? 1 : 0}:${m.available === false ? 0 : 1}`);
      return json(200, {
        digest: fnv1a(parts.join('|')),
        server_time: new Date().toISOString(),
        open_orders: todays.filter((o) => ['sent', 'preparing', 'ready', 'out_for_delivery'].includes(o.status)).length,
      });
    }

    // ---------- Coursing & split checks (Wave 4) ----------
    if (seg[0] === 'orders' && seg[1] && seg[2] === 'fire-course' && method === 'POST') {
      const denied = requireRole(staff, ['kitchen', 'manager']); if (denied) return denied;
      const order = await store.getById('orders', seg[1]);
      if (!order) return fail(404, 'Order not found.');
      const course = Number.isInteger(body.course) ? body.course : null;
      if (!course || course < 2) return fail(400, 'course must be an integer of 2 or more (course 1 fires on send).');
      const items = await store.list('order_items', { order_id: order.id });
      let fired = 0;
      for (const it of items) {
        if (it.course === course && it.course_status === 'held') {
          await store.update('order_items', it.id, { course_status: 'fired' });
          fired += 1;
        }
      }
      if (fired === 0) return fail(409, `No held items in course ${course} on this order.`);
      await audit(staff, 'course_fire', 'orders', order.id, { course, fired });
      return json(200, await orderBundle(order));
    }
    if (seg[0] === 'orders' && seg[1] && seg[2] === 'checks' && method === 'GET') {
      const denied = requireRole(staff, ['server', 'manager']); if (denied) return denied;
      const order = await store.getById('orders', seg[1]);
      if (!order) return fail(404, 'Order not found.');
      if (staff.role === 'server' && order.server_id !== staff.id) return fail(403, 'This order belongs to another server.');
      const bundle = await orderBundle(order);
      const seats = await store.list('party_seats', { party_id: order.party_id });
      const payments = await store.list('check_payments', { order_id: order.id });
      const checks = orders.splitChecks(order, bundle.items, seats).map((c) => {
        const payment = payments.find((p) => p.check_key === c.check_key) || null;
        return { ...c, status: payment ? payment.status : 'open', payment };
      });
      return json(200, { order_id: order.id, status: order.status, checks });
    }
    if (seg[0] === 'orders' && seg[1] && seg[2] === 'checks' && seg[3] === 'settle' && method === 'POST') {
      const denied = requireRole(staff, ['server', 'manager']); if (denied) return denied;
      const order = await store.getById('orders', seg[1]);
      if (!order) return fail(404, 'Order not found.');
      if (staff.role === 'server' && order.server_id !== staff.id) return fail(403, 'This order belongs to another server.');
      const methods = ['plan', 'card', 'cash', 'room_charge'];
      if (!methods.includes(body.method)) return fail(400, `method must be one of: ${methods.join(', ')}.`);
      const bundle = await orderBundle(order);
      const seats = await store.list('party_seats', { party_id: order.party_id });
      const check = orders.splitChecks(order, bundle.items, seats).find((c) => c.check_key === body.check_key);
      if (!check) return fail(404, 'Check not found on this order.');
      if (check.kind === 'guest' && body.method === 'plan') {
        return fail(400, 'A guest check cannot be charged to a resident meal plan. Use card, cash, or room charge.');
      }
      const existing = await store.findOne('check_payments', { order_id: order.id, check_key: check.check_key });
      if (existing && existing.status === 'settled') return fail(409, 'This check is already settled.');
      const row = existing
        ? await store.update('check_payments', existing.id, { status: 'settled', method: body.method, amount_cents: check.total_cents, settled_by: staff.id, settled_at: new Date().toISOString() })
        : await store.insert('check_payments', {
          order_id: order.id, check_key: check.check_key, label: check.label, kind: check.kind,
          resident_id: check.resident_id, amount_cents: check.total_cents, method: body.method,
          status: 'settled', settled_by: staff.id, settled_at: new Date().toISOString(),
        });
      await audit(staff, 'check_settle', 'orders', order.id, { check_key: check.check_key, method: body.method, amount_cents: check.total_cents });
      return json(200, row);
    }

    // ---------- Meal plans (Wave 2) ----------
    if (path === '/plans' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      return json(200, await store.list('meal_plans', {}));
    }
    if (path === '/plans' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (!body.name || !['credits', 'meals', 'points'].includes(body.plan_type)) {
        return fail(400, 'name and plan_type (credits, meals, or points) are required.');
      }
      if (!['allow', 'block'].includes(body.overage_policy || 'allow')) {
        return fail(400, 'overage_policy must be "allow" or "block".');
      }
      const created = await store.insert('meal_plans', {
        name: body.name, plan_type: body.plan_type,
        period_allowance: Number.isInteger(body.period_allowance) ? body.period_allowance : 0,
        overage_policy: body.overage_policy || 'allow',
        overage_charge_cents: Number.isInteger(body.overage_charge_cents) ? body.overage_charge_cents : 0,
        active: body.active !== false,
      });
      await audit(staff, 'plan_create', 'meal_plans', created.id, created.name);
      return json(201, created);
    }
    if (seg[0] === 'plans' && seg[1] && method === 'PATCH' && seg.length === 2) {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const patch = {};
      for (const k of ['name', 'period_allowance', 'overage_policy', 'overage_charge_cents', 'active']) {
        if (body[k] !== undefined) patch[k] = body[k];
      }
      const updated = await store.update('meal_plans', seg[1], patch);
      if (!updated) return fail(404, 'Meal plan not found.');
      await audit(staff, 'plan_update', 'meal_plans', seg[1], patch);
      return json(200, updated);
    }
    if (path === '/plans/accounts' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const accounts = await store.list('resident_plan_accounts', {});
      const out = [];
      for (const a of accounts) {
        const resident = await store.getById('residents', a.resident_id);
        const plan = await store.getById('meal_plans', a.plan_id);
        out.push({
          ...a,
          resident_name: resident ? `${resident.first_name} ${resident.last_name}` : null,
          apartment_number: resident ? resident.apartment_number : null,
          plan_name: plan ? plan.name : null, plan_type: plan ? plan.plan_type : null,
          balance_display: plan ? plans.formatBalance(a, plan) : null,
        });
      }
      return json(200, out);
    }
    if (path === '/plans/assign' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const resident = await store.getById('residents', body.resident_id || '');
      if (!resident) return fail(400, 'Resident not found.');
      const plan = await store.getById('meal_plans', body.plan_id || '');
      if (!plan) return fail(400, 'Meal plan not found.');
      const existing = await store.findOne('resident_plan_accounts', { resident_id: resident.id });
      const period = body.period_label || new Date().toISOString().slice(0, 7);
      const balance = Number.isInteger(body.balance) ? body.balance : plan.period_allowance;
      const saved = existing
        ? await store.update('resident_plan_accounts', existing.id, { plan_id: plan.id, balance, period_label: period })
        : await store.insert('resident_plan_accounts', { resident_id: resident.id, plan_id: plan.id, balance, period_label: period });
      await audit(staff, 'plan_assign', 'resident_plan_accounts', saved.id, { resident_id: resident.id, plan: plan.name, balance });
      return json(201, saved);
    }
    if (seg[0] === 'plans' && seg[1] === 'accounts' && seg[2] && seg[3] === 'adjust' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const account = await store.findOne('resident_plan_accounts', { resident_id: seg[2] });
      if (!account) return fail(404, 'This resident has no plan account.');
      if (!Number.isInteger(body.amount_units)) return fail(400, 'amount_units (integer, may be negative) is required.');
      const balanceAfter = account.balance + body.amount_units;
      const updated = await store.update('resident_plan_accounts', account.id, { balance: balanceAfter });
      await store.insert('plan_transactions', {
        resident_id: seg[2], account_id: account.id, plan_id: account.plan_id, order_id: null,
        kind: 'adjustment', amount_units: body.amount_units, balance_after: balanceAfter,
        note: body.note || 'Manager adjustment',
      });
      await audit(staff, 'plan_adjust', 'resident_plan_accounts', account.id, { amount_units: body.amount_units });
      return json(200, updated);
    }
    if (path === '/plans/reset-period' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const period = body.period_label || new Date().toISOString().slice(0, 7);
      const accounts = await store.list('resident_plan_accounts', {});
      let reset = 0;
      for (const a of accounts) {
        const plan = await store.getById('meal_plans', a.plan_id);
        if (!plan || plan.active === false) continue;
        await store.update('resident_plan_accounts', a.id, { balance: plan.period_allowance, period_label: period });
        await store.insert('plan_transactions', {
          resident_id: a.resident_id, account_id: a.id, plan_id: a.plan_id, order_id: null,
          kind: 'reset', amount_units: plan.period_allowance, balance_after: plan.period_allowance,
          note: `Period reset to ${period}`,
        });
        reset += 1;
      }
      await audit(staff, 'plan_reset_period', 'meal_plans', null, { period, accounts: reset });
      return json(200, { period_label: period, accounts_reset: reset });
    }
    if (path === '/plans/transactions' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      let rows = await store.list('plan_transactions', {});
      if (url.searchParams.get('resident_id')) rows = rows.filter((r) => r.resident_id === url.searchParams.get('resident_id'));
      if (url.searchParams.get('date')) rows = rows.filter((r) => r.created_at.slice(0, 10) === url.searchParams.get('date'));
      rows.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      return json(200, rows);
    }

    // ---------- Pre-orders (Wave 3) ----------
    async function preorderBundle(pre) {
      const items = await store.list('preorder_items', { preorder_id: pre.id });
      const resident = await store.getById('residents', pre.resident_id);
      const detailed = [];
      for (const it of items) {
        const mi = await store.getById('menu_items', it.menu_item_id);
        detailed.push({ ...it, item_name: mi ? mi.name : '(removed item)', station: mi ? mi.station : 'kitchen' });
      }
      return {
        ...pre,
        resident_name: resident ? `${resident.first_name} ${resident.last_name}` : null,
        apartment_number: resident ? resident.apartment_number : null,
        items: detailed,
      };
    }
    async function evaluatePreorderItems(residentId, rawItems) {
      const resident = await store.getById('residents', residentId);
      if (!resident || resident.active === false) return { error: fail(400, 'Resident not found or inactive.') };
      if (!Array.isArray(rawItems) || rawItems.length === 0) return { error: fail(400, 'Add at least one item.') };
      const seat = { id: 'preorder-seat', seat_number: 1, resident_id: residentId, guest_label: null };
      const entries = [];
      for (const raw of rawItems) {
        const menuItem = await store.getById('menu_items', raw.menu_item_id);
        if (!menuItem) return { error: fail(400, 'A selected menu item no longer exists.') };
        entries.push({ seat_id: seat.id, item: menuItem, raw: { ...raw, seat_id: seat.id } });
      }
      const diet = await store.findOne('resident_dietary', { resident_id: residentId });
      // Phase 2 (RD-148/RD-150): pre-orders run the same three-level
      // assessment as every other path — reds in `blocked`, yellows
      // in `cautions`.
      const assessed = dietary.assessOrder([seat], { [residentId]: diet }, entries, await settings(), { mappings: await iddsiMaps() });
      return {
        seat, entries,
        blocked: assessed.filter((e) => e.level === 'red'),
        cautions: assessed.filter((e) => e.level === 'yellow'),
      };
    }
    if (path === '/preorders' && method === 'POST') {
      const denied = requireRole(staff, ['server', 'manager']); if (denied) return denied;
      if (!body.resident_id || !body.service_date || !body.meal_period) {
        return fail(400, 'resident_id, service_date and meal_period are required.');
      }
      const ev = await evaluatePreorderItems(body.resident_id, body.items || []);
      if (ev.error) return ev.error;
      // Phase 2 (RD-151): a pre-order override needs a manager AND a
      // typed reason, and lands in the permanent override log.
      let overrideBy = null;
      let overrideReason = '';
      if (ev.blocked.length > 0) {
        const resolved = await resolveOverride(body.override || {}, staff);
        if (resolved.failure) return resolved.failure;
        overrideBy = resolved.overrideBy;
        overrideReason = resolved.reason || '';
        if (!overrideBy) {
          return fail(422, 'Dietary hard stop: this pre-order conflicts with the resident dietary record. A manager override is required.', { blocked: ev.blocked, cautions: ev.cautions });
        }
      }
      const pre = await store.insert('preorders', {
        resident_id: body.resident_id, service_date: body.service_date, meal_period: body.meal_period,
        table_id: body.table_id || null, status: 'open', created_by: staff.id,
        reviewed_by: null, review_note: '', released_order_id: null,
      });
      for (const e of ev.entries) {
        await store.insert('preorder_items', {
          preorder_id: pre.id, menu_item_id: e.item.id, quantity: e.raw.quantity || 1,
          modifiers: e.raw.modifiers || '', special_instructions: e.raw.special_instructions || '',
          course: Number.isInteger(e.raw.course) && e.raw.course >= 1 ? e.raw.course : 1,
        });
      }
      if (overrideBy) {
        await audit(overrideBy, 'dietary_override', 'preorders', pre.id, { conflicts: ev.blocked.flatMap((b) => b.conflicts), reason: overrideReason });
        await logOverrides({ entries: ev.blocked, overrideBy, requestedBy: staff, reason: overrideReason, preorderId: pre.id });
      }
      await audit(staff, 'preorder_create', 'preorders', pre.id, { resident_id: body.resident_id, service_date: body.service_date, meal_period: body.meal_period });
      const bundle = await preorderBundle(pre);
      bundle.cautions = ev.cautions;
      return json(201, bundle);
    }
    if (path === '/preorders' && method === 'GET') {
      let rows = await store.list('preorders', {});
      if (url.searchParams.get('status')) rows = rows.filter((r) => r.status === url.searchParams.get('status'));
      if (url.searchParams.get('date')) rows = rows.filter((r) => r.service_date === url.searchParams.get('date'));
      if (staff.role === 'server') rows = rows.filter((r) => r.created_by === staff.id || r.status === 'approved');
      rows.sort((a, b) => new Date(a.service_date) - new Date(b.service_date));
      return json(200, await Promise.all(rows.map(preorderBundle)));
    }
    if (seg[0] === 'preorders' && seg[1] && method === 'PATCH') {
      const pre = await store.getById('preorders', seg[1]);
      if (!pre) return fail(404, 'Pre-order not found.');
      if (staff.role === 'server' && pre.created_by !== staff.id) return fail(403, 'This pre-order belongs to another server.');
      if (!['open', 'needs_adjustment'].includes(pre.status)) {
        return fail(409, `A pre-order that is ${pre.status} cannot be edited.`);
      }
      if (Array.isArray(body.items)) {
        const ev = await evaluatePreorderItems(pre.resident_id, body.items);
        if (ev.error) return ev.error;
        if (ev.blocked.length > 0) {
          const resolved = await resolveOverride(body.override || {}, staff);
          if (resolved.failure) return resolved.failure;
          if (!resolved.overrideBy) return fail(422, 'Dietary hard stop: this pre-order conflicts with the resident dietary record. A manager override is required.', { blocked: ev.blocked, cautions: ev.cautions });
          await audit(resolved.overrideBy, 'dietary_override', 'preorders', pre.id, { conflicts: ev.blocked.flatMap((b) => b.conflicts), reason: resolved.reason });
          await logOverrides({ entries: ev.blocked, overrideBy: resolved.overrideBy, requestedBy: staff, reason: resolved.reason, preorderId: pre.id });
        }
        const old = await store.list('preorder_items', { preorder_id: pre.id });
        for (const o of old) await store.remove('preorder_items', o.id);
        for (const e of ev.entries) {
          await store.insert('preorder_items', {
            preorder_id: pre.id, menu_item_id: e.item.id, quantity: e.raw.quantity || 1,
            modifiers: e.raw.modifiers || '', special_instructions: e.raw.special_instructions || '',
            course: Number.isInteger(e.raw.course) && e.raw.course >= 1 ? e.raw.course : 1,
          });
        }
      }
      const patch = {};
      if (body.service_date) patch.service_date = body.service_date;
      if (body.meal_period) patch.meal_period = body.meal_period;
      if (body.table_id !== undefined) patch.table_id = body.table_id;
      const updated = await store.update('preorders', pre.id, patch);
      await audit(staff, 'preorder_update', 'preorders', pre.id, patch);
      return json(200, await preorderBundle(updated));
    }
    if (seg[0] === 'preorders' && seg[1] && seg[2] === 'submit' && method === 'POST') {
      const pre = await store.getById('preorders', seg[1]);
      if (!pre) return fail(404, 'Pre-order not found.');
      if (staff.role === 'server' && pre.created_by !== staff.id) return fail(403, 'This pre-order belongs to another server.');
      if (!['open', 'needs_adjustment'].includes(pre.status)) return fail(409, `A pre-order that is ${pre.status} cannot be submitted for review.`);
      // Phase 2 (RD-150): submit RE-CHECKS the items against the
      // dietary record as it stands now — a diet may have changed
      // since the pre-order was created, and submit previously
      // trusted the create-time check. Reds refuse the submit unless
      // a manager overrides with a reason (logged, as everywhere).
      const preItems = await store.list('preorder_items', { preorder_id: pre.id });
      const ev = await evaluatePreorderItems(pre.resident_id, preItems.map((i) => ({ menu_item_id: i.menu_item_id })));
      if (ev.error) return ev.error;
      if (ev.blocked.length > 0) {
        const resolved = await resolveOverride(body.override || {}, staff);
        if (resolved.failure) return resolved.failure;
        if (!resolved.overrideBy) {
          return fail(422, 'Dietary hard stop at submit: this pre-order now conflicts with the resident dietary record. A manager override is required.', { blocked: ev.blocked, cautions: ev.cautions });
        }
        await audit(resolved.overrideBy, 'dietary_override', 'preorders', pre.id, { conflicts: ev.blocked.flatMap((b) => b.conflicts), reason: resolved.reason, at_submit: true });
        await logOverrides({ entries: ev.blocked, overrideBy: resolved.overrideBy, requestedBy: staff, reason: resolved.reason, preorderId: pre.id });
      }
      const updated = await store.update('preorders', pre.id, { status: 'pending_review' });
      await audit(staff, 'preorder_submit', 'preorders', pre.id, {});
      const bundle = await preorderBundle(updated);
      bundle.cautions = ev.cautions;
      return json(200, bundle);
    }
    if (seg[0] === 'preorders' && seg[1] && seg[2] === 'review' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const pre = await store.getById('preorders', seg[1]);
      if (!pre) return fail(404, 'Pre-order not found.');
      if (pre.status !== 'pending_review') return fail(409, 'Only a pre-order pending review can be reviewed.');
      const decisions = { approved: 'approved', needs_adjustment: 'needs_adjustment', no_service: 'no_service' };
      const next = decisions[body.decision];
      if (!next) return fail(400, 'decision must be approved, needs_adjustment, or no_service.');
      const updated = await store.update('preorders', pre.id, {
        status: next, reviewed_by: staff.id, review_note: body.note || '',
      });
      await audit(staff, 'preorder_review', 'preorders', pre.id, { decision: next, note: body.note || '' });
      return json(200, await preorderBundle(updated));
    }
    if (seg[0] === 'preorders' && seg[1] && seg[2] === 'no-service' && method === 'POST') {
      const pre = await store.getById('preorders', seg[1]);
      if (!pre) return fail(404, 'Pre-order not found.');
      if (staff.role === 'server' && pre.created_by !== staff.id) return fail(403, 'This pre-order belongs to another server.');
      if (!['open', 'pending_review', 'needs_adjustment'].includes(pre.status)) {
        return fail(409, `A pre-order that is ${pre.status} cannot be marked no-service.`);
      }
      const updated = await store.update('preorders', pre.id, { status: 'no_service', review_note: body.note || pre.review_note || '' });
      await audit(staff, 'preorder_no_service', 'preorders', pre.id, {});
      return json(200, await preorderBundle(updated));
    }
    if (seg[0] === 'preorders' && seg[1] && seg[2] === 'release' && method === 'POST') {
      const denied = requireRole(staff, ['manager', 'server']); if (denied) return denied;
      const pre = await store.getById('preorders', seg[1]);
      if (!pre) return fail(404, 'Pre-order not found.');
      if (pre.status !== 'approved') return fail(409, 'Only an approved pre-order can be released to the kitchen.');
      const tables = await store.list('dining_tables', {});
      const table = (pre.table_id && await store.getById('dining_tables', pre.table_id))
        || tables.find((t) => t.venue !== 'in_room') || tables[0];
      if (!table) return fail(400, 'No dining table exists to release this pre-order to.');
      const party = await store.insert('parties', {
        table_id: table.id, server_id: pre.created_by, meal_period: pre.meal_period, status: 'open',
      });
      const seat = await store.insert('party_seats', {
        party_id: party.id, seat_number: 1, resident_id: pre.resident_id, guest_label: null,
      });
      const preItems = await store.list('preorder_items', { preorder_id: pre.id });
      const built = await buildEntries([seat], preItems.map((i) => ({
        seat_id: seat.id, menu_item_id: i.menu_item_id, quantity: i.quantity,
        modifiers: i.modifiers, special_instructions: i.special_instructions, course: i.course,
      })));
      if (built.error) return built.error;
      // Dietary records may have changed since approval: re-check now.
      const ev = await evaluateSend([seat], built.entries, body.override || {}, { staff });
      if (ev.failure) return ev.failure;
      if (ev.blocked.length > 0 && !ev.overrideBy) {
        return fail(422, 'Hard stop at release: this pre-order now conflicts with the resident dietary record or meal plan. A manager override is required.', { blocked: ev.blocked, cautions: ev.cautions });
      }
      const now = new Date().toISOString();
      const order = await store.insert('orders', {
        party_id: party.id, server_id: pre.created_by, status: 'sent', sent_at: now,
        order_type: 'dine_in', status_history: [{ status: 'sent', by: staff.id, at: now, from_preorder: pre.id }],
      });
      await insertOrderItems(order, built.entries, { ...ev, requestedBy: staff });
      await applyCharges(order.id, ev.charges);
      await store.update('parties', party.id, { status: 'sent' });
      await store.update('preorders', pre.id, { status: 'released', released_order_id: order.id });
      await audit(staff, 'preorder_release', 'preorders', pre.id, { order_id: order.id });
      const bundle = await orderBundle(order);
      bundle.cautions = ev.cautions;
      return json(201, bundle);
    }

    // ---------- Self-ordering (Wave 5) & in-room orders (B-06) ----------
    if (path === '/self-orders' && method === 'POST') {
      const denied = requireRole(staff, ['kiosk', 'server', 'manager']); if (denied) return denied;
      // Wave 7: self-ordering is an optional module, enforced here —
      // when the manager has it off, this channel refuses every order.
      const sNow = await settings();
      if (!features.featureEnabled(sNow, 'self_order_kiosk')) {
        return fail(403, 'Self-ordering is turned off. Please ask a staff member to take your order.');
      }
      // RD-158: the kiosk send is idempotent too — a retry after a
      // dropped connection returns the original order.
      if (body.client_key !== undefined && !validClientKey(body.client_key)) {
        return fail(400, 'client_key must be 8–80 letters, numbers, dashes, or underscores.');
      }
      const clientKey = validClientKey(body.client_key);
      const dupe = await orderForClientKey(clientKey);
      if (dupe) return dedupedBundle(dupe);
      if (!body.resident_id || !body.meal_period) return fail(400, 'resident_id and meal_period are required.');
      const resident = await store.getById('residents', body.resident_id);
      if (!resident || resident.active === false) return fail(400, 'Resident not found or inactive.');
      const mode = body.mode === 'in_room' ? 'in_room' : 'kiosk';
      if (mode === 'in_room' && !features.featureEnabled(sNow, 'in_room_delivery')) {
        return fail(403, 'In-room delivery is turned off. Please ask a staff member for help.');
      }
      const tables = await store.list('dining_tables', {});
      const table = mode === 'in_room'
        ? tables.find((t) => t.venue === 'in_room')
        : ((body.table_id && await store.getById('dining_tables', body.table_id)) || tables.find((t) => t.venue !== 'in_room'));
      if (!table) return fail(400, 'No table is configured for self-ordering.');
      const party = await store.insert('parties', {
        table_id: table.id, server_id: staff.id, meal_period: body.meal_period, status: 'open',
      });
      const seat = await store.insert('party_seats', {
        party_id: party.id, seat_number: 1, resident_id: resident.id, guest_label: null,
      });
      if (!Array.isArray(body.items) || body.items.length === 0) return fail(400, 'Add at least one item before sending.');
      const built = await buildEntries([seat], body.items.map((i) => ({ ...i, seat_id: seat.id })));
      if (built.error) return built.error;
      // Self-ordering NEVER bypasses the dietary hard stop, and there is
      // no override on this channel: a blocked item means the resident is
      // told, in plain words, to ask a staff member for help.
      // Phase 2 (RD-150): cautions (yellow) still proceed on this
      // channel and are recorded on the order items, like everywhere.
      const ev = await evaluateSend([seat], built.entries, {}, { allowOverride: false });
      if (ev.blocked.length > 0) {
        return fail(422, 'Some items cannot be ordered for this resident because of their dietary record or meal plan. Please ask a staff member for help.', { blocked: ev.blocked, cautions: ev.cautions });
      }
      const now = new Date().toISOString();
      let order;
      try {
        order = await store.insert('orders', {
          party_id: party.id, server_id: staff.id, status: 'sent', sent_at: now,
          order_type: mode === 'in_room' ? 'in_room' : 'dine_in', client_key: clientKey,
          status_history: [{ status: 'sent', by: staff.id, at: now, self_order: mode }],
        });
      } catch (e) {
        const winner = await orderForClientKey(clientKey);
        if (winner) return dedupedBundle(winner);
        return fail(500, 'The order could not be saved. Please ask a staff member for help.');
      }
      await insertOrderItems(order, built.entries, { blocked: [], cautions: ev.cautions, overrideBy: null, charges: ev.charges });
      await applyCharges(order.id, ev.charges);
      await store.update('parties', party.id, { status: 'sent' });
      await audit(staff, 'self_order', 'orders', order.id, { resident_id: resident.id, mode });
      const bundle = await orderBundle(order);
      bundle.cautions = ev.cautions;
      return json(201, bundle);
    }

    // ---------- Phase 4: family administration, reservations, events, birthdays ----------
    // Staff side of Phase 4. Family administration lives under
    // /family-admin/* (staff sessions only — a family session never
    // resolves here, and the demo visitor is refused even the GETs
    // by the gate above: family emails are not demo data).
    if (path === '/family-admin/invites' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const resident = body.resident_id ? await store.getById('residents', body.resident_id) : null;
      if (!resident || resident.active === false) return fail(400, 'Choose a resident for this invitation.');
      if (!body.family_name || !String(body.family_name).trim()) return fail(400, 'family_name is required — the family member’s name.');
      if (!auth.isValidEmail(body.email || '')) return fail(400, 'A valid email is required — it becomes the family sign-in.');
      const token = auth.newSessionToken();
      const invite = await store.insert('family_invites', {
        resident_id: resident.id, family_name: String(body.family_name).trim(),
        email: String(body.email).trim().toLowerCase(), token_hash: auth.hashToken(token),
        expires_at: new Date(Date.now() + FAMILY_INVITE_TTL_MS).toISOString(),
        used_at: null, used_family_account_id: null, revoked_at: null, created_by: staff.id,
      });
      await audit(staff, 'family_invite_create', 'family_invites', invite.id, { resident_id: resident.id, email: invite.email });
      // The raw token leaves the server exactly once — in this
      // response, for the manager to share as a link or code. Only
      // its hash is stored; it cannot be shown again.
      return json(201, {
        id: invite.id, resident_id: invite.resident_id, family_name: invite.family_name,
        email: invite.email, expires_at: invite.expires_at,
        invite_token: token, invite_path: `/?invite=${token}`,
      });
    }
    if (path === '/family-admin/invites' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      let rows = await store.list('family_invites', {});
      if (url.searchParams.get('resident_id')) rows = rows.filter((r) => r.resident_id === url.searchParams.get('resident_id'));
      rows.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      const out = [];
      for (const r of rows) {
        const resident = await store.getById('residents', r.resident_id);
        const { token_hash, ...rest } = r;
        out.push({
          ...rest, token_hash: undefined,
          resident_name: resident ? `${resident.first_name} ${resident.last_name}` : null,
          status: r.revoked_at ? 'revoked' : r.used_at ? 'used' : new Date(r.expires_at) < new Date() ? 'expired' : 'pending',
        });
      }
      return json(200, out);
    }
    if (seg[0] === 'family-admin' && seg[1] === 'invites' && seg[2] && seg[3] === 'revoke' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const invite = await store.getById('family_invites', seg[2]);
      if (!invite) return fail(404, 'Invitation not found.');
      if (invite.used_at) return fail(409, 'This invitation was already used to create an account. Deactivate the account instead.');
      const updated = await store.update('family_invites', invite.id, { revoked_at: new Date().toISOString() });
      await audit(staff, 'family_invite_revoke', 'family_invites', invite.id, {});
      const { token_hash, ...rest } = updated;
      return json(200, { ...rest, token_hash: undefined, status: 'revoked' });
    }
    if (path === '/family-admin/accounts' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const accounts = (await store.list('family_accounts', {}))
        .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
      const out = [];
      for (const a of accounts) {
        const consent = await activeConsent(a);
        const consentResident = consent ? await store.getById('residents', consent.resident_id) : null;
        const invite = a.invite_id ? await store.getById('family_invites', a.invite_id) : null;
        const inviteResident = invite ? await store.getById('residents', invite.resident_id) : null;
        out.push({
          id: a.id, full_name: a.full_name, email: a.email, active: a.active !== false,
          created_at: a.created_at,
          invited_for: inviteResident ? { resident_id: inviteResident.id, name: `${inviteResident.first_name} ${inviteResident.last_name}` } : null,
          consent: consent ? {
            id: consent.id, resident_id: consent.resident_id,
            resident_name: consentResident ? `${consentResident.first_name} ${consentResident.last_name}` : null,
            scope: consent.scope, notes: consent.notes || '', granted_at: consent.created_at,
          } : null,
        });
      }
      return json(200, out);
    }
    if (seg[0] === 'family-admin' && seg[1] === 'accounts' && seg[2] && seg[3] === 'deactivate' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const account = await store.getById('family_accounts', seg[2]);
      if (!account) return fail(404, 'Family account not found.');
      await store.update('family_accounts', account.id, { active: false });
      // Deactivation cuts access immediately: every live family
      // session for the account is revoked in the same request.
      for (const s of await store.list('family_sessions', { family_account_id: account.id })) {
        if (!s.revoked_at) await store.update('family_sessions', s.id, { revoked_at: new Date().toISOString() });
      }
      await audit(staff, 'family_account_deactivate', 'family_accounts', account.id, {});
      return json(200, { id: account.id, active: false });
    }
    if (path === '/family-admin/consents' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const account = body.family_account_id ? await store.getById('family_accounts', body.family_account_id) : null;
      if (!account) return fail(400, 'Choose the family account for this consent.');
      const resident = body.resident_id ? await store.getById('residents', body.resident_id) : null;
      if (!resident || resident.active === false) return fail(400, 'Choose a resident for this consent.');
      if (await activeConsent(account)) {
        return fail(409, 'This family account already has an active consent. Revoke it before recording a different one.');
      }
      const consent = await store.insert('family_consents', {
        family_account_id: account.id, resident_id: resident.id,
        scope: String(body.scope || 'menus, guest meals, preferences, reservations').slice(0, 300),
        notes: String(body.notes || '').slice(0, 1000),
        granted_by: staff.id, revoked_at: null, revoked_by: null,
      });
      await audit(staff, 'family_consent_grant', 'family_consents', consent.id, { family_account_id: account.id, resident_id: resident.id });
      return json(201, consent);
    }
    if (seg[0] === 'family-admin' && seg[1] === 'consents' && seg[2] && seg[3] === 'revoke' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const consent = await store.getById('family_consents', seg[2]);
      if (!consent) return fail(404, 'Consent not found.');
      if (consent.revoked_at) return fail(409, 'This consent is already revoked.');
      const updated = await store.update('family_consents', consent.id, {
        revoked_at: new Date().toISOString(), revoked_by: staff.id,
      });
      await audit(staff, 'family_consent_revoke', 'family_consents', consent.id, { family_account_id: consent.family_account_id, resident_id: consent.resident_id });
      return json(200, updated);
    }
    if (path === '/family-admin/preferences' && method === 'GET') {
      const denied = requireRole(staff, ['manager', 'server']); if (denied) return denied;
      let rows = await store.list('family_preferences', {});
      if (url.searchParams.get('status')) rows = rows.filter((r) => r.status === url.searchParams.get('status'));
      if (url.searchParams.get('resident_id')) rows = rows.filter((r) => r.resident_id === url.searchParams.get('resident_id'));
      rows.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
      return json(200, await Promise.all(rows.map(preferenceBundle)));
    }
    if (seg[0] === 'family-admin' && seg[1] === 'preferences' && seg[2] && seg[3] === 'review' && method === 'POST') {
      const denied = requireRole(staff, ['manager', 'server']); if (denied) return denied;
      const pref = await store.getById('family_preferences', seg[2]);
      if (!pref) return fail(404, 'Preference not found.');
      if (pref.status !== 'pending') return fail(409, `This preference was already ${pref.status}.`);
      if (!['approved', 'declined'].includes(body.decision)) return fail(400, 'decision must be approved or declined.');
      const now = new Date().toISOString();
      const updated = await store.update('family_preferences', pref.id, {
        status: body.decision, reviewed_by: staff.id,
        review_note: String(body.note || '').slice(0, 500), reviewed_at: now,
      });
      if (body.decision === 'approved') {
        // Approval is the ONLY door from family input into the
        // resident record, and it opens onto preference_notes (and
        // favorites for a dish "like") — never resident_dietary.
        const resident = await store.getById('residents', pref.resident_id);
        if (resident) {
          const dish = pref.menu_item_id ? await store.getById('menu_items', pref.menu_item_id) : null;
          const line = `[Family preference, approved ${now.slice(0, 10)}] ${pref.text}${dish ? ` (${dish.name})` : ''}`;
          const notes = [resident.preference_notes, line].filter((x) => x && String(x).trim()).join('\n');
          await store.update('residents', resident.id, { preference_notes: notes });
          if (pref.kind === 'like' && pref.menu_item_id) {
            const existing = await store.findOne('resident_favorites', { resident_id: resident.id, menu_item_id: pref.menu_item_id });
            if (!existing) {
              await store.insert('resident_favorites', {
                resident_id: resident.id, menu_item_id: pref.menu_item_id, source: 'family', sort_order: 99,
              });
            }
          }
        }
      }
      await audit(staff, 'family_preference_review', 'family_preferences', pref.id, { decision: body.decision, resident_id: pref.resident_id });
      return json(200, await preferenceBundle(updated));
    }
    if (path === '/family-admin/guest-meals' && method === 'GET') {
      const denied = requireRole(staff, ['manager', 'server']); if (denied) return denied;
      let rows = await store.list('family_guest_meals', {});
      if (url.searchParams.get('status')) rows = rows.filter((r) => r.status === url.searchParams.get('status'));
      rows.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
      return json(200, await Promise.all(rows.map(guestMealBundle)));
    }
    if (seg[0] === 'family-admin' && seg[1] === 'guest-meals' && seg[2] && seg[3] === 'review' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const gm = await store.getById('family_guest_meals', seg[2]);
      if (!gm) return fail(404, 'Guest-meal booking not found.');
      if (gm.status !== 'pending_review') return fail(409, `This booking was already ${gm.status}.`);
      if (!['approved', 'declined'].includes(body.decision)) return fail(400, 'decision must be approved or declined.');
      const updated = await store.update('family_guest_meals', gm.id, {
        status: body.decision, reviewed_by: staff.id,
        review_note: String(body.note || '').slice(0, 500), reviewed_at: new Date().toISOString(),
      });
      await audit(staff, 'family_guest_meal_review', 'family_guest_meals', gm.id, { decision: body.decision, resident_id: gm.resident_id });
      return json(200, await guestMealBundle(updated));
    }
    if (seg[0] === 'family-admin' && seg[1] === 'guest-meals' && seg[2] && seg[3] === 'release' && method === 'POST') {
      const denied = requireRole(staff, ['manager', 'server']); if (denied) return denied;
      const gm = await store.getById('family_guest_meals', seg[2]);
      if (!gm) return fail(404, 'Guest-meal booking not found.');
      if (gm.status !== 'approved') return fail(409, 'Only an approved guest-meal booking can be released to the kitchen.');
      const resident = await store.getById('residents', gm.resident_id);
      if (!resident || resident.active === false) return fail(400, 'Resident not found or inactive.');
      const tables = await store.list('dining_tables', {});
      const table = (gm.table_id && await store.getById('dining_tables', gm.table_id))
        || (resident.usual_table_id && await store.getById('dining_tables', resident.usual_table_id))
        || tables.find((t) => t.venue !== 'in_room') || tables[0];
      if (!table) return fail(400, 'No dining table exists to release this booking to.');
      // The standard order machinery, exactly as a pre-order
      // release builds it: the resident's seat carries the
      // resident's dishes (full safety + plan evaluation), the
      // guests' dishes ride a labeled guest seat (never the
      // resident's record, never the resident's plan).
      const party = await store.insert('parties', {
        table_id: table.id, server_id: staff.id, meal_period: gm.meal_period, status: 'open',
      });
      const seats = [];
      let seatNumber = 0;
      let residentSeat = null;
      let guestSeat = null;
      if ((gm.resident_items || []).length) {
        residentSeat = await store.insert('party_seats', {
          party_id: party.id, seat_number: ++seatNumber, resident_id: resident.id, guest_label: null,
        });
        seats.push(residentSeat);
      }
      if ((gm.guest_items || []).length) {
        guestSeat = await store.insert('party_seats', {
          party_id: party.id, seat_number: ++seatNumber, resident_id: null,
          guest_label: gm.guest_name || 'Guest',
        });
        seats.push(guestSeat);
      }
      if (!seats.length) return fail(400, 'This booking has no dishes to release.');
      const rawItems = [
        ...(residentSeat ? (gm.resident_items || []).map((i) => ({ seat_id: residentSeat.id, menu_item_id: i.menu_item_id, quantity: i.quantity || 1 })) : []),
        ...(guestSeat ? (gm.guest_items || []).map((i) => ({ seat_id: guestSeat.id, menu_item_id: i.menu_item_id, quantity: i.quantity || 1 })) : []),
      ];
      const built = await buildEntries(seats, rawItems);
      if (built.error) return built.error;
      // Diets may have changed since the booking: re-check now, in
      // full. A red refuses unless a manager overrides with a
      // reason — the same rule as every other release path.
      const ev = await evaluateSend(seats, built.entries, body.override || {}, { staff });
      if (ev.failure) return ev.failure;
      if (ev.blocked.length > 0 && !ev.overrideBy) {
        return fail(422, 'Hard stop at release: this booking now conflicts with the resident dietary record or meal plan. A manager override is required.', { blocked: ev.blocked, cautions: ev.cautions });
      }
      const now = new Date().toISOString();
      const order = await store.insert('orders', {
        party_id: party.id, server_id: staff.id, status: 'sent', sent_at: now,
        order_type: 'dine_in', status_history: [{ status: 'sent', by: staff.id, at: now, from_guest_meal: gm.id }],
      });
      await insertOrderItems(order, built.entries, { ...ev, requestedBy: staff });
      await applyCharges(order.id, ev.charges);
      if (ev.overrideBy) {
        await audit(ev.overrideBy, 'dietary_override', 'orders', order.id, { conflicts: ev.blocked.flatMap((b) => b.conflicts || []), reason: ev.overrideReason, from_guest_meal: gm.id });
        await logOverrides({ entries: ev.blocked, overrideBy: ev.overrideBy, requestedBy: staff, reason: ev.overrideReason, orderId: order.id });
      }
      await store.update('parties', party.id, { status: 'sent' });
      await store.update('family_guest_meals', gm.id, { status: 'released', released_order_id: order.id });
      await audit(staff, 'family_guest_meal_release', 'family_guest_meals', gm.id, { order_id: order.id });
      const bundle = await orderBundle(order);
      bundle.cautions = ev.cautions;
      return json(201, bundle);
    }
    if (path === '/reservations' && method === 'POST') {
      const denied = requireRole(staff, ['manager', 'server']); if (denied) return denied;
      if (!body.resident_id) return fail(400, 'resident_id is required.');
      const built = await buildReservation({
        resident_id: body.resident_id, table_id: body.table_id, service_date: body.service_date,
        meal_period: body.meal_period, party_size: body.party_size, guest_count: body.guest_count,
        guest_name: body.guest_name, note: body.note, booked_by_staff_id: staff.id, booked_by_family_id: null,
      });
      if (built.error) return built.error;
      await audit(staff, 'reservation_create', 'reservations', built.row.id, { resident_id: built.row.resident_id, service_date: built.row.service_date, meal_period: built.row.meal_period });
      return json(201, built.view);
    }
    if (path === '/reservations' && method === 'GET') {
      const sRow = await loginSettings();
      const date = url.searchParams.get('date') || facilityTime.zonedParts(new Date(), sRow.timezone).dateStr;
      let rows = await store.list('reservations', { service_date: date });
      if (url.searchParams.get('resident_id')) rows = rows.filter((r) => r.resident_id === url.searchParams.get('resident_id'));
      if (url.searchParams.get('status')) rows = rows.filter((r) => r.status === url.searchParams.get('status'));
      const periodOrder = { breakfast: 0, lunch: 1, dinner: 2 };
      rows.sort((a, b) => (periodOrder[a.meal_period] ?? 9) - (periodOrder[b.meal_period] ?? 9));
      const out = await Promise.all(rows.map(async (r) => reservationView(await withReservationNames(r))));
      return json(200, { date, reservations: out });
    }
    if (seg[0] === 'reservations' && seg[1] && seg[2] === 'cancel' && method === 'POST') {
      const denied = requireRole(staff, ['manager', 'server']); if (denied) return denied;
      const r = await store.getById('reservations', seg[1]);
      if (!r) return fail(404, 'Reservation not found.');
      if (r.status !== 'booked') return fail(409, `A reservation that is ${r.status} cannot be cancelled.`);
      const updated = await store.update('reservations', r.id, { status: 'cancelled' });
      await audit(staff, 'reservation_cancel', 'reservations', r.id, {});
      return json(200, reservationView(await withReservationNames(updated)));
    }
    if (path === '/events' && method === 'GET') {
      const sRow = await loginSettings();
      const todayLocal = facilityTime.zonedParts(new Date(), sRow.timezone).dateStr;
      let rows = await store.list('facility_events', {});
      if (url.searchParams.get('date')) {
        rows = rows.filter((e) => e.event_date === url.searchParams.get('date'));
      } else {
        const daysRaw = Number(url.searchParams.get('days') || 30);
        const days = Number.isInteger(daysRaw) && daysRaw >= 0 && daysRaw <= 366 ? daysRaw : 30;
        const end = new Date(`${todayLocal}T12:00:00Z`);
        end.setUTCDate(end.getUTCDate() + days);
        const endStr = end.toISOString().slice(0, 10);
        rows = rows.filter((e) => e.event_date >= todayLocal && e.event_date <= endStr);
      }
      rows.sort((a, b) => String(a.event_date).localeCompare(String(b.event_date)));
      return json(200, rows.map((e) => ({
        id: e.id, title: e.title, date: e.event_date, meal_period: e.meal_period || null,
        note: e.note || '', venue: e.venue || '', created_at: e.created_at,
      })));
    }
    if (path === '/events' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (!body.title || !String(body.title).trim()) return fail(400, 'title is required.');
      if (!body.event_date || !cycles.isValidDateString(body.event_date)) return fail(400, 'event_date must be a date (YYYY-MM-DD).');
      if (body.meal_period !== undefined && body.meal_period !== null && body.meal_period !== ''
        && !facilityTime.PERIODS.includes(body.meal_period)) {
        return fail(400, 'meal_period must be breakfast, lunch, dinner, or empty for an all-day event.');
      }
      const created = await store.insert('facility_events', {
        title: String(body.title).trim().slice(0, 120), event_date: body.event_date,
        meal_period: body.meal_period || null, note: String(body.note || '').slice(0, 500),
        venue: String(body.venue || '').slice(0, 80), created_by: staff.id,
      });
      await audit(staff, 'event_create', 'facility_events', created.id, { title: created.title, event_date: created.event_date });
      return json(201, {
        id: created.id, title: created.title, date: created.event_date,
        meal_period: created.meal_period || null, note: created.note || '', venue: created.venue || '',
      });
    }
    if (seg[0] === 'events' && seg[1] && method === 'DELETE') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const ev = await store.getById('facility_events', seg[1]);
      if (!ev) return fail(404, 'Event not found.');
      await store.remove('facility_events', ev.id);
      await audit(staff, 'event_delete', 'facility_events', ev.id, { title: ev.title });
      return json(200, { ok: true });
    }
    if (path === '/residents/birthdays/upcoming' && method === 'GET') {
      const daysRaw = Number(url.searchParams.get('days') || 30);
      const days = Number.isInteger(daysRaw) && daysRaw >= 1 && daysRaw <= 90 ? daysRaw : 30;
      const sRow = await loginSettings();
      const residents = (await store.list('residents', {})).filter((r) => r.active !== false);
      return json(200, {
        timezone: sRow.timezone, days,
        birthdays: facilityTime.upcomingBirthdays(residents, sRow, new Date(), days),
      });
    }

    // ---------- Handover notes (B-09) ----------
    if (path === '/handover' && method === 'GET') {
      const date = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
      const rows = (await store.list('handover_notes', { service_date: date }))
        .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
      const out = [];
      for (const r of rows) {
        const author = await store.getById('staff_accounts', r.author_id);
        out.push({ ...r, author_name: author ? author.full_name : null });
      }
      return json(200, out);
    }
    if (path === '/handover' && method === 'POST') {
      const denied = requireRole(staff, ['server', 'kitchen', 'manager']); if (denied) return denied;
      if (!body.note || !String(body.note).trim()) return fail(400, 'note is required.');
      const created = await store.insert('handover_notes', {
        author_id: staff.id,
        service_date: body.service_date || new Date().toISOString().slice(0, 10),
        meal_period: body.meal_period || null,
        note: String(body.note).trim(),
      });
      return json(201, { ...created, author_name: staff.full_name });
    }

    // ---------- Integrations (Wave 6, honest interface layer) ----------
    if (path === '/integrations' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      return json(200, {
        integrations: [
          {
            id: 'billing_export', name: 'Billing / accounting export', status: 'available',
            detail: 'CSV export of orders and charges from manager reports (GET /reports/export.csv). The facility imports the file into its own accounting system.',
          },
          {
            id: 'ehr_adt', name: 'EHR / ADT integration', status: 'not_connected',
            detail: 'Not connected. An EHR/ADT interface (for example with a system such as PointClickCare) requires a real facility partner, that partner\'s interface credentials and data agreement, and its own compliance review before any resident record moves. ResiDine does not simulate or fake this connection.',
          },
        ],
      });
    }
    if (path === '/reports/export.csv' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const date = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
      const escCsv = (v) => {
        const s = String(v == null ? '' : v);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const header = ['date', 'order_id', 'order_status', 'order_type', 'meal_period', 'venue', 'table', 'server', 'check_key', 'check_label', 'resident', 'apartment', 'item', 'quantity', 'price_cents', 'line_total_cents', 'plan_charge_units', 'check_status', 'payment_method'];
      const lines = [header.join(',')];
      const dayOrders = (await store.list('orders', {})).filter((o) => o.sent_at.slice(0, 10) === date);
      for (const o of dayOrders) {
        const bundle = await orderBundle(o);
        const seats = await store.list('party_seats', { party_id: o.party_id });
        const payments = await store.list('check_payments', { order_id: o.id });
        const checks = orders.splitChecks(o, bundle.items, seats);
        const checkByItem = new Map();
        for (const c of checks) for (const it of c.items) checkByItem.set(it.id, c);
        for (const it of bundle.items) {
          const check = checkByItem.get(it.id);
          const payment = check ? payments.find((p) => p.check_key === check.check_key) : null;
          lines.push([
            date, o.id, o.status, bundle.order_type, bundle.meal_period || '', bundle.venue || '',
            bundle.table_label || '', bundle.server_name || '',
            check ? check.check_key : '', check ? check.label : '',
            it.resident_name || '', it.resident_apartment || '', it.item_name, it.quantity || 1,
            it.price_cents || 0, (it.price_cents || 0) * (it.quantity || 1), it.plan_charge_units || 0,
            payment ? payment.status : 'open', payment ? payment.method : '',
          ].map(escCsv).join(','));
        }
      }
      return {
        status: 200, body: lines.join('\n'),
        headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="residine-export-${date}.csv"` },
      };
    }

    // ---------- Manager dashboard (Wave 7) ----------
    // Home tiles for the manager view, computed from today's real rows
    // only: orders by status, covers served (distinct seats with items
    // on orders that reached served/delivered), average send-to-ready,
    // and open alerts (dietary overrides today, currently locked staff
    // accounts, residents with no order yet today). Nothing is estimated.
    if (path === '/reports/dashboard' && method === 'GET') {
      // Wave 15: the demo visitor reads the dashboard too — it is a
      // read-only aggregate, and the demo's Manager Home renders it.
      const denied = requireRole(staff, ['manager', 'demo']); if (denied) return denied;
      const date = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
      const dayOrders = (await store.list('orders', {})).filter((o) => o.sent_at.slice(0, 10) === date);
      const byStatus = {};
      for (const o of dayOrders) byStatus[o.status] = (byStatus[o.status] || 0) + 1;
      let coversServed = 0;
      let prepTotal = 0; let prepCount = 0;
      const servedResidentIds = new Set();
      // Wave 11: the day's items and seats are fetched once and
      // grouped in memory, instead of two store calls per order.
      const itemsByOrder = new Map();
      for (const it of await store.list('order_items', {})) {
        const arr = itemsByOrder.get(it.order_id);
        if (arr) arr.push(it); else itemsByOrder.set(it.order_id, [it]);
      }
      const seatsByParty = new Map();
      for (const s of await store.list('party_seats', {})) {
        const arr = seatsByParty.get(s.party_id);
        if (arr) arr.push(s); else seatsByParty.set(s.party_id, [s]);
      }
      for (const o of dayOrders) {
        const items = itemsByOrder.get(o.id) || [];
        if (o.status === 'served' || o.status === 'delivered') {
          coversServed += new Set(items.map((i) => i.seat_id)).size;
        }
        if (o.status !== 'cancelled') {
          const seats = seatsByParty.get(o.party_id) || [];
          for (const it of items) {
            const seat = seats.find((s) => s.id === it.seat_id);
            if (seat && seat.resident_id) servedResidentIds.add(seat.resident_id);
          }
        }
        const ready = (o.status_history || []).find((h) => h.status === 'ready');
        if (ready) { prepTotal += (new Date(ready.at) - new Date(o.sent_at)) / 60000; prepCount += 1; }
      }
      const auditRows = await store.list('audit_log', {});
      const overridesToday = auditRows.filter((a) => a.action === 'dietary_override' && a.created_at.slice(0, 10) === date).length;
      const staffRows = await store.list('staff_accounts', {});
      const lockedAccounts = staffRows.filter((a) => auth.isLocked(a)).map((a) => ({ id: a.id, full_name: a.full_name, login_name: a.login_name }));
      const residents = (await store.list('residents', {})).filter((r) => r.active !== false);
      const noOrderYet = residents
        .filter((r) => !servedResidentIds.has(r.id))
        .map((r) => ({ id: r.id, name: `${r.first_name} ${r.last_name}`, apartment_number: r.apartment_number }));
      return json(200, {
        date,
        total_orders: dayOrders.length,
        by_status: byStatus,
        open_tickets: (byStatus.sent || 0) + (byStatus.preparing || 0) + (byStatus.ready || 0),
        covers_served: coversServed,
        avg_send_to_ready_minutes: prepCount ? Math.round((prepTotal / prepCount) * 10) / 10 : null,
        alerts: {
          dietary_overrides_today: overridesToday,
          locked_accounts: lockedAccounts,
          residents_without_order_today: noOrderYet,
        },
      });
    }

    // ---------- Reports (manager) ----------
    if (path === '/reports/summary' && method === 'GET') {
      // Wave 15: read-only report — the demo visitor may read it.
      const denied = requireRole(staff, ['manager', 'demo']); if (denied) return denied;
      const date = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
      const period = url.searchParams.get('meal_period') || null;
      const allOrders = (await store.list('orders', {})).filter((o) => o.sent_at.slice(0, 10) === date);
      const byPeriod = {}; const byServer = {}; const byResident = {};
      let prepTotal = 0; let prepCount = 0;
      for (const o of allOrders) {
        const party = await store.getById('parties', o.party_id);
        const p = party ? party.meal_period : 'unknown';
        byPeriod[p] = (byPeriod[p] || 0) + 1;
        const server = await store.getById('staff_accounts', o.server_id);
        const sName = server ? server.full_name : o.server_id;
        byServer[sName] = (byServer[sName] || 0) + 1;
        const items = await store.list('order_items', { order_id: o.id });
        const seats = party ? await store.list('party_seats', { party_id: party.id }) : [];
        for (const it of items) {
          const seat = seats.find((s) => s.id === it.seat_id);
          if (seat && seat.resident_id) {
            const r = await store.getById('residents', seat.resident_id);
            const rName = r ? `${r.first_name} ${r.last_name} (Apt ${r.apartment_number})` : seat.resident_id;
            byResident[rName] = (byResident[rName] || 0) + (it.quantity || 1);
          }
        }
        const ready = (o.status_history || []).find((h) => h.status === 'ready');
        if (ready) { prepTotal += (new Date(ready.at) - new Date(o.sent_at)) / 60000; prepCount += 1; }
      }
      const auditRows = await store.list('audit_log', {});
      // Phase 2 (RD-151): the demo visitor reads this summary but
      // never sees override details — the permanent override log is
      // manager-only (GET /reports/overrides below enforces it too).
      const overrides = staff.role === 'demo' ? [] : auditRows
        .filter((a) => a.action === 'dietary_override' && a.created_at.slice(0, 10) === date)
        .map((a) => ({ at: a.created_at, by: a.actor_staff_id, detail: a.detail }));
      // Missed-meal alert: active residents with no order in the period.
      // Phase 1 (RD-140): a meal counts as missed only after that
      // meal's cutoff in the facility's time zone — before the cutoff
      // the check is simply not due, and the response says so instead
      // of flagging everyone who has not ordered yet.
      let missedMeals = null;
      let missedMealCheck = null;
      if (period) {
        const s = await settings();
        const ms = facilityTime.mealState(s, period);
        missedMealCheck = { period, state: ms.state, cutoff: ms.cutoff, timezone: ms.timezone, cutoff_passed: ms.state === 'missed' };
        if (ms.state === 'missed') {
          const servedResidentIds = new Set();
          for (const o of allOrders) {
            if (o.status === 'cancelled') continue;
            const party = await store.getById('parties', o.party_id);
            if (!party || party.meal_period !== period) continue;
            const seats = await store.list('party_seats', { party_id: party.id });
            for (const s2 of seats) if (s2.resident_id) servedResidentIds.add(s2.resident_id);
          }
          const residents = (await store.list('residents', {})).filter((r) => r.active !== false);
          missedMeals = residents
            .filter((r) => !servedResidentIds.has(r.id))
            .map((r) => ({ id: r.id, name: `${r.first_name} ${r.last_name}`, apartment_number: r.apartment_number }));
        } else {
          missedMeals = [];
        }
      }
      return json(200, {
        date, total_orders: allOrders.length,
        by_meal_period: byPeriod, by_server: byServer, by_resident: byResident,
        avg_send_to_ready_minutes: prepCount ? Math.round((prepTotal / prepCount) * 10) / 10 : null,
        dietary_overrides: overrides, missed_meals: missedMeals, missed_meal_check: missedMealCheck,
      });
    }
    // Phase 2 (RD-151): the PERMANENT manager-override log —
    // manager-only. There is deliberately no POST/PATCH/DELETE for
    // this table anywhere in the API: the log cannot be edited or
    // deleted through the app.
    if (path === '/reports/overrides' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      let rows = await store.list('dietary_overrides', {});
      if (url.searchParams.get('date')) rows = rows.filter((r) => String(r.created_at).slice(0, 10) === url.searchParams.get('date'));
      rows.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      const out = [];
      for (const r of rows) {
        const by = await store.getById('staff_accounts', r.override_by);
        const req = r.requested_by ? await store.getById('staff_accounts', r.requested_by) : null;
        out.push({ ...r, override_by_name: by ? by.full_name : null, requested_by_name: req ? req.full_name : null });
      }
      return json(200, out);
    }
    if (path === '/audit' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const rows = await store.list('audit_log', {});
      return json(200, rows.sort((a, b) => new Date(b.created_at) - new Date(a.created_at)));
    }

    // ---------- Getting started (Wave 9, manager) ----------
    // The checklist on the manager Home. Every step is computed from
    // real rows; demo records do NOT count toward the real steps, so a
    // facility exploring with demo data still sees what it has left to
    // set up for itself.
    if (path === '/manager/getting-started' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const demoIds = await demoIdSet();
      const real = (rows) => rows.filter((r) => !demoIds.has(r.id));
      const residents = real(await store.list('residents', {})).filter((r) => r.active !== false);
      const menu = real(await store.list('menu_items', {}));
      const tables = real(await store.list('dining_tables', {}));
      const staffRows = real(await store.list('staff_accounts', {})).filter((a) => a.active !== false);
      const serviceStaff = staffRows.filter((a) => ['server', 'kitchen', 'kiosk'].includes(a.role)).length;
      const orderCount = (await store.list('orders', {})).length;
      const steps = [
        { id: 'residents', label: 'Add your first residents', done: residents.length > 0, count: residents.length, hint: 'Residents tab — name, apartment, and dietary record for each person.' },
        { id: 'menu', label: 'Build the menu', done: menu.length > 0, count: menu.length, hint: 'Menu tab — dishes by meal period, with allergen tags and prices.' },
        { id: 'tables', label: 'Set up tables', done: tables.length > 0, count: tables.length, hint: 'Settings — add the dining-room tables servers start parties on, with seats, venue, and shape.' },
        { id: 'staff', label: 'Create staff accounts', done: serviceStaff > 0, count: serviceStaff, hint: 'Staff & roster — a personal login for every server and kitchen team member.' },
        { id: 'first_order', label: 'Take the first order', done: orderCount > 0, count: orderCount, hint: 'Start a table from the server home, add dishes seat by seat, and send it to the kitchen.' },
      ];
      return json(200, {
        steps,
        done_count: steps.filter((s) => s.done).length,
        all_done: steps.every((s) => s.done),
        demo_data_present: await demoRecordsPresent(),
      });
    }

    // ---------- Demo data (Wave 9, manager) ----------
    // One-click load of the fictional seed dataset into a live store
    // (every record flagged via the demo_loads manifest), and a
    // one-click removal that purges exactly those records and nothing
    // else. Ids are remapped on load (a real database assigns its
    // own), so the manifest stores the NEW ids; removal deletes by
    // manifest, child rows first.
    if (path === '/demo-data' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const load = await latestDemoLoad();
      if (!load) return json(200, { loaded: false, counts: {} });
      const manifest = load.manifest || {};
      const counts = {};
      for (const [table, ids] of Object.entries(manifest)) {
        const rows = await store.list(table, {});
        counts[table] = rows.filter((r) => (ids || []).includes(r.id)).length;
      }
      return json(200, { loaded: true, loaded_at: load.created_at || null, counts });
    }
    if (path === '/demo-data/load' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (await latestDemoLoad()) return fail(409, 'Demo data is already loaded. Remove it before loading it again.');
      const seed = buildSeed();
      const remap = {}; // table -> Map(seedId -> inserted id)
      const manifest = {};
      const inserted = {};
      const skipped = {};
      const noteSkipped = (table, label) => { (skipped[table] = skipped[table] || []).push(label); };
      async function insertDemo(table, row, fk = {}) {
        const clean = { ...row };
        delete clean.id; delete clean.created_at;
        for (const [field, fromTable] of Object.entries(fk)) {
          const mapped = remap[fromTable] && remap[fromTable].get(row[field]);
          if (!mapped) return null; // dependency was skipped
          clean[field] = mapped;
        }
        const created = await store.insert(table, clean);
        (remap[table] = remap[table] || new Map()).set(row.id, created.id);
        (manifest[table] = manifest[table] || []).push(created.id);
        inserted[table] = (inserted[table] || 0) + 1;
        return created;
      }
      // Staff first. A demo login that collides with a real account is
      // skipped (never overwritten); its roster rows skip with it.
      for (const s of seed.staff_accounts) {
        const dupe = await store.findOne('staff_accounts', { login_name: s.login_name });
        if (dupe) { noteSkipped('staff_accounts', s.login_name); continue; }
        await insertDemo('staff_accounts', s);
      }
      for (const r of seed.residents) await insertDemo('residents', r);
      for (const m of seed.menu_items) await insertDemo('menu_items', m);
      for (const t of seed.dining_tables) await insertDemo('dining_tables', t);
      for (const p of seed.meal_plans) await insertDemo('meal_plans', p);
      for (const d of seed.resident_dietary) await insertDemo('resident_dietary', d, { resident_id: 'residents' });
      for (const f of seed.resident_favorites) await insertDemo('resident_favorites', f, { resident_id: 'residents', menu_item_id: 'menu_items' });
      for (const a of seed.resident_plan_accounts) await insertDemo('resident_plan_accounts', a, { resident_id: 'residents', plan_id: 'meal_plans' });
      for (const sh of seed.shifts) {
        const row = await insertDemo('shifts', sh, { staff_id: 'staff_accounts' });
        if (!row) noteSkipped('shifts', sh.id);
      }
      const loadRow = await store.insert('demo_loads', { manifest, loaded_by: staff.id });
      await audit(staff, 'demo_data_load', 'demo_loads', loadRow.id, inserted);
      return json(201, { loaded: true, inserted, skipped });
    }
    if (path === '/demo-data/remove' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const load = await latestDemoLoad();
      if (!load) return fail(404, 'No demo data is loaded.');
      const manifest = load.manifest || {};
      const removed = {}; const fallback = {}; const failed = {};
      const bump = (obj, table) => { obj[table] = (obj[table] || 0) + 1; };
      // Delete a demo record. Where live history references it (an
      // order placed against a demo menu item, say), the store's
      // foreign keys refuse the delete; the record is then retired
      // (fallback patch) instead of breaking the history — and the
      // report says plainly which path each table took.
      async function purge(table, id, fallbackPatch) {
        const existing = await store.getById(table, id);
        if (!existing) return;
        try {
          await store.remove(table, id);
          bump(removed, table);
        } catch (e) {
          if (fallbackPatch) { await store.update(table, id, fallbackPatch); bump(fallback, table); }
          else bump(failed, table);
        }
      }
      const ids = (t) => manifest[t] || [];
      // Ledger rows written against demo plan accounts while exploring.
      for (const acctId of ids('resident_plan_accounts')) {
        const txns = await store.list('plan_transactions', { account_id: acctId });
        for (const t of txns) await purge('plan_transactions', t.id);
      }
      // Sessions belonging to demo staff accounts.
      for (const staffId of ids('staff_accounts')) {
        const sessions = await store.list('sessions', { staff_id: staffId });
        for (const s of sessions) await purge('sessions', s.id);
      }
      for (const id of ids('shifts')) await purge('shifts', id);
      for (const id of ids('resident_plan_accounts')) await purge('resident_plan_accounts', id);
      for (const id of ids('resident_favorites')) await purge('resident_favorites', id);
      for (const id of ids('resident_dietary')) await purge('resident_dietary', id);
      // Seats that pointed at demo residents keep their order history;
      // the seat becomes a guest seat rather than deleting history.
      for (const residentId of ids('residents')) {
        const seats = await store.list('party_seats', { resident_id: residentId });
        for (const seat of seats) {
          await store.update('party_seats', seat.id, { resident_id: null, guest_label: seat.guest_label || 'Guest' });
        }
      }
      for (const id of ids('residents')) await purge('residents', id, { active: false });
      for (const id of ids('menu_items')) await purge('menu_items', id, { available: false, is_86d: true });
      for (const id of ids('dining_tables')) await purge('dining_tables', id);
      for (const id of ids('meal_plans')) await purge('meal_plans', id, { active: false });
      for (const id of ids('staff_accounts')) await purge('staff_accounts', id, { active: false });
      await store.remove('demo_loads', load.id);
      await audit(staff, 'demo_data_remove', 'demo_loads', load.id, { removed, fallback, failed });
      return json(200, { removed, fallback, failed });
    }

    // ---------- Menu cycles (Wave 9, manager) ----------
    if (path === '/menu-cycles' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (!features.featureEnabled(await settings(), 'menu_cycle_planner')) return fail(403, 'The menu cycle planner is turned off in Features & Plugins.');
      const all = (await store.list('menu_cycles', {}))
        .sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0));
      return json(200, await Promise.all(all.map(cycleBundle)));
    }
    if (path === '/menu-cycles' && method === 'POST') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (!features.featureEnabled(await settings(), 'menu_cycle_planner')) return fail(403, 'The menu cycle planner is turned off in Features & Plugins.');
      if (!body.name || !String(body.name).trim()) return fail(400, 'name is required.');
      if (!cycles.isValidLengthWeeks(body.length_weeks)) {
        return fail(400, `length_weeks must be a whole number from ${cycles.MIN_CYCLE_WEEKS} to ${cycles.MAX_CYCLE_WEEKS}.`);
      }
      if (!cycles.isValidDateString(body.start_date)) return fail(400, 'start_date must be a date in YYYY-MM-DD form.');
      const wantActive = body.active !== undefined ? !!body.active : !(await activeCycle());
      const created = await store.insert('menu_cycles', {
        name: String(body.name).trim(), length_weeks: body.length_weeks,
        start_date: body.start_date, active: wantActive, created_by: staff.id,
      });
      if (wantActive) await deactivateOtherCycles(created.id);
      await audit(staff, 'menu_cycle_create', 'menu_cycles', created.id, { name: created.name, length_weeks: created.length_weeks });
      return json(201, await cycleBundle(created));
    }
    if (path === '/menu-cycles/preview' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (!features.featureEnabled(await settings(), 'menu_cycle_planner')) return fail(403, 'The menu cycle planner is turned off in Features & Plugins.');
      const date = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
      if (!cycles.isValidDateString(date)) return fail(400, 'date must be YYYY-MM-DD.');
      const cycleId = url.searchParams.get('cycle_id');
      const cycle = cycleId ? await store.getById('menu_cycles', cycleId) : await activeCycle();
      if (!cycle) return fail(404, 'No menu cycle to preview. Create one, or set one active.');
      const slots = await store.list('menu_cycle_slots', { cycle_id: cycle.id });
      const res = cycles.itemsForDate(slots, cycle, date);
      const periods = {};
      for (const p of cycles.PERIODS) {
        periods[p] = [];
        for (const id of res.byPeriod[p]) {
          const it = await store.getById('menu_items', id);
          if (it) periods[p].push({
            id: it.id, name: it.name, category: it.category, station: it.station || 'kitchen',
            allergen_tags: it.allergen_tags || [], is_86d: !!it.is_86d, available: it.available !== false,
          });
        }
      }
      return json(200, {
        date,
        cycle: { id: cycle.id, name: cycle.name, length_weeks: cycle.length_weeks, start_date: cycle.start_date, active: !!cycle.active },
        position: res.position,
        periods,
      });
    }
    if (seg[0] === 'menu-cycles' && seg[1] && seg.length === 2 && method === 'PATCH') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (!features.featureEnabled(await settings(), 'menu_cycle_planner')) return fail(403, 'The menu cycle planner is turned off in Features & Plugins.');
      const cycle = await store.getById('menu_cycles', seg[1]);
      if (!cycle) return fail(404, 'Menu cycle not found.');
      const patch = {};
      if (body.name !== undefined) {
        if (!String(body.name).trim()) return fail(400, 'name cannot be empty.');
        patch.name = String(body.name).trim();
      }
      if (body.length_weeks !== undefined) {
        if (!cycles.isValidLengthWeeks(body.length_weeks)) {
          return fail(400, `length_weeks must be a whole number from ${cycles.MIN_CYCLE_WEEKS} to ${cycles.MAX_CYCLE_WEEKS}.`);
        }
        patch.length_weeks = body.length_weeks;
      }
      if (body.start_date !== undefined) {
        if (!cycles.isValidDateString(body.start_date)) return fail(400, 'start_date must be a date in YYYY-MM-DD form.');
        patch.start_date = body.start_date;
      }
      if (body.active !== undefined) patch.active = !!body.active;
      const updated = await store.update('menu_cycles', seg[1], patch);
      if (patch.length_weeks) {
        // Slots beyond the shortened cycle no longer exist.
        const total = cycles.totalDays(updated);
        for (const s of await store.list('menu_cycle_slots', { cycle_id: seg[1] })) {
          if (s.day_index >= total) await store.remove('menu_cycle_slots', s.id);
        }
      }
      if (patch.active) await deactivateOtherCycles(seg[1]);
      await audit(staff, 'menu_cycle_update', 'menu_cycles', seg[1], patch);
      return json(200, await cycleBundle(updated));
    }
    if (seg[0] === 'menu-cycles' && seg[1] && seg.length === 2 && method === 'DELETE') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (!features.featureEnabled(await settings(), 'menu_cycle_planner')) return fail(403, 'The menu cycle planner is turned off in Features & Plugins.');
      const cycle = await store.getById('menu_cycles', seg[1]);
      if (!cycle) return fail(404, 'Menu cycle not found.');
      for (const s of await store.list('menu_cycle_slots', { cycle_id: seg[1] })) {
        await store.remove('menu_cycle_slots', s.id);
      }
      await store.remove('menu_cycles', seg[1]);
      await audit(staff, 'menu_cycle_delete', 'menu_cycles', seg[1], { name: cycle.name });
      return json(200, { ok: true });
    }
    if (seg[0] === 'menu-cycles' && seg[1] && seg[2] === 'slots' && method === 'PUT') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (!features.featureEnabled(await settings(), 'menu_cycle_planner')) return fail(403, 'The menu cycle planner is turned off in Features & Plugins.');
      const cycle = await store.getById('menu_cycles', seg[1]);
      if (!cycle) return fail(404, 'Menu cycle not found.');
      const total = cycles.totalDays(cycle);
      if (!Number.isInteger(body.day_index) || body.day_index < 0 || body.day_index >= total) {
        return fail(400, `day_index must be a whole number from 0 to ${total - 1} for this cycle.`);
      }
      if (!cycles.PERIODS.includes(body.meal_period)) return fail(400, 'meal_period must be breakfast, lunch, or dinner.');
      if (!Array.isArray(body.menu_item_ids)) return fail(400, 'menu_item_ids must be an array.');
      const unique = [...new Set(body.menu_item_ids)];
      for (const id of unique) {
        const item = await store.getById('menu_items', id);
        if (!item) return fail(400, `Menu item not found: ${id}.`);
      }
      const existing = await store.list('menu_cycle_slots', { cycle_id: cycle.id });
      for (const s of existing) {
        if (s.day_index === body.day_index && s.meal_period === body.meal_period) {
          await store.remove('menu_cycle_slots', s.id);
        }
      }
      for (const id of unique) {
        await store.insert('menu_cycle_slots', { cycle_id: cycle.id, day_index: body.day_index, meal_period: body.meal_period, menu_item_id: id });
      }
      await audit(staff, 'menu_cycle_slots', 'menu_cycles', cycle.id, { day_index: body.day_index, meal_period: body.meal_period, items: unique.length });
      return json(200, await cycleBundle(await store.getById('menu_cycles', cycle.id)));
    }
    if (seg[0] === 'menu-cycles' && seg[1] && seg[2] === 'slots' && seg[3] && method === 'DELETE') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (!features.featureEnabled(await settings(), 'menu_cycle_planner')) return fail(403, 'The menu cycle planner is turned off in Features & Plugins.');
      const slot = await store.getById('menu_cycle_slots', seg[3]);
      if (!slot || slot.cycle_id !== seg[1]) return fail(404, 'Cycle slot not found.');
      await store.remove('menu_cycle_slots', seg[3]);
      await audit(staff, 'menu_cycle_slot_delete', 'menu_cycle_slots', seg[3], { cycle_id: seg[1] });
      return json(200, await cycleBundle(await store.getById('menu_cycles', seg[1])));
    }

    // ---------- Kitchen production sheet (Wave 9) ----------
    // Counts by item and station for one date + meal period, from two
    // real sources only: approved/released pre-orders for that date,
    // and orders sent that day for that meal (cancelled excluded).
    // The response names its sources; nothing is forecast.
    if (path === '/reports/production' && method === 'GET') {
      const denied = requireRole(staff, ['manager', 'kitchen']); if (denied) return denied;
      if (!features.featureEnabled(await settings(), 'kitchen_production_sheet')) return fail(403, 'The kitchen production sheet is turned off in Features & Plugins.');
      const date = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
      const period = url.searchParams.get('meal_period');
      if (!cycles.isValidDateString(date)) return fail(400, 'date must be YYYY-MM-DD.');
      if (!cycles.PERIODS.includes(period)) return fail(400, 'meal_period (breakfast, lunch, or dinner) is required.');
      const counts = new Map();
      const bumpCount = (itemId, kind, qty) => {
        const row = counts.get(itemId) || { preorder_qty: 0, order_qty: 0 };
        row[kind] += qty;
        counts.set(itemId, row);
      };
      const pres = (await store.list('preorders', {}))
        .filter((p) => p.service_date === date && p.meal_period === period && ['approved', 'released'].includes(p.status));
      for (const pre of pres) {
        const items = await store.list('preorder_items', { preorder_id: pre.id });
        for (const it of items) bumpCount(it.menu_item_id, 'preorder_qty', it.quantity || 1);
      }
      const dayOrders = (await store.list('orders', {}))
        .filter((o) => o.sent_at.slice(0, 10) === date && o.status !== 'cancelled');
      let orderCount = 0;
      for (const o of dayOrders) {
        const party = await store.getById('parties', o.party_id);
        if (!party || party.meal_period !== period) continue;
        orderCount += 1;
        const items = await store.list('order_items', { order_id: o.id });
        for (const it of items) bumpCount(it.menu_item_id, 'order_qty', it.quantity || 1);
      }
      const rows = [];
      for (const [itemId, c] of counts) {
        const mi = await store.getById('menu_items', itemId);
        rows.push({
          menu_item_id: itemId,
          name: mi ? mi.name : '(removed item)',
          station: mi ? (mi.station || 'kitchen') : 'kitchen',
          preorder_qty: c.preorder_qty, order_qty: c.order_qty,
          total_qty: c.preorder_qty + c.order_qty,
        });
      }
      rows.sort((a, b) => a.station.localeCompare(b.station) || a.name.localeCompare(b.name));
      return json(200, {
        date, meal_period: period,
        sources: {
          preorders: 'Approved and released pre-orders for this date and meal',
          orders: 'Orders sent on this date for this meal (cancelled orders excluded)',
        },
        preorder_count: pres.length, order_count: orderCount,
        rows,
        totals: {
          preorder_qty: rows.reduce((a, r) => a + r.preorder_qty, 0),
          order_qty: rows.reduce((a, r) => a + r.order_qty, 0),
          total_qty: rows.reduce((a, r) => a + r.total_qty, 0),
        },
      });
    }

    // ---------- Resident feedback (Wave 9) ----------
    // Offered only on completed orders (served / delivered), through
    // the kiosk/in-room surface and the server's order card — nowhere
    // else. One rating per order.
    if (seg[0] === 'orders' && seg[1] && seg[2] === 'feedback' && method === 'POST') {
      const denied = requireRole(staff, ['kiosk', 'server', 'manager']); if (denied) return denied;
      if (!features.featureEnabled(await settings(), 'resident_feedback')) return fail(403, 'Resident feedback is turned off in Features & Plugins.');
      const order = await store.getById('orders', seg[1]);
      if (!order) return fail(404, 'Order not found.');
      if (!['served', 'delivered'].includes(order.status)) {
        return fail(409, `Feedback can only be left once an order is complete — this order is ${order.status}.`);
      }
      if (!Number.isInteger(body.rating) || body.rating < 1 || body.rating > 5) {
        return fail(400, 'rating must be a whole number from 1 to 5.');
      }
      const existing = await store.findOne('order_feedback', { order_id: order.id });
      if (existing) return fail(409, 'This order already has feedback. Thank you!');
      const party = await store.getById('parties', order.party_id);
      const seats = party ? await store.list('party_seats', { party_id: party.id }) : [];
      const residentSeat = seats.find((s) => s.resident_id);
      const row = await store.insert('order_feedback', {
        order_id: order.id,
        resident_id: residentSeat ? residentSeat.resident_id : null,
        rating: body.rating,
        comment: String(body.comment || '').trim().slice(0, 500),
        meal_period: party ? party.meal_period : null,
        created_by: staff.id,
      });
      await audit(staff, 'order_feedback', 'orders', order.id, { rating: body.rating });
      return json(201, row);
    }
    if (seg[0] === 'orders' && seg[1] && seg[2] === 'feedback' && method === 'GET') {
      const order = await store.getById('orders', seg[1]);
      if (!order) return fail(404, 'Order not found.');
      const fb = await store.findOne('order_feedback', { order_id: order.id });
      return json(200, { feedback: fb || null });
    }
    if (seg[0] === 'residents' && seg[1] && seg[2] === 'feedback-due' && method === 'GET') {
      // The kiosk/in-room surface asks: does this resident have a
      // completed order still waiting for a rating? Newest first.
      if (!features.featureEnabled(await settings(), 'resident_feedback')) return json(200, { order_id: null });
      const resident = await store.getById('residents', seg[1]);
      if (!resident) return fail(404, 'Resident not found.');
      const seats = (await store.list('party_seats', {})).filter((s) => s.resident_id === seg[1]);
      const partyIds = new Set(seats.map((s) => s.party_id));
      const candidates = (await store.list('orders', {}))
        .filter((o) => partyIds.has(o.party_id) && ['served', 'delivered'].includes(o.status))
        .sort((a, b) => new Date(b.sent_at) - new Date(a.sent_at));
      for (const o of candidates) {
        const fb = await store.findOne('order_feedback', { order_id: o.id });
        if (!fb) {
          const party = await store.getById('parties', o.party_id);
          return json(200, { order_id: o.id, status: o.status, meal_period: party ? party.meal_period : null, sent_at: o.sent_at });
        }
      }
      return json(200, { order_id: null });
    }
    if (path === '/reports/feedback' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      const period = url.searchParams.get('meal_period');
      const rows = await store.list('order_feedback', {});
      const summarize = (list) => ({
        count: list.length,
        average: list.length ? Math.round((list.reduce((a, r) => a + r.rating, 0) / list.length) * 10) / 10 : null,
      });
      const byPeriod = {};
      for (const p of cycles.PERIODS) byPeriod[p] = summarize(rows.filter((r) => r.meal_period === p));
      const filtered = period ? rows.filter((r) => r.meal_period === period) : rows;
      const recent = [];
      const sorted = filtered.slice().sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 20);
      for (const r of sorted) {
        const resident = r.resident_id ? await store.getById('residents', r.resident_id) : null;
        recent.push({
          ...r,
          resident_name: resident ? `${resident.first_name} ${resident.last_name}` : null,
          apartment_number: resident ? resident.apartment_number : null,
        });
      }
      return json(200, { overall: summarize(rows), by_period: byPeriod, recent });
    }

    // ---------- Month-end resident statements (Wave 9, manager) ----------
    if (path === '/reports/statements' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (!features.featureEnabled(await settings(), 'monthly_statements')) return fail(403, 'Month-end statements are turned off in Features & Plugins.');
      const month = url.searchParams.get('month') || new Date().toISOString().slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(month)) return fail(400, 'month must be YYYY-MM.');
      const residents = await store.list('residents', {});
      const rows = [];
      const totals = {
        settled_cents: 0, settled_count: 0, charges_units: 0, overage_units: 0,
        adjustments_units: 0, refunds_units: 0, resets_units: 0,
      };
      for (const r of residents) {
        const st = await statementFor(r, month);
        if (!st.account && !st.checks.length && !st.txns.length) continue;
        rows.push({
          resident_id: r.id, name: `${r.first_name} ${r.last_name}`,
          apartment_number: r.apartment_number, active: r.active !== false,
          plan_name: st.plan ? st.plan.name : null, plan_type: st.plan ? st.plan.plan_type : null,
          balance: st.account ? st.account.balance : null,
          balance_display: st.account && st.plan ? plans.formatBalance(st.account, st.plan) : null,
          ...st.totals,
        });
        for (const k of Object.keys(totals)) totals[k] += st.totals[k] || 0;
      }
      rows.sort((a, b) => a.name.localeCompare(b.name));
      return json(200, { month, residents: rows, totals });
    }
    if (path === '/reports/statements.csv' && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (!features.featureEnabled(await settings(), 'monthly_statements')) return fail(403, 'Month-end statements are turned off in Features & Plugins.');
      const month = url.searchParams.get('month') || new Date().toISOString().slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(month)) return fail(400, 'month must be YYYY-MM.');
      const residents = await store.list('residents', {});
      const header = ['month', 'resident', 'apartment', 'plan', 'plan_type', 'balance', 'settled_count', 'settled_cents', 'charges_units', 'overage_units', 'adjustments_units', 'refunds_units', 'resets_units'];
      const lines = [header.join(',')];
      for (const r of residents.slice().sort((a, b) => `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`))) {
        const st = await statementFor(r, month);
        if (!st.account && !st.checks.length && !st.txns.length) continue;
        lines.push([
          month, `${r.first_name} ${r.last_name}`, r.apartment_number,
          st.plan ? st.plan.name : '', st.plan ? st.plan.plan_type : '',
          st.account ? st.account.balance : '',
          st.totals.settled_count, st.totals.settled_cents,
          st.totals.charges_units, st.totals.overage_units, st.totals.adjustments_units,
          st.totals.refunds_units, st.totals.resets_units,
        ].map(csvCell).join(','));
      }
      return {
        status: 200, body: lines.join('\n'),
        headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="residine-statements-${month}.csv"` },
      };
    }
    if (seg[0] === 'reports' && seg[1] === 'statements' && seg[2] && method === 'GET') {
      const denied = requireRole(staff, ['manager']); if (denied) return denied;
      if (!features.featureEnabled(await settings(), 'monthly_statements')) return fail(403, 'Month-end statements are turned off in Features & Plugins.');
      const resident = await store.getById('residents', seg[2]);
      if (!resident) return fail(404, 'Resident not found.');
      const month = url.searchParams.get('month') || new Date().toISOString().slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(month)) return fail(400, 'month must be YYYY-MM.');
      const st = await statementFor(resident, month);
      return json(200, {
        month,
        resident: {
          id: resident.id, name: `${resident.first_name} ${resident.last_name}`,
          apartment_number: resident.apartment_number, active: resident.active !== false,
        },
        plan: st.plan ? { id: st.plan.id, name: st.plan.name, plan_type: st.plan.plan_type } : null,
        account: st.account ? {
          balance: st.account.balance,
          balance_display: plans.formatBalance(st.account, st.plan),
          period_label: st.account.period_label,
        } : null,
        totals: st.totals,
        checks: st.checks.map((c) => ({
          id: c.id, order_id: c.order_id, check_key: c.check_key, label: c.label,
          method: c.method, amount_cents: c.amount_cents, settled_at: c.settled_at,
        })),
        transactions: st.txns.map((t) => ({
          id: t.id, kind: t.kind, amount_units: t.amount_units, note: t.note || '',
          created_at: t.created_at,
        })),
      });
    }

    return fail(404, 'Route not found.');
  }

  return { handle };
}

module.exports = { createApp, COOKIE_NAME };
