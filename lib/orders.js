'use strict';
/**
 * ResiDine order lifecycle and party rules.
 *
 * Status flow: sent -> preparing -> ready -> served (cancelled is a
 * terminal side-exit). Kitchen advances sent/preparing; the server who
 * owns the order marks it served; a manager may cancel at any open stage.
 * Recall reopens a ready or served ticket back to preparing for
 * corrections (kitchen or manager), matching the KDS recall pattern.
 */

const TRANSITIONS = [
  { from: 'sent', to: 'preparing', roles: ['kitchen', 'manager'] },
  { from: 'preparing', to: 'ready', roles: ['kitchen', 'manager'] },
  // Dine-in orders finish at the table: ready -> served.
  { from: 'ready', to: 'served', roles: ['server', 'manager'], orderTypes: ['dine_in'] },
  // In-room / tray orders (backlog B-06) have their own delivery flow:
  // ready -> out_for_delivery -> delivered. They never use "served".
  { from: 'ready', to: 'out_for_delivery', roles: ['server', 'manager'], orderTypes: ['in_room'] },
  { from: 'out_for_delivery', to: 'delivered', roles: ['server', 'manager'], orderTypes: ['in_room'] },
  { from: 'sent', to: 'cancelled', roles: ['server', 'manager'] },
  { from: 'preparing', to: 'cancelled', roles: ['manager'] },
  { from: 'ready', to: 'cancelled', roles: ['manager'] },
];

const RECALL = [
  { from: 'ready', to: 'preparing', roles: ['kitchen', 'manager'] },
  { from: 'served', to: 'preparing', roles: ['kitchen', 'manager'] },
];

function canTransition(order, to, actor) {
  const rule = TRANSITIONS.find((t) => t.from === order.status && t.to === to);
  if (!rule) return { ok: false, reason: `An order that is ${order.status} cannot move to ${to}.` };
  const orderType = order.order_type || 'dine_in';
  if (rule.orderTypes && !rule.orderTypes.includes(orderType)) {
    return { ok: false, reason: `A ${orderType === 'in_room' ? 'in-room' : 'dine-in'} order cannot move to ${to}.` };
  }
  if (!rule.roles.includes(actor.role)) {
    return { ok: false, reason: `A ${actor.role} cannot move an order from ${order.status} to ${to}.` };
  }
  if ((to === 'served' || to === 'delivered') && actor.role === 'server' && order.server_id !== actor.id) {
    return { ok: false, reason: 'Only the server who sent this order can complete its delivery.' };
  }
  if (to === 'cancelled' && actor.role === 'server' && order.server_id !== actor.id) {
    return { ok: false, reason: 'A server can only cancel their own orders.' };
  }
  return { ok: true };
}

function canRecall(order, actor) {
  const rule = RECALL.find((t) => t.from === order.status);
  if (!rule) return { ok: false, reason: `An order that is ${order.status} cannot be recalled.` };
  if (!rule.roles.includes(actor.role)) {
    return { ok: false, reason: `A ${actor.role} cannot recall tickets.` };
  }
  return { ok: true, to: rule.to };
}

/**
 * Validate party seats: at least one seat, no maximum — a party table
 * (five seats upward) grows as far as the server keeps adding seats.
 * Seat numbers are unique positive integers, and every seat is a
 * resident or carries a guest label.
 */
function validatePartySeats(seats) {
  const errors = [];
  if (!Array.isArray(seats) || seats.length < 1) errors.push('A party needs at least one seat.');
  const seen = new Set();
  for (const seat of seats || []) {
    if (!Number.isInteger(seat.seat_number) || seat.seat_number < 1) {
      errors.push(`Seat number ${seat.seat_number} is not a valid seat number (seats start at 1).`);
    }
    if (seen.has(seat.seat_number)) errors.push(`Seat ${seat.seat_number} appears twice.`);
    seen.add(seat.seat_number);
    if (!seat.resident_id && !(seat.guest_label && String(seat.guest_label).trim())) {
      errors.push(`Seat ${seat.seat_number} needs a resident or a guest label.`);
    }
  }
  return errors;
}

/**
 * Coursing (Wave 4): course 1 fires immediately when the order is sent;
 * every later course starts held and reaches the kitchen only when it is
 * fired. An item's course_status is 'fired' or 'held'.
 */
function initialCourseStatus(course) {
  return (course || 1) <= 1 ? 'fired' : 'held';
}

/**
 * Split an order's items into checks (Wave 4). Resident seats are grouped
 * into one check per resident; every guest seat is its own check so a
 * guest can be charged separately. Amounts use the price snapshot stored
 * on each order item at send time.
 * @returns {Array<{check_key, label, kind, resident_id, seat_ids, items, total_cents}>}
 */
function splitChecks(order, items, seats) {
  const seatById = new Map(seats.map((s) => [s.id, s]));
  const checks = new Map();
  for (const it of items) {
    const seat = seatById.get(it.seat_id);
    if (!seat) continue;
    let key; let label; let kind; let residentId = null;
    if (seat.resident_id) {
      key = `resident:${seat.resident_id}`;
      label = it.resident_name || 'Resident';
      kind = 'resident';
      residentId = seat.resident_id;
    } else {
      key = `seat:${seat.id}`;
      label = seat.guest_label || `Guest (seat ${seat.seat_number})`;
      kind = 'guest';
    }
    if (!checks.has(key)) {
      checks.set(key, { check_key: key, label, kind, resident_id: residentId, seat_ids: [], items: [], total_cents: 0 });
    }
    const check = checks.get(key);
    if (!check.seat_ids.includes(seat.id)) check.seat_ids.push(seat.id);
    check.items.push(it);
    check.total_cents += (it.price_cents || 0) * (it.quantity || 1);
  }
  return [...checks.values()];
}

/** Ticket age escalation bands used by the kitchen display (minutes).
 *  Phase 3 (RD-161): the thresholds are facility settings
 *  (kitchen_warn_minutes / kitchen_late_minutes); the defaults are
 *  the values this function has always used. */
const DEFAULT_AGE_THRESHOLDS = { warn: 10, late: 20 };
function ageBand(sentAt, now = new Date(), thresholds = DEFAULT_AGE_THRESHOLDS) {
  const warn = thresholds && Number.isFinite(thresholds.warn) ? thresholds.warn : DEFAULT_AGE_THRESHOLDS.warn;
  const late = thresholds && Number.isFinite(thresholds.late) ? thresholds.late : DEFAULT_AGE_THRESHOLDS.late;
  const minutes = (now - new Date(sentAt)) / 60000;
  if (minutes >= late) return 'late';
  if (minutes >= warn) return 'aging';
  return 'fresh';
}

/**
 * Phase 3 (RD-160): kitchen UNDO — reverse the last genuine status
 * change on an order that has not already been undone. Only the two
 * kitchen working transitions are undoable: sent -> preparing and
 * preparing -> ready. Anything else (a serve, a delivery step, a
 * cancel, a recall) is refused with a plain reason: recall already
 * owns "reopen a ready or served ticket", and a completion at the
 * table is not the kitchen's to take back.
 *
 * The walk-back model: each undo entry in the history cancels the
 * genuine change it reversed, so the EFFECTIVE history is the
 * genuine entries with one popped per undo. Undo always targets
 * the last effective change — undoing ready → preparing and then
 * undoing again reaches preparing → sent, and at 'sent' there is
 * nothing left to undo. An undo can therefore never act as a redo.
 */
const UNDO_PAIRS = [
  { from: 'sent', to: 'preparing' },
  { from: 'preparing', to: 'ready' },
];
function canUndo(order, actor) {
  if (!['kitchen', 'manager'].includes(actor.role)) {
    return { ok: false, reason: `A ${actor.role} cannot undo a kitchen status change.` };
  }
  const history = Array.isArray(order.status_history) ? order.status_history : [];
  const effective = [];
  for (const h of history) {
    if (h && h.undo) effective.pop();
    else effective.push(h);
  }
  if (effective.length < 2) {
    return { ok: false, reason: 'There is no recorded status change to undo on this order.' };
  }
  const last = effective[effective.length - 1];
  const prev = effective[effective.length - 2];
  if (!last || last.status !== order.status || !prev) {
    return { ok: false, reason: 'The recorded history does not line up with this order’s current status, so there is nothing safe to undo.' };
  }
  if (last.recall) {
    return { ok: false, reason: 'The last change was a recall, which has its own flow — mark the ticket ready again when it is done.' };
  }
  const pair = UNDO_PAIRS.find((p) => p.from === prev.status && p.to === last.status);
  if (!pair) {
    return { ok: false, reason: `The last change (${prev.status} → ${last.status}) cannot be undone.` };
  }
  return { ok: true, from: last.status, to: prev.status };
}

module.exports = { canTransition, canRecall, canUndo, validatePartySeats, ageBand, initialCourseStatus, splitChecks, DEFAULT_AGE_THRESHOLDS };
