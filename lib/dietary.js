'use strict';
const allergens = require('./allergens');
const iddsi = require('./iddsi');
/**
 * ResiDine dietary safety rules.
 *
 * Phase 2 (RD-148): every item on every send path is assessed to
 * one of three levels, server-side, here — never only in the
 * browser (the browser mirror in public/viewkit.js shows the same
 * levels while an order is built; this module is the final word):
 *
 *   green  — safe on everything that could be checked;
 *   yellow — a caution: the order may proceed, and the caution and
 *            its reason are shown to the server and recorded on the
 *            order item (safety_level / safety_notes);
 *   red    — blocked: refused server-side unless a manager
 *            overrides it with a recorded reason (see lib/app.js
 *            and the permanent dietary_overrides log).
 *
 * RED rules (each one was a hard stop before Phase 2 and stays one):
 *   - allergen match (shared-list match tokens, lib/allergens.js);
 *   - diet-type conflict (nutrition flags vs the recorded diet);
 *   - legacy texture conflict (dish texture above the resident's
 *     recorded texture on the long-standing scale below);
 *   - IDDSI food: dish level harder (higher number) than the
 *     resident's prescribed food level;
 *   - IDDSI drink: dish drink level different from the resident's
 *     prescribed drink level (thinner is an aspiration risk;
 *     thicker is not what was prescribed — either way it is the
 *     wrong thickness);
 *   - alcohol when the resident is flagged not permitted, or when
 *     facility policy disables alcohol service.
 *
 * YELLOW rules (cautions, never blocks):
 *   - the resident has no dietary record, or the record has never
 *     been reviewed (reviewed_at empty): "Not reviewed" — allergen
 *     safety for this resident is UNKNOWN, not safe, so nothing for
 *     them is ever shown green;
 *   - a comparison had to fall back to a legacy free-text texture
 *     or liquid-thickness value that no manager has mapped to an
 *     IDDSI level yet ("texture not yet mapped");
 *   - the resident has a recorded fluid limit and the item is a
 *     drink: the kitchen must mind the amount served.
 *
 * Effective IDDSI levels resolve structured-field-first: the
 * record's own iddsi_*_level when set, otherwise the manager-
 * confirmed mapping for its legacy text value, otherwise unknown.
 * Legacy text is never auto-mapped (RD-147).
 */

// Texture levels (legacy scale): a resident may only receive items
// at or below their level. Unchanged from Wave 1.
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

function intOrNull(v) {
  return Number.isInteger(v) ? v : null;
}

/**
 * Assess one menu item against one resident's dietary profile.
 * @param {object|null} dietary  resident_dietary row (null = no profile on file)
 * @param {object} item          menu_items row
 * @param {object} settings      facility settings row ({ alcohol_enabled })
 * @param {object} [ctx]         { mappings: {food, liquid} (Map or plain object), guest: boolean }
 * @returns {{level: 'green'|'yellow'|'red', reviewed: boolean,
 *            conflicts: Array<{type: string, severity: 'red'|'yellow', detail: string}>}}
 * Conflicts are ordered reds first (in the historical rule order),
 * then yellows, so conflicts[0] is always the most serious reason.
 */
function assessItem(dietary, item, settings, ctx = {}) {
  const conflicts = [];
  const red = (type, detail) => conflicts.push({ type, severity: 'red', detail });
  const yellow = (type, detail) => conflicts.push({ type, severity: 'yellow', detail });
  const guest = !!ctx.guest;
  const maps = ctx.mappings || {};
  const d = dietary || {};
  const kind = iddsi.itemKind(item);
  const isAlcohol = String(item.category || '').toLowerCase() === 'alcohol';

  // Facility alcohol policy applies to everyone, guests included.
  if (isAlcohol && settings && settings.alcohol_enabled === false) {
    red('facility-policy', 'Alcohol service is disabled by facility policy.');
  }
  if (guest) {
    return finish(conflicts, true);
  }

  const reviewed = Boolean(dietary && dietary.reviewed_at);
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
      red('allergen', `${item.name} contains ${allergen}, which is a recorded allergy for this resident.`);
    }
  }

  const dietType = String(d.diet_type || 'regular').toLowerCase();
  const badFlags = DIET_CONFLICTS[dietType] || [];
  for (const flag of item.nutrition_flags || []) {
    if (badFlags.includes(flag)) {
      red('diet', `${item.name} is flagged ${flag}, which conflicts with this resident's ${dietType} diet.`);
    }
  }

  if (kind === 'food') {
    // The legacy texture hard stop, exactly as it has always run.
    if (textureLevel(item.texture) > textureLevel(d.texture)) {
      red('texture', `${item.name} is served ${item.texture || 'regular'} texture, but this resident's texture is ${d.texture || 'regular'}.`);
    }
    // IDDSI food comparison, when both sides resolve to a level.
    const resLevel = intOrNull(d.iddsi_food_level) !== null
      ? d.iddsi_food_level
      : iddsi.mapGet(maps.food, iddsi.normalizeValue(d.texture || ''));
    const dishLevel = intOrNull(item.iddsi_level) !== null
      ? item.iddsi_level
      : iddsi.mapGet(maps.food, iddsi.normalizeValue(item.texture || ''));
    if (resLevel !== null && dishLevel !== null) {
      if (dishLevel > resLevel) {
        red('iddsi-texture', `${item.name} is IDDSI food level ${dishLevel}, but this resident's prescribed food level is ${resLevel} — the dish is harder than the resident can safely manage.`);
      }
    } else if (dietary) {
      // The comparison had to fall back to a legacy value nobody
      // has mapped yet. (A resident with no record at all is
      // covered by the not-reviewed caution below instead.)
      const missing = [];
      if (resLevel === null) missing.push(`the resident's texture "${d.texture || 'regular'}"`);
      if (dishLevel === null) missing.push(`the dish's texture "${item.texture || 'regular'}"`);
      yellow('texture-unmapped', `Texture not yet mapped to IDDSI: ${missing.join(' and ')} ${missing.length > 1 ? 'have' : 'has'} not been confirmed by a manager, so this item's texture safety is a caution, not a confirmed safe.`);
    }
  } else {
    // Drinks: the resident's prescribed thickness, when one is
    // recorded (structured level, or a mapped liquid-thickness
    // value). No recorded need = drinks are unrestricted.
    const resDrink = intOrNull(d.iddsi_drink_level) !== null
      ? d.iddsi_drink_level
      : (d.liquid_thickness
        ? iddsi.mapGet(maps.liquid, iddsi.normalizeValue(d.liquid_thickness))
        : null);
    const hasDrinkNeed = intOrNull(d.iddsi_drink_level) !== null || Boolean(d.liquid_thickness);
    if (hasDrinkNeed) {
      const dishDrink = intOrNull(item.iddsi_level);
      if (resDrink !== null && dishDrink !== null) {
        if (dishDrink !== resDrink) {
          red('iddsi-drink', `${item.name} is IDDSI drink level ${dishDrink}, but this resident's prescribed drink level is ${resDrink} — the thickness is wrong for this resident.`);
        }
      } else {
        const missing = [];
        if (resDrink === null) missing.push(`the resident's liquid thickness "${d.liquid_thickness}" has not been mapped to an IDDSI drink level`);
        if (dishDrink === null) missing.push(`${item.name} has no IDDSI drink level recorded`);
        yellow('liquid-unmapped', `Drink thickness not confirmed: ${missing.join(' and ')}.`);
      }
    }
    if (d.fluid_limit) {
      yellow('fluid-limit', `This resident has a fluid limit (${d.fluid_limit}) — mind the amount of ${item.name} served.`);
    }
  }

  if (isAlcohol && d.alcohol_allowed === false) {
    red('alcohol-restricted', 'This resident is flagged as not permitted alcohol (facility record).');
  }

  if (!reviewed) {
    yellow('not-reviewed', dietary
      ? "This resident's dietary record has not been reviewed yet — allergen safety is unknown, not confirmed safe."
      : 'This resident has no dietary record on file — dietary safety has not been reviewed, so allergen safety is unknown, not confirmed safe.');
  }

  return finish(conflicts, reviewed);
}

function finish(conflicts, reviewed) {
  const level = conflicts.some((c) => c.severity === 'red')
    ? 'red'
    : conflicts.length ? 'yellow' : 'green';
  return { level, reviewed, conflicts };
}

/**
 * Assess a whole order: items are per seat; each item is assessed
 * against the dietary profile of the resident in that seat. Guest
 * seats have no profile, so only the facility alcohol policy
 * applies to them.
 * @returns {Array<{seat_id, seat_number, resident_id, menu_item_id,
 *   item_name, level, conflicts}>} only non-green entries
 */
function assessOrder(seats, dietaryBySeat, items, settings, ctx = {}) {
  const seatById = new Map(seats.map((s) => [s.id, s]));
  const out = [];
  for (const entry of items) {
    const seat = seatById.get(entry.seat_id);
    if (!seat) continue;
    const guest = !seat.resident_id;
    const dietary = guest ? null : dietaryBySeat[seat.resident_id] || null;
    const result = assessItem(dietary, entry.item, settings, { ...ctx, guest });
    if (result.level !== 'green') {
      out.push({
        seat_id: entry.seat_id,
        seat_number: seat.seat_number,
        resident_id: seat.resident_id || null,
        menu_item_id: entry.item.id,
        item_name: entry.item.name,
        level: result.level,
        conflicts: result.conflicts,
      });
    }
  }
  return out;
}

/**
 * Wave 1–Phase 1 shape, kept for every existing caller: an item is
 * "blocked" when its assessment is red, and `conflicts` carries the
 * full conflict list (reds first).
 */
function evaluateItem(dietary, item, settings, ctx = {}) {
  const r = assessItem(dietary, item, settings, ctx);
  return { blocked: r.level === 'red', level: r.level, conflicts: r.conflicts };
}

/** Red entries only, in the historical blocked-entry shape. */
function evaluateOrder(seats, dietaryBySeat, items, settings, ctx = {}) {
  return assessOrder(seats, dietaryBySeat, items, settings, ctx)
    .filter((e) => e.level === 'red');
}

module.exports = { assessItem, assessOrder, evaluateItem, evaluateOrder, TEXTURE_LEVELS, DIET_CONFLICTS };
