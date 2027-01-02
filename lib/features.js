'use strict';
/**
 * ResiDine optional modules ("Features & Plugins", Wave 7).
 *
 * Every module listed here is a real capability that already exists in
 * the application. The manager's Features & Plugins panel turns a module
 * on or off; the state is stored on the facility settings row
 * (`features` JSON object) and is honored everywhere the module appears:
 *
 * - enforcement: 'server' — the API itself refuses or withholds the
 *   capability when the module is off (self-order route, in-room order
 *   type, the public menu board route, station filtering, nutrition
 *   values in API responses).
 * - enforcement: 'interface' — the capability lives in the staff
 *   interface (voice input, the Spanish toggle, printed tickets); the
 *   state is delivered to the client through GET /settings and the
 *   control is removed from the interface when the module is off.
 *
 * There are no decorative toggles: a module that is off does not work,
 * and a module that is listed here works when it is on. Modules default
 * to ON so an existing facility sees no behavior change until a manager
 * chooses otherwise.
 */
const FEATURES = [
  {
    id: 'voice_ordering',
    name: 'Voice-assisted ordering',
    description: 'Servers can dictate a note or trigger "the usual" / quick-repeat by voice where the browser supports speech recognition.',
    enforcement: 'interface',
  },
  {
    id: 'spanish_toggle',
    name: 'Spanish staff screens',
    description: 'The ES/EN toggle that switches static staff-screen text to Spanish. Menu and resident data always stay as entered.',
    enforcement: 'interface',
  },
  {
    id: 'nutrition_summaries',
    name: 'Nutrition summaries',
    description: 'Totals summed from facility-entered menu values, shown on order review, order responses, and the family menu. Values are never invented.',
    enforcement: 'server',
  },
  {
    id: 'station_routing',
    name: 'Kitchen station routing',
    description: 'The kitchen display station filter (kitchen, grill, salad, bar, dessert). When off, the API ignores station filtering and every station sees the full ticket.',
    enforcement: 'server',
  },
  {
    id: 'in_room_delivery',
    name: 'In-room / tray delivery',
    description: 'The in-room order type with its own delivery flow (Ready → Out for Delivery → Delivered), for staff orders and self-orders.',
    enforcement: 'server',
  },
  {
    id: 'self_order_kiosk',
    name: 'Resident self-ordering (kiosk)',
    description: 'The self-order channel used by the kiosk device account. When off, the API refuses self-orders entirely; the dietary hard stops still apply when it is on, with no override.',
    enforcement: 'server',
  },
  {
    id: 'menu_board',
    name: 'Dining room menu board',
    description: 'The read-only wall display at /board.html showing today\'s menu by meal period. Menu data only — no resident data. When off, its data route answers 404.',
    enforcement: 'server',
  },
  {
    id: 'printed_tickets',
    name: 'Printed kitchen tickets',
    description: 'The print button on kitchen tickets, producing the paper fallback ticket (station sections, allergen banner, course, seat).',
    enforcement: 'interface',
  },
  // Wave 9 modules. All four are server-enforced: when a module is off,
  // its routes refuse (403) and — for the cycle planner — the daily
  // menu falls back to the full menu, exactly as if no cycle existed.
  {
    id: 'menu_cycle_planner',
    name: 'Menu cycle planner',
    description: 'Rotating menu cycles (1–6 weeks): the manager assigns dishes to days of the cycle, and the daily menu on the board, the family menu, and order entry resolves from the active cycle. When off, the planner routes refuse and menus show the full menu.',
    enforcement: 'server',
  },
  {
    id: 'kitchen_production_sheet',
    name: 'Kitchen production sheet',
    description: 'The printable per-meal count sheet (items × stations) built from approved pre-orders plus the day\'s sent orders. When off, the production report route refuses.',
    enforcement: 'server',
  },
  {
    id: 'resident_feedback',
    name: 'Resident meal feedback',
    description: 'A one-tap rating (plus an optional comment) offered on the kiosk / in-room surface and the server\'s order card once an order is served or delivered, with a manager feedback report. When off, no prompt is offered and the feedback routes refuse.',
    enforcement: 'server',
  },
  {
    id: 'monthly_statements',
    name: 'Month-end resident statements',
    description: 'Per-resident monthly statements from settled checks and the meal-plan ledger, printable and exportable as CSV. When off, the statement routes refuse.',
    enforcement: 'server',
  },
  // Wave 15: the account & security center. Server-enforced in both
  // directions: when off, two-factor enrollment closes and a sign-in
  // that would have been challenged completes with the password alone.
  {
    id: 'security_center',
    name: 'Account & security center',
    description: 'Self-service My Account (change password and email, active sessions), authenticator-app two-factor sign-in with recovery codes, and the manager locked-account list. When off, enrollment closes and sign-in challenges are skipped.',
    enforcement: 'server',
  },
];

const FEATURE_IDS = FEATURES.map((f) => f.id);

const DEFAULT_LOGIN_ATTEMPTS = 5;
const MIN_LOGIN_ATTEMPTS = 3;
const MAX_LOGIN_ATTEMPTS = 10;

function isValidLoginAttempts(value) {
  return Number.isInteger(value) && value >= MIN_LOGIN_ATTEMPTS && value <= MAX_LOGIN_ATTEMPTS;
}

// Wave 15: the password policy is a facility setting like the lockout
// threshold — the minimum length every new password must meet, set by
// the manager (8–20 characters, default 8) and enforced by the API at
// every point a password is set: first-run setup, staff creation,
// emailed-code reset, and self-service change-my-password.
const DEFAULT_PASSWORD_MIN_LENGTH = 8;
const MIN_PASSWORD_MIN_LENGTH = 8;
const MAX_PASSWORD_MIN_LENGTH = 20;

function isValidPasswordMinLength(value) {
  return Number.isInteger(value) && value >= MIN_PASSWORD_MIN_LENGTH && value <= MAX_PASSWORD_MIN_LENGTH;
}

// Phase 3 (RD-161): kitchen ticket age warnings are facility
// settings — the minute a ticket turns "aging" (amber) and the
// minute it turns "late" (red). Sensible defaults (10 / 20, the
// values the kitchen display has always used); warn must come
// before late, both whole minutes in a sane range.
const DEFAULT_KITCHEN_WARN_MINUTES = 10;
const DEFAULT_KITCHEN_LATE_MINUTES = 20;
const MIN_KITCHEN_MINUTES = 1;
const MAX_KITCHEN_MINUTES = 240;

function isValidKitchenThresholds(warn, late) {
  return Number.isInteger(warn) && Number.isInteger(late)
    && warn >= MIN_KITCHEN_MINUTES && late <= MAX_KITCHEN_MINUTES
    && warn < late;
}

function kitchenThresholds(row) {
  const base = row || {};
  return isValidKitchenThresholds(base.kitchen_warn_minutes, base.kitchen_late_minutes)
    ? { warn: base.kitchen_warn_minutes, late: base.kitchen_late_minutes }
    : { warn: DEFAULT_KITCHEN_WARN_MINUTES, late: DEFAULT_KITCHEN_LATE_MINUTES };
}

/**
 * Expand a stored facility settings row into the effective settings the
 * rest of the app reads: every feature present as a boolean (default
 * on), and the login-attempt threshold validated into range (default 5).
 */
function normalizeSettings(row) {
  const base = row || {};
  const stored = base.features && typeof base.features === 'object' ? base.features : {};
  const features = {};
  for (const f of FEATURES) features[f.id] = stored[f.id] !== false;
  // Phase 1 (RD-140): facility time zone + meal hours ride along in
  // the same normalized shape (defaults in lib/facility-time.js).
  const ftime = require('./facility-time');
  const ft = ftime.effective(base);
  // Phase 3 (RD-161): kitchen age-warning thresholds, validated into
  // range as a pair (defaults 10 / 20).
  const kt = kitchenThresholds(base);
  return {
    ...base,
    features,
    login_attempts: isValidLoginAttempts(base.login_attempts) ? base.login_attempts : DEFAULT_LOGIN_ATTEMPTS,
    password_min_length: isValidPasswordMinLength(base.password_min_length) ? base.password_min_length : DEFAULT_PASSWORD_MIN_LENGTH,
    timezone: ft.timezone,
    meal_hours: ft.meal_hours,
    kitchen_warn_minutes: kt.warn,
    kitchen_late_minutes: kt.late,
  };
}

function featureEnabled(settingsRow, id) {
  return normalizeSettings(settingsRow).features[id] !== false;
}

/** The manager-facing board: registry rows with their live state. */
function featureBoard(settingsRow) {
  const s = normalizeSettings(settingsRow);
  return FEATURES.map((f) => ({ ...f, enabled: s.features[f.id] }));
}

module.exports = {
  FEATURES,
  FEATURE_IDS,
  DEFAULT_LOGIN_ATTEMPTS,
  MIN_LOGIN_ATTEMPTS,
  MAX_LOGIN_ATTEMPTS,
  isValidLoginAttempts,
  DEFAULT_PASSWORD_MIN_LENGTH,
  MIN_PASSWORD_MIN_LENGTH,
  MAX_PASSWORD_MIN_LENGTH,
  isValidPasswordMinLength,
  DEFAULT_KITCHEN_WARN_MINUTES,
  DEFAULT_KITCHEN_LATE_MINUTES,
  MIN_KITCHEN_MINUTES,
  MAX_KITCHEN_MINUTES,
  isValidKitchenThresholds,
  kitchenThresholds,
  normalizeSettings,
  featureEnabled,
  featureBoard,
};
