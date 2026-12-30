'use strict';
/**
 * ResiDine authentication primitives: scrypt password hashing, session
 * tokens, and the login lockout rule. The lockout threshold is a
 * facility setting (Wave 7: manager-chosen, 3–10 attempts, default 5);
 * the lock itself lasts 15 minutes. The default matches the standard
 * proven in the project's Northbridge build.
 */
const crypto = require('crypto');

const LOCKOUT_THRESHOLD = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // one service day

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  const actual = crypto.scryptSync(String(password), salt, expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

function newSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/** Is this account currently locked? lockedUntil is an ISO string or null. */
function isLocked(account, now = new Date()) {
  return Boolean(account.locked_until && new Date(account.locked_until) > now);
}

/**
 * Apply a failed login attempt. Returns the patch to store on the account:
 * the failure counter, and locked_until once the threshold is reached.
 * `threshold` is the facility's configured attempts-before-lockout
 * (Wave 7); it defaults to LOCKOUT_THRESHOLD.
 */
function recordFailure(account, now = new Date(), threshold = LOCKOUT_THRESHOLD) {
  const limit = Number.isInteger(threshold) && threshold > 0 ? threshold : LOCKOUT_THRESHOLD;
  // An expired lock starts a fresh count: the counter only ever
  // describes the current run of consecutive failures.
  const lockExpired = account.locked_until && new Date(account.locked_until) <= now;
  const failures = (lockExpired ? 0 : (account.failed_attempts || 0)) + 1;
  const patch = { failed_attempts: failures, locked_until: null };
  if (failures >= limit) {
    patch.locked_until = new Date(now.getTime() + LOCKOUT_MS).toISOString();
    // Wave 15: the counter is NOT reset at lock time — the
    // manager's locked-accounts list reads it to show how many
    // failures caused the lock. It resets on a successful sign-in
    // (recordSuccess), on a manager unlock, and — per the check
    // above — once an expired lock meets a fresh failure.
  }
  return patch;
}

function recordSuccess() {
  return { failed_attempts: 0, locked_until: null };
}

/** Pragmatic email format check (setup + staff email fields). */
function isValidEmail(value) {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

module.exports = {
  hashPassword,
  verifyPassword,
  newSessionToken,
  hashToken,
  isLocked,
  recordFailure,
  recordSuccess,
  isValidEmail,
  LOCKOUT_THRESHOLD,
  LOCKOUT_MS,
  SESSION_TTL_MS,
};
