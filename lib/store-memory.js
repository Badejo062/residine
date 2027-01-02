'use strict';
/**
 * In-memory data store. Used for local development, the demo, and the
 * test suite. Implements exactly the same interface as the Supabase store
 * (lib/store-supabase.js), so the API layer never knows which is live.
 */
const crypto = require('crypto');

const TABLES = [
  'facility_settings', 'staff_accounts', 'sessions', 'residents',
  'resident_dietary', 'resident_favorites', 'menu_items', 'dining_tables',
  'parties', 'party_seats', 'orders', 'order_items', 'shifts', 'audit_log',
  // Waves 2–6 additions
  'meal_plans', 'resident_plan_accounts', 'plan_transactions',
  'preorders', 'preorder_items', 'check_payments', 'handover_notes',
  // Wave 9 additions
  'demo_loads', 'menu_cycles', 'menu_cycle_slots', 'order_feedback',
  // Wave 10 additions
  'password_resets',
  // Wave 15 additions
  'login_challenges', 'totp_recovery_codes',
  // Phase 2 additions
  'iddsi_mappings', 'dietary_overrides', 'allergy_confirmations',
  // Phase 4 additions
  'family_accounts', 'family_sessions', 'family_invites', 'family_consents',
  'family_preferences', 'family_guest_meals', 'reservations', 'facility_events',
];

function createMemoryStore(seedData) {
  const data = {};
  for (const t of TABLES) data[t] = [];
  if (seedData) {
    for (const t of TABLES) {
      if (Array.isArray(seedData[t])) data[t] = seedData[t].map((r) => ({ ...r }));
    }
  }

  function matches(row, filters) {
    return Object.entries(filters || {}).every(([k, v]) => row[k] === v);
  }

  return {
    kind: 'memory',
    async list(table, filters = {}) {
      return data[table].filter((r) => matches(r, filters)).map((r) => ({ ...r }));
    },
    async getById(table, id) {
      const row = data[table].find((r) => r.id === id);
      return row ? { ...row } : null;
    },
    async findOne(table, filters) {
      const row = data[table].find((r) => matches(r, filters));
      return row ? { ...row } : null;
    },
    async insert(table, row) {
      const record = { id: row.id || crypto.randomUUID(), created_at: new Date().toISOString(), ...row };
      data[table].push(record);
      return { ...record };
    },
    async update(table, id, patch) {
      const row = data[table].find((r) => r.id === id);
      if (!row) return null;
      Object.assign(row, patch);
      return { ...row };
    },
    async remove(table, id) {
      const idx = data[table].findIndex((r) => r.id === id);
      if (idx < 0) return false;
      data[table].splice(idx, 1);
      return true;
    },
    async searchResidents(q) {
      const needle = String(q || '').trim().toLowerCase();
      if (!needle) return data.residents.map((r) => ({ ...r }));
      return data.residents
        .filter((r) =>
          r.first_name.toLowerCase().includes(needle) ||
          r.last_name.toLowerCase().includes(needle) ||
          `${r.first_name} ${r.last_name}`.toLowerCase().includes(needle) ||
          String(r.apartment_number).toLowerCase() === needle)
        .map((r) => ({ ...r }));
    },
    _data: data,
  };
}

module.exports = { createMemoryStore, TABLES };
