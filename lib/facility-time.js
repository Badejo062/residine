'use strict';
/**
 * ResiDine Phase 1 (RD-140): facility time zone + meal hours.
 *
 * The facility's IANA time zone and each meal period's start/cutoff
 * live on facility_settings (additive columns `timezone` and
 * `meal_hours`). Displayed times and the missed-meal check use the
 * facility zone; a meal is flagged missed only after that meal's
 * cutoff in facility time. When the settings are unset, the defaults
 * below apply (the facility's previous behavior: the server's UTC
 * date), so nothing changes for a facility that never sets them.
 */
const PERIODS = ['breakfast', 'lunch', 'dinner'];
const DEFAULT_TIMEZONE = 'UTC';
const DEFAULT_MEAL_HOURS = {
  breakfast: { start: '07:00', cutoff: '09:30' },
  lunch: { start: '11:30', cutoff: '13:30' },
  dinner: { start: '17:00', cutoff: '19:30' },
};

function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch { return false; }
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
function isValidHHMM(v) { return typeof v === 'string' && HHMM.test(v); }

/**
 * Validate a submitted meal_hours object. Returns
 * { value } (a complete, normalized object) or { error }.
 * Partial submissions merge over the current value.
 */
function normalizeMealHours(input, base) {
  const out = JSON.parse(JSON.stringify(base || DEFAULT_MEAL_HOURS));
  if (input == null) return { value: out };
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'meal_hours must be an object keyed by meal period.' };
  for (const [period, times] of Object.entries(input)) {
    if (!PERIODS.includes(period)) return { error: `Unknown meal period in meal_hours: ${period}.` };
    if (!times || typeof times !== 'object') return { error: `meal_hours.${period} must have start and cutoff times.` };
    for (const key of ['start', 'cutoff']) {
      if (times[key] !== undefined) {
        if (!isValidHHMM(times[key])) return { error: `meal_hours.${period}.${key} must be a 24-hour HH:MM time.` };
        out[period][key] = times[key];
      }
    }
    if (out[period].cutoff <= out[period].start) {
      return { error: `meal_hours.${period}: the cutoff must be after the start.` };
    }
  }
  return { value: out };
}

/** Effective { timezone, meal_hours } from a raw settings row. */
function effective(settingsRow) {
  const row = settingsRow || {};
  const timezone = isValidTimeZone(row.timezone) ? row.timezone : DEFAULT_TIMEZONE;
  const merged = normalizeMealHours(row.meal_hours && typeof row.meal_hours === 'object' ? row.meal_hours : null, DEFAULT_MEAL_HOURS);
  return { timezone, meal_hours: merged.value || DEFAULT_MEAL_HOURS };
}

/** Wall-clock parts of `date` in `tz`: { dateStr: 'YYYY-MM-DD', minutes: minutes since midnight }. */
function zonedParts(date, tz) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const parts = {};
  for (const p of fmt.formatToParts(date)) parts[p.type] = p.value;
  return {
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

function hhmmToMinutes(v) {
  const [h, m] = String(v).split(':').map(Number);
  return h * 60 + m;
}

/**
 * Missed-meal rule: the meal is 'missed' only once the facility-local
 * time is past that period's cutoff. Returns
 * { state: 'before'|'serving'|'missed', cutoff, timezone, local_date }.
 */
function mealState(settingsRow, period, now = new Date()) {
  const { timezone, meal_hours } = effective(settingsRow);
  const hours = meal_hours[period] || DEFAULT_MEAL_HOURS[period] || { start: '00:00', cutoff: '23:59' };
  const local = zonedParts(now, timezone);
  const state = local.minutes < hhmmToMinutes(hours.start) ? 'before'
    : local.minutes <= hhmmToMinutes(hours.cutoff) ? 'serving' : 'missed';
  return { state, cutoff: hours.cutoff, start: hours.start, timezone, local_date: local.dateStr };
}

/**
 * Phase 4 (RD-175): birthdays. A resident's birthday month/day comes
 * from the full birth_date when one is on file; otherwise from the
 * month/day-only fields (birth_month / birth_day) — many facilities
 * record the celebration day without a birth year. The year is only
 * ever used to compute a turning age, and only when it is known.
 * Returns { month, day, year|null } or null.
 */
function birthdayMonthDay(resident) {
  if (!resident) return null;
  if (resident.birth_date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(resident.birth_date));
    if (m) return { month: Number(m[2]), day: Number(m[3]), year: Number(m[1]) };
  }
  const month = Number(resident.birth_month);
  const day = Number(resident.birth_day);
  if (Number.isInteger(month) && month >= 1 && month <= 12
    && Number.isInteger(day) && day >= 1 && day <= 31) {
    return { month, day, year: null };
  }
  return null;
}

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
/** A submitted month/day pair is real (Feb 29 allowed — leap babies celebrate). */
function isValidBirthMonthDay(month, day) {
  return Number.isInteger(month) && Number.isInteger(day)
    && month >= 1 && month <= 12 && day >= 1 && day <= DAYS_IN_MONTH[month - 1];
}

/** Is the resident's birthday today, in facility-local time? */
function isBirthdayToday(resident, settingsRow, now = new Date()) {
  const bd = birthdayMonthDay(resident);
  if (!bd) return false;
  const { timezone } = effective(settingsRow);
  const local = zonedParts(now, timezone).dateStr;
  return Number(local.slice(5, 7)) === bd.month && Number(local.slice(8, 10)) === bd.day;
}

/**
 * The next birthday for each resident within `days` days (inclusive
 * of today), in facility-local time, soonest first. Year wrap is
 * handled (a January birthday seen from late December appears). A
 * Feb 29 birthday is listed only in years where Feb 29 exists.
 * turning_age is null unless the birth year is on file.
 */
function upcomingBirthdays(residents, settingsRow, now = new Date(), days = 30) {
  const { timezone } = effective(settingsRow);
  const todayStr = zonedParts(now, timezone).dateStr;
  const [ty, tm, td] = todayStr.split('-').map(Number);
  const todayUtc = Date.UTC(ty, tm - 1, td);
  const out = [];
  for (const r of residents || []) {
    if (!r || r.is_active === false || r.active === false) continue;
    const bd = birthdayMonthDay(r);
    if (!bd) continue;
    for (const year of [ty, ty + 1]) {
      const occ = Date.UTC(year, bd.month - 1, bd.day);
      const occDate = new Date(occ);
      if (occDate.getUTCMonth() !== bd.month - 1 || occDate.getUTCDate() !== bd.day) continue;
      const diff = Math.round((occ - todayUtc) / 86400000);
      if (diff >= 0 && diff <= days) {
        out.push({
          resident_id: r.id,
          name: `${r.first_name} ${r.last_name}`,
          apartment_number: r.apartment_number,
          date: occDate.toISOString().slice(0, 10),
          days_until: diff,
          turning_age: bd.year ? year - bd.year : null,
        });
        break;
      }
    }
  }
  return out.sort((a, b) => a.days_until - b.days_until || a.name.localeCompare(b.name));
}

module.exports = {
  PERIODS,
  DEFAULT_TIMEZONE,
  DEFAULT_MEAL_HOURS,
  isValidTimeZone,
  isValidHHMM,
  normalizeMealHours,
  effective,
  zonedParts,
  hhmmToMinutes,
  mealState,
  birthdayMonthDay,
  isValidBirthMonthDay,
  isBirthdayToday,
  upcomingBirthdays,
};
