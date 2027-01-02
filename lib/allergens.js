'use strict';
/**
 * ResiDine Phase 1 (RD-128): ONE shared allergen list.
 *
 * The nine FDA major food allergens, with stable ids and English /
 * Spanish display names, plus facility-entered custom entries. The
 * same list drives resident dietary records and dish allergen tags —
 * there is no second list anywhere. The client receives this list
 * from GET /allergens; it never hard-codes its own copy.
 *
 * Storage tokens:
 *   - a canonical allergen is stored as its id ('peanuts');
 *   - a custom entry is stored as 'custom:<text>' so a deliberate
 *     custom entry can never be confused with an unreviewed legacy
 *     tag;
 *   - anything else found in stored data is a LEGACY tag: it is
 *     preserved exactly as stored, it keeps matching by its own text
 *     for dietary hard stops (safety is never weakened by the
 *     migration), and it is reported for manual review.
 *
 * Migration rule (owner's rule, RD-128): an existing free-text tag
 * maps to a canonical allergen ONLY on an exact normalized match
 * (case/space-insensitive) against the canonical ids and their
 * listed exact aliases. 'dairy' does NOT map to 'milk', 'egg' does
 * NOT map to 'eggs', and 'gluten' does NOT map to 'wheat' — those
 * pairs are related, not identical, and guessing wrong on an allergy
 * record is the one error this system must never make. Unmapped tags
 * are listed for a manager to resolve by hand.
 */
const ALLERGENS = [
  { id: 'milk', en: 'Milk', es: 'Leche' },
  { id: 'eggs', en: 'Eggs', es: 'Huevos' },
  { id: 'fish', en: 'Fish', es: 'Pescado' },
  { id: 'shellfish', en: 'Shellfish', es: 'Mariscos' },
  { id: 'tree nuts', en: 'Tree nuts', es: 'Frutos secos de árbol' },
  { id: 'peanuts', en: 'Peanuts', es: 'Cacahuetes' },
  { id: 'wheat', en: 'Wheat', es: 'Trigo' },
  { id: 'soy', en: 'Soy', es: 'Soja' },
  { id: 'sesame', en: 'Sesame', es: 'Sésamo' },
];
const ALLERGEN_IDS = ALLERGENS.map((a) => a.id);

// Exact aliases: strings that ARE the canonical allergen under a
// trivially different spelling (singular of an id whose canonical
// form is already singular, spacing). Deliberately minimal — every
// entry here must be the same word, not a related one. 'egg' is NOT
// an alias of 'eggs' under the owner's exact-match rule: it goes to
// the review list instead.
const EXACT_ALIASES = {
  'tree nut': 'tree nuts',
  'treenut': 'tree nuts',
  'treenuts': 'tree nuts',
  'peanut': 'peanuts',
  'soybean': 'soy',
  'soybeans': 'soy',
};

const CUSTOM_PREFIX = 'custom:';
const SEVERITIES = ['mild', 'moderate', 'severe'];

function normalizeText(raw) {
  return String(raw == null ? '' : raw).trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Exact normalized match against the canonical list, or null. */
function canonicalId(raw) {
  const t = normalizeText(raw);
  if (!t) return null;
  if (ALLERGEN_IDS.includes(t)) return t;
  return EXACT_ALIASES[t] || null;
}

function isCustomToken(token) {
  return typeof token === 'string' && token.startsWith(CUSTOM_PREFIX) && token.length > CUSTOM_PREFIX.length;
}

function customToken(text) {
  const t = normalizeText(text);
  return t ? CUSTOM_PREFIX + t : null;
}

function customText(token) {
  return isCustomToken(token) ? token.slice(CUSTOM_PREFIX.length) : null;
}

/**
 * Classify one stored tag:
 *   { kind: 'canonical', id } | { kind: 'custom', text } | { kind: 'legacy', raw }
 */
function classifyTag(raw) {
  if (isCustomToken(raw)) return { kind: 'custom', text: customText(raw) };
  const id = canonicalId(raw);
  if (id) return { kind: 'canonical', id };
  return { kind: 'legacy', raw: String(raw) };
}

/**
 * The match token used by dietary evaluation: canonical id for a
 * canonical allergen, the full 'custom:<text>' token for a custom
 * entry, or the normalized raw text for a legacy tag (so a legacy
 * 'dairy' allergy still blocks a dish tagged 'dairy' — the review
 * backlog never weakens a hard stop).
 */
function matchToken(raw) {
  const c = classifyTag(raw);
  if (c.kind === 'canonical') return c.id;
  if (c.kind === 'custom') return CUSTOM_PREFIX + normalizeText(c.text);
  return normalizeText(c.raw);
}

/**
 * Normalize a list submitted by a client form (canonical ids and
 * custom entries from the shared checklist UI). Returns
 * { tokens, errors }: tokens are storage tokens; anything that is
 * neither a canonical id nor a usable custom entry is an error —
 * the form's own controls can only produce valid entries, so an
 * invalid one means a hand-crafted request.
 */
function normalizeSubmittedList(list) {
  const tokens = [];
  const errors = [];
  for (const entry of Array.isArray(list) ? list : []) {
    if (entry == null) continue;
    if (typeof entry === 'object') {
      // { allergen, custom } shape from the checklist UI
      if (entry.custom) {
        const tok = customToken(entry.custom);
        if (tok) tokens.push(tok); else errors.push('A custom allergen entry cannot be blank.');
      } else if (entry.allergen) {
        const id = canonicalId(entry.allergen);
        if (id) tokens.push(id); else errors.push(`Unknown allergen: ${entry.allergen}. Use the shared allergen list.`);
      }
      continue;
    }
    const raw = String(entry);
    if (isCustomToken(raw)) { tokens.push(CUSTOM_PREFIX + normalizeText(customText(raw))); continue; }
    const id = canonicalId(raw);
    if (id) { tokens.push(id); continue; }
    errors.push(`Unknown allergen: ${raw}. Use the shared allergen list.`);
  }
  return { tokens: [...new Set(tokens)], errors };
}

/**
 * Normalize severity details to pair with a token list:
 * [{ allergen: <match token>, severity }] with invalid severities
 * dropped to 'moderate' only when the allergen itself is valid —
 * details for allergens not in the token list are discarded.
 */
function normalizeDetails(details, tokens) {
  const wanted = new Set(tokens.map((t) => matchToken(t)));
  const out = [];
  for (const d of Array.isArray(details) ? details : []) {
    if (!d || typeof d !== 'object') continue;
    const raw = d.allergen != null ? d.allergen : d.custom;
    if (raw == null) continue;
    let token = null;
    if (d.custom || (typeof raw === 'string' && !canonicalId(raw) && !isCustomToken(raw))) {
      token = customToken(raw);
    } else {
      token = matchToken(raw);
    }
    if (!token || !wanted.has(token)) continue;
    out.push({ allergen: token, severity: SEVERITIES.includes(d.severity) ? d.severity : 'moderate' });
  }
  return out;
}

/** Human-readable label for a stored token, in a language. */
function labelFor(token, lang) {
  const c = classifyTag(token);
  if (c.kind === 'canonical') {
    const row = ALLERGENS.find((a) => a.id === c.id);
    return row ? (lang === 'es' ? row.es : row.en) : c.id;
  }
  if (c.kind === 'custom') return c.text;
  return c.raw;
}

module.exports = {
  ALLERGENS,
  ALLERGEN_IDS,
  EXACT_ALIASES,
  CUSTOM_PREFIX,
  SEVERITIES,
  normalizeText,
  canonicalId,
  isCustomToken,
  customToken,
  customText,
  classifyTag,
  matchToken,
  normalizeSubmittedList,
  normalizeDetails,
  labelFor,
};
