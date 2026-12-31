'use strict';
/**
 * Supabase (PostgREST) data store — the production store.
 *
 * Connects with the service-role key, which lives ONLY in the Netlify
 * environment variables (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY). The key
 * is never shipped to the browser: all access goes through the Netlify
 * Function API, which enforces roles and dietary rules server-side.
 * Implements the same interface as lib/store-memory.js.
 */
function createSupabaseStore() {
  const base = `${process.env.SUPABASE_URL}/rest/v1`;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!process.env.SUPABASE_URL || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.');
  }
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
  };

  // Wave 16: a hard per-request ceiling. A single stalled PostgREST
  // round trip must fail the request it belongs to, not hang it for
  // as long as the network feels like taking — a sign-in is a chain
  // of these calls, and one unbounded stall multiplies across the
  // chain. Ten seconds is far above a healthy round trip (measured
  // at well under a second per call on this project) and far below
  // the multi-tens-of-seconds stalls observed live in December 2026.
  const REQUEST_TIMEOUT_MS = 10000;

  async function request(path, options = {}) {
    const res = await fetch(`${base}/${path}`, { headers, ...options, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Supabase ${res.status}: ${text}`);
    }
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  function eqQuery(filters) {
    return Object.entries(filters || {})
      .map(([k, v]) => `${encodeURIComponent(k)}=eq.${encodeURIComponent(v)}`)
      .join('&');
  }

  return {
    kind: 'supabase',
    async list(table, filters = {}) {
      const q = eqQuery(filters);
      return request(`${table}?select=*${q ? `&${q}` : ''}&order=created_at.asc`);
    },
    async getById(table, id) {
      const rows = await request(`${table}?select=*&id=eq.${encodeURIComponent(id)}`);
      return rows[0] || null;
    },
    async findOne(table, filters) {
      const rows = await request(`${table}?select=*&${eqQuery(filters)}&limit=1`);
      return rows[0] || null;
    },
    async insert(table, row) {
      const rows = await request(table, {
        method: 'POST',
        headers: { ...headers, Prefer: 'return=representation' },
        body: JSON.stringify(row),
      });
      return rows[0];
    },
    async update(table, id, patch) {
      const rows = await request(`${table}?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { ...headers, Prefer: 'return=representation' },
        body: JSON.stringify(patch),
      });
      return rows[0] || null;
    },
    async remove(table, id) {
      await request(`${table}?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
      return true;
    },
    async searchResidents(q) {
      const needle = String(q || '').trim();
      if (!needle) return request('residents?select=*&order=last_name.asc');
      const enc = encodeURIComponent(`%${needle}%`);
      const or = `or=(first_name.ilike.${enc},last_name.ilike.${enc},apartment_number.eq.${encodeURIComponent(needle)})`;
      return request(`residents?select=*&${or}&order=last_name.asc`);
    },
  };
}

module.exports = { createSupabaseStore };
