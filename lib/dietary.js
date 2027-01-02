'use strict';
const allergens = require('./allergens');
/**
 * ResiDine dietary safety rules.
 *
 * Every conflict produced here is a HARD STOP: the item cannot be sent to
 * the kitchen for that resident unless a manager overrides it, and every
 * override is audit-logged (see lib/app.js). Enforcement happens here on
 * the server side, never only in the browser.
 */

// Texture levels: a resident may only receive items at or below their level.
const TEXTURE_LEVELS = { pureed: 0, 'mechanical soft': 1, regular: 2 };

// Nutrition flags on menu items that conflict with each diet type.
const DIET_CONFLICTS = {
  diabetic: ['high-sugar'],
  'low-sodium': ['high-sodium'],
  renal: ['high-sodium', 'high-potassium'],
  'low-fat': ['high-fat'],
  'heart-healthy': ['high-sodium', 'high-fat'],
};

function textureLevel(texture) {
  const key = String(texture || 'regular').toLowerCase();
  return Object.prototype.hasOwnProperty.call(TEXTURE_LEVELS, key)
    ? TEXTURE_LEVELS[key]
    : TEXTURE_LEVELS.regular;
}

/**
 * Evaluate one menu item against one resident's dietary profile.
 * @param {object|null} dietary  resident_dietary row (null = no profile on file)
 * @param {object} item          menu_items row
 * @param {object} settings      facility settings row ({ alcohol_enabled })
 * @returns {{blocked: boolean, conflicts: Array<{type: string, detail: string}>}}
 */
function evaluateItem(dietary, item, settings) {
  const conflicts = [];
  const d = dietary || {};
  const allergies = (d.allergies || []).map((a) => String(a).toLowerCase());
  const itemAllergens = (item.allergen_tags || []).map((a) => String(a).toLowerCase());

  // Phase 1 (RD-128): allergen matching runs on the shared list's
  // match tokens — canonical ids for the nine FDA allergens,
  // 'custom:<text>' for facility-entered customs, and the normalized
  // raw text for legacy tags — so a pre-migration tag like 'dairy'
  // still blocks a dish tagged 'dairy' while it waits for manual
  // review. The migration never weakens a hard stop.
  const allergyTokens = new Set(allergies.map((a) => allergens.matchToken(a)));
  for (const allergen of itemAllergens) {
    if (allergyTokens.has(allergens.matchToken(allergen))) {
      conflicts.push({
        type: 'allergen',
        detail: `${item.name} contains ${allergen}, which is a recorded allergy for this resident.`,
      });
    }
  }

  const dietType = String(d.diet_type || 'regular').toLowerCase();
  const badFlags = DIET_CONFLICTS[dietType] || [];
  for (const flag of item.nutrition_flags || []) {
    if (badFlags.includes(flag)) {
      conflicts.push({
        type: 'diet',
        detail: `${item.name} is flagged ${flag}, which conflicts with this resident's ${dietType} diet.`,
      });
    }
  }

  if (textureLevel(item.texture) > textureLevel(d.texture)) {
    conflicts.push({
      type: 'texture',
      detail: `${item.name} is served ${item.texture || 'regular'} texture, but this resident's texture is ${d.texture || 'regular'}.`,
    });
  }

  if (String(item.category).toLowerCase() === 'alcohol') {
    if (settings && settings.alcohol_enabled === false) {
      conflicts.push({
        type: 'facility-policy',
        detail: 'Alcohol service is disabled by facility policy.',
      });
    }
    if (d.alcohol_allowed === false) {
      conflicts.push({
        type: 'alcohol-restricted',
        detail: 'This resident is flagged as not permitted alcohol (facility record).',
      });
    }
  }

  return { blocked: conflicts.length > 0, conflicts };
}

/**
 * Evaluate a whole order: items are per seat; each item is checked against
 * the dietary profile of the resident in that seat. Guest seats have no
 * profile, so only the facility alcohol policy applies to them.
 * @returns {Array<{seat_id, menu_item_id, item_name, conflicts}>} only blocked entries
 */
function evaluateOrder(seats, dietaryBySeat, items, settings) {
  const seatById = new Map(seats.map((s) => [s.id, s]));
  const blocked = [];
  for (const entry of items) {
    const seat = seatById.get(entry.seat_id);
    if (!seat) continue;
    const dietary = seat.resident_id ? dietaryBySeat[seat.resident_id] || null : null;
    const result = evaluateItem(dietary, entry.item, settings);
    if (result.blocked) {
      blocked.push({
        seat_id: entry.seat_id,
        seat_number: seat.seat_number,
        resident_id: seat.resident_id || null,
        menu_item_id: entry.item.id,
        item_name: entry.item.name,
        conflicts: result.conflicts,
      });
    }
  }
  return blocked;
}

module.exports = { evaluateItem, evaluateOrder, TEXTURE_LEVELS, DIET_CONFLICTS };
