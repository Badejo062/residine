'use strict';
/**
 * ResiDine two-factor sign-in codes: TOTP (RFC 6238) over HOTP
 * (RFC 4226), HMAC-SHA1, built only on node:crypto — no new
 * dependencies, in keeping with the project's zero-dependency posture
 * (the same reasoning as the hand-rolled mailer in Wave 10).
 *
 * The implementation is verified in the test suite against the
 * RFC 6238 Appendix B test vectors (SHA-1), so the codes it produces
 * are the codes standard authenticator apps (Google Authenticator,
 * Microsoft Authenticator, Authy) produce for the same secret.
 *
 * Secrets are base32 (RFC 4648), 160 bits — the size authenticator
 * apps expect. Verification accepts the current 30-second step plus
 * one step either side, so a phone clock a few seconds off does not
 * lock its owner out.
 */
const crypto = require('crypto');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const SECRET_BYTES = 20; // 160 bits → 32 base32 characters
const STEP_SECONDS = 30;
const DIGITS = 6;

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(text) {
  const clean = String(text || '').toUpperCase().replace(/[\s=-]+/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error(`Invalid base32 character: ${ch}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** Generate a fresh enrollment secret (base32 string). */
function generateSecret() {
  return base32Encode(crypto.randomBytes(SECRET_BYTES));
}

/** HOTP: the code for one counter value (RFC 4226 dynamic truncation). */
function hotp(secretBase32, counter, digits = DIGITS) {
  const key = base32Decode(secretBase32);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff);
  return String(binary % (10 ** digits)).padStart(digits, '0');
}

function counterFor(timeMs, stepSeconds = STEP_SECONDS) {
  return Math.floor(timeMs / 1000 / stepSeconds);
}

/** TOTP: the code for a moment in time (defaults to now). */
function totp(secretBase32, { at = Date.now(), digits = DIGITS, stepSeconds = STEP_SECONDS } = {}) {
  return hotp(secretBase32, counterFor(at, stepSeconds), digits);
}

/**
 * Verify a submitted code against the current step and one step
 * either side. Comparison is timing-safe on equal-length strings.
 */
function verifyTotp(secretBase32, code, { at = Date.now(), window = 1, digits = DIGITS, stepSeconds = STEP_SECONDS } = {}) {
  const submitted = String(code || '').trim();
  if (!/^\d+$/.test(submitted) || submitted.length !== digits) return false;
  const counter = counterFor(at, stepSeconds);
  for (let w = -window; w <= window; w++) {
    const expected = hotp(secretBase32, counter + w, digits);
    const a = Buffer.from(expected);
    const b = Buffer.from(submitted);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  return false;
}

/**
 * The enrollment URL authenticator apps read (shown as text alongside
 * the plain secret for manual entry — see the Wave 15 notes in the
 * build plan on why no QR image is rendered).
 */
function otpauthUrl({ issuer = 'ResiDine', account, secret }) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({ secret, issuer, digits: String(DIGITS), period: String(STEP_SECONDS) });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/**
 * Recovery codes: ten characters from an unambiguous alphabet (no
 * 0/O, 1/I), grouped XXXXX-XXXXX for readable dictation. Only the
 * SHA-256 hash of the normalized code is ever stored (see lib/app.js);
 * normalization strips spaces, hyphens, and case so a code read over
 * the phone still matches.
 */
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateRecoveryCode() {
  const chars = [];
  for (let i = 0; i < 10; i++) chars.push(RECOVERY_ALPHABET[crypto.randomInt(RECOVERY_ALPHABET.length)]);
  return `${chars.slice(0, 5).join('')}-${chars.slice(5).join('')}`;
}
function normalizeRecoveryCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

module.exports = {
  base32Encode,
  base32Decode,
  generateSecret,
  hotp,
  totp,
  verifyTotp,
  otpauthUrl,
  generateRecoveryCode,
  normalizeRecoveryCode,
  STEP_SECONDS,
  DIGITS,
};
