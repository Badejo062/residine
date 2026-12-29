'use strict';
/**
 * ResiDine meal plan rules (Wave 2, the FullCount pattern).
 *
 * A resident may hold one plan account. Three plan types are supported:
 *   - credits: the balance is money, stored as integer cents; an item
 *     costs its menu price (price_cents).
 *   - meals:   the balance is a count of meals for the period; an item
 *     costs its plan_cost_units (an entrée is normally 1, a beverage 0).
 *   - points:  the balance is a count of points; an item costs its
 *     plan_cost_units.
 *
 * Eligibility is enforced at ordering time, server-side, in exactly the
 * same send path as the dietary hard stops:
 *   - an item flagged plan_eligible = false can never be charged to a
 *     plan (hard stop, manager override possible, audit-logged);
 *   - if the order would take the balance below zero and the plan's
 *     overage_policy is "block", the order is stopped (manager override
 *     possible, audit-logged);
 *   - if overage_policy is "allow", the charge goes through, the balance
 *     may go negative, and the overage portion is recorded as its own
 *     ledger row so a manager can see it and bill it per facility policy.
 *
 * Guests never charge a resident plan. Guest seats are charged through
 * split checks (Wave 4) instead.
 */

function itemPlanCost(item, plan) {
  if (!plan) return 0;
  if (plan.plan_type === 'credits') return item.price_cents || 0;
  return item.plan_cost_units != null ? item.plan_cost_units : 1;
}

function formatBalance(account, plan) {
  if (!account || !plan) return null;
  if (plan.plan_type === 'credits') return `$${(account.balance / 100).toFixed(2)}`;
  return `${account.balance} ${plan.plan_type === 'meals' ? 'meals' : 'points'}`;
}

/**
 * Evaluate plan charges for a whole order.
 * @param {Array} seats               party_seats rows
 * @param {object} accountsByResident resident_id -> resident_plan_accounts row|null
 * @param {object} plansById          plan_id -> meal_plans row
 * @param {Array} entries             [{seat_id, item, raw}] as in lib/app.js
 * @returns {{charges: Array, blocked: Array}}
 *   charges: [{resident_id, account, plan, total, overage, perItem: Map<entryIndex, cost>}]
 *   blocked: same shape as dietary.evaluateOrder blocked entries.
 */
function evaluatePlanCharges(seats, accountsByResident, plansById, entries) {
  const seatById = new Map(seats.map((s) => [s.id, s]));
  const blocked = [];
  const perResident = new Map();

  entries.forEach((entry, idx) => {
    const seat = seatById.get(entry.seat_id);
    if (!seat || !seat.resident_id) return; // guests never touch a plan
    const account = accountsByResident[seat.resident_id] || null;
    if (!account) return; // no plan on file: nothing to charge or block
    const plan = plansById[account.plan_id] || null;
    if (!plan || plan.active === false) return;
    if (entry.item.plan_eligible === false) {
      blocked.push({
        seat_id: entry.seat_id,
        seat_number: seat.seat_number,
        resident_id: seat.resident_id,
        menu_item_id: entry.item.id,
        item_name: entry.item.name,
        conflicts: [{
          type: 'plan-ineligible',
          detail: `${entry.item.name} is not eligible under this resident's meal plan (${plan.name}).`,
        }],
      });
      return;
    }
    const cost = itemPlanCost(entry.item, plan) * (entry.raw.quantity || 1);
    if (!perResident.has(seat.resident_id)) {
      perResident.set(seat.resident_id, { resident_id: seat.resident_id, account, plan, total: 0, perItem: new Map() });
    }
    const rec = perResident.get(seat.resident_id);
    rec.total += cost;
    rec.perItem.set(idx, cost);
  });

  const charges = [];
  for (const rec of perResident.values()) {
    const overage = Math.max(0, rec.total - Math.max(0, rec.account.balance));
    if (rec.total > rec.account.balance && rec.plan.overage_policy === 'block') {
      const seat = seats.find((s) => s.resident_id === rec.resident_id);
      blocked.push({
        seat_id: seat ? seat.id : null,
        seat_number: seat ? seat.seat_number : null,
        resident_id: rec.resident_id,
        menu_item_id: null,
        item_name: 'Meal plan',
        conflicts: [{
          type: 'plan-balance',
          detail: `This order costs ${rec.total} but the resident's ${rec.plan.name} balance is ${rec.account.balance}. The plan blocks overages.`,
        }],
      });
      continue;
    }
    charges.push({ ...rec, overage });
  }
  return { charges, blocked };
}

module.exports = { itemPlanCost, formatBalance, evaluatePlanCharges };
