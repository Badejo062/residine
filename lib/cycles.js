'use strict';
/**
 * ResiDine menu cycle planner (Wave 9, the MealSuite pattern).
 *
 * A menu cycle is a rotating menu: the manager defines a cycle length
 * in weeks (1–6) and a start date, then assigns existing menu items to
 * slots keyed by day-of-cycle + meal period. Any calendar date maps to
 * exactly one day of the cycle:
 *
 *   day_index = (days from start_date to date) mod (length_weeks * 7)
 *
 * with negative differences wrapped into the cycle, so dates before the
 * start date still resolve. Week rollover is therefore exact: the date
 * one full cycle after the start date resolves to day 0 again.
 *
 * This module is pure date/slot math — no store access — so the
 * resolution rules are unit-testable. The API layer (lib/app.js) loads
 * the cycle and its slots and applies the result.
 */

const PERIODS = ['breakfast', 'lunch', 'dinner'];
const MIN_CYCLE_WEEKS = 1;
const MAX_CYCLE_WEEKS = 6;

function isValidLengthWeeks(value) {
  return Number.isInteger(value) && value >= MIN_CYCLE_WEEKS && value <= MAX_CYCLE_WEEKS;
}

function isValidDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Milliseconds at UTC midnight for a YYYY-MM-DD string (or NaN). */
function utcMidnight(dateStr) {
  return new Date(`${dateStr}T00:00:00Z`).getTime();
}

function totalDays(cycle) {
  return (cycle && Number.isInteger(cycle.length_weeks) ? cycle.length_weeks : 1) * 7;
}

/**
 * Day-of-cycle (0-based) for a calendar date, or null when either date
 * is unusable. Dates before the start date wrap backwards into the
 * cycle (the menu that will be served when the cycle reaches them).
 */
function dayIndexFor(cycle, dateStr) {
  if (!cycle || !isValidDateString(cycle.start_date) || !isValidDateString(dateStr)) return null;
  const total = totalDays(cycle);
  const diffDays = Math.round((utcMidnight(dateStr) - utcMidnight(cycle.start_date)) / 86400000);
  return ((diffDays % total) + total) % total;
}

/** Position detail for a date: day index, 1-based week, 0-based weekday. */
function positionFor(cycle, dateStr) {
  const idx = dayIndexFor(cycle, dateStr);
  if (idx === null) return null;
  const total = totalDays(cycle);
  return {
    day_index: idx,
    week: Math.floor(idx / 7) + 1,
    weekday: idx % 7,
    total_days: total,
    total_weeks: total / 7,
    // The real calendar weekday of the date itself (for preview copy).
    weekday_name: new Date(utcMidnight(dateStr)).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }),
  };
}

/**
 * Resolve the effective menu item ids for a date from a cycle's slots.
 * @param {Array} slots  menu_cycle_slots rows for the cycle
 * @returns {{position: object, byPeriod: {breakfast: string[], lunch: string[], dinner: string[]}} | null}
 *   byPeriod lists item ids in slot order for the resolved day.
 */
function itemsForDate(slots, cycle, dateStr) {
  const position = positionFor(cycle, dateStr);
  if (!position) return null;
  const byPeriod = { breakfast: [], lunch: [], dinner: [] };
  const daySlots = (slots || [])
    .filter((s) => s.day_index === position.day_index && PERIODS.includes(s.meal_period))
    .sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0));
  // De-duped per period: a dish assigned twice to one slot is served
  // once. (The database also enforces this with a unique constraint;
  // the pure resolver does not rely on it.)
  const seen = { breakfast: new Set(), lunch: new Set(), dinner: new Set() };
  for (const s of daySlots) {
    if (seen[s.meal_period].has(s.menu_item_id)) continue;
    seen[s.meal_period].add(s.menu_item_id);
    byPeriod[s.meal_period].push(s.menu_item_id);
  }
  return { position, byPeriod };
}

/** The calendar date (YYYY-MM-DD) of a day-of-cycle, for planner labels. */
function dateForDayIndex(cycle, dayIndex) {
  if (!cycle || !isValidDateString(cycle.start_date) || !Number.isInteger(dayIndex)) return null;
  const d = new Date(utcMidnight(cycle.start_date) + dayIndex * 86400000);
  return d.toISOString().slice(0, 10);
}

module.exports = {
  PERIODS,
  MIN_CYCLE_WEEKS,
  MAX_CYCLE_WEEKS,
  isValidLengthWeeks,
  isValidDateString,
  totalDays,
  dayIndexFor,
  positionFor,
  itemsForDate,
  dateForDayIndex,
};
