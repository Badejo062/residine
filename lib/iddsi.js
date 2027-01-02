'use strict';
/**
 * ResiDine Phase 2 (RD-147): IDDSI levels and the legacy-texture
 * mapping.
 *
 * IDDSI (International Dysphagia Diet Standardisation Initiative)
 * describes food textures and drink thickness on two numbered
 * scales:
 *
 *   Food:  3 Liquidised · 4 Puréed · 5 Minced & Moist ·
 *          6 Soft & Bite-Sized · 7 Easy to Chew / Regular
 *   Drink: 0 Thin · 1 Slightly Thick · 2 Mildly Thick ·
 *          3 Moderately Thick · 4 Extremely Thick
 *
 * (IDDSI levels 0–2 also exist on the food scale for drinks-like
 * foods; ResiDine's menu models drinks by category, so a dish is
 * assessed on the food scale or the drink scale according to its
 * category — see itemKind.)
 *
 * Structured IDDSI fields live on the dietary record
 * (iddsi_food_level / iddsi_drink_level) and on each dish
 * (iddsi_level, interpreted by category). The older free-text
 * values (a resident's `texture`, a dish's `texture`, a resident's
 * `liquid_thickness`) are NEVER auto-mapped to a level: a manager
 * confirms each value's level by hand on the Settings IDDSI
 * mapping screen, and the assignment is stored in the
 * `iddsi_mappings` table. Until a value is mapped, any safety
 * comparison that would have to rely on it reports a caution
 * (yellow), never a silent green — see lib/dietary.js.
 */

const FOOD_LEVELS = [
  { level: 3, en: 'Liquidised', es: 'Licuado' },
  { level: 4, en: 'Puréed', es: 'Puré' },
  { level: 5, en: 'Minced & Moist', es: 'Picado y húmedo' },
  { level: 6, en: 'Soft & Bite-Sized', es: 'Suave y en trozos pequeños' },
  { level: 7, en: 'Easy to Chew / Regular', es: 'Fácil de masticar / Regular' },
];
const DRINK_LEVELS = [
  { level: 0, en: 'Thin', es: 'Líquido (sin espesar)' },
  { level: 1, en: 'Slightly Thick', es: 'Ligeramente espeso' },
  { level: 2, en: 'Mildly Thick', es: 'Moderadamente espeso (suave)' },
  { level: 3, en: 'Moderately Thick', es: 'Moderadamente espeso' },
  { level: 4, en: 'Extremely Thick', es: 'Extremadamente espeso' },
];
const FOOD_LEVEL_IDS = FOOD_LEVELS.map((l) => l.level);
const DRINK_LEVEL_IDS = DRINK_LEVELS.map((l) => l.level);

// Menu categories that are served as drinks. Everything else is
// assessed on the food scale.
const DRINK_CATEGORIES = ['beverage', 'alcohol'];

function itemKind(item) {
  return DRINK_CATEGORIES.includes(String((item && item.category) || '').toLowerCase()) ? 'drink' : 'food';
}

function isValidFoodLevel(v) { return Number.isInteger(v) && FOOD_LEVEL_IDS.includes(v); }
function isValidDrinkLevel(v) { return Number.isInteger(v) && DRINK_LEVEL_IDS.includes(v); }
function isValidLevelForKind(kind, v) {
  return kind === 'drink' ? isValidDrinkLevel(v) : isValidFoodLevel(v);
}

/** Display label for a level on a scale, in a language. */
function labelFor(kind, level, lang) {
  const list = kind === 'drink' ? DRINK_LEVELS : FOOD_LEVELS;
  const row = list.find((l) => l.level === level);
  if (!row) return null;
  return `IDDSI ${row.level} — ${lang === 'es' ? row.es : row.en}`;
}

/**
 * Build the lookup the safety engine consumes from iddsi_mappings
 * rows: { food: Map<normalizedValue, level>, liquid: Map<...> }.
 * Keys are normalized (trimmed, lowercased, single-spaced) so a
 * stored value and a record value written with different casing
 * still meet — the VALUE is what the manager mapped, not its
 * capitalization.
 */
function normalizeValue(raw) {
  return String(raw == null ? '' : raw).trim().toLowerCase().replace(/\s+/g, ' ');
}
function buildMaps(rows) {
  const food = new Map();
  const liquid = new Map();
  for (const r of rows || []) {
    const key = normalizeValue(r.legacy_value);
    if (!key || !Number.isInteger(r.iddsi_level)) continue;
    if (r.kind === 'food' && isValidFoodLevel(r.iddsi_level)) food.set(key, r.iddsi_level);
    if (r.kind === 'liquid' && isValidDrinkLevel(r.iddsi_level)) liquid.set(key, r.iddsi_level);
  }
  return { food, liquid };
}

/** Read a level out of a Map or a plain object (client mirror shape). */
function mapGet(map, key) {
  if (!map || !key) return null;
  if (typeof map.get === 'function') {
    const v = map.get(key);
    return v === undefined ? null : v;
  }
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
}

module.exports = {
  FOOD_LEVELS,
  DRINK_LEVELS,
  FOOD_LEVEL_IDS,
  DRINK_LEVEL_IDS,
  DRINK_CATEGORIES,
  itemKind,
  isValidFoodLevel,
  isValidDrinkLevel,
  isValidLevelForKind,
  labelFor,
  normalizeValue,
  buildMaps,
  mapGet,
};
