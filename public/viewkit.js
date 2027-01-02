'use strict';
/* ResiDine view kit (Wave 8). Pure rendering and state-derivation
   helpers shared by the browser app (window.ResiView) and the Node
   test suite (require). No DOM, no fetch, no state: every function
   takes data in and returns strings or plain objects out, so the
   dining-room floor view, the profile cards, the dietary warning
   mirror, and the manager charts are unit-testable from fixtures.

   The dietary mirror below repeats the shape of lib/dietary.js for
   one purpose only: warning the server *while they build* an order.
   It never allows or blocks anything — the server-side hard stop in
   lib/dietary.js remains the only enforcement. */

// ---------------- People ----------------
const AVATAR_COLORS = ['#2e7d4f', '#b26a00', '#40615a', '#5b3a8e', '#a83e6d', '#b34724', '#3f7d2c', '#7a5b12'];

function initials(first, last) {
  const a = String(first || '').trim().charAt(0);
  const b = String(last || '').trim().charAt(0);
  return (a + b).toUpperCase() || '?';
}

function avatarColor(name) {
  let h = 0;
  for (const ch of String(name || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

// ---------------- Dining-room floor view ----------------
// Table states, in the order a server reads the room.
const FLOOR_STATES = {
  free: { label: 'Free', color: '#8a9a8d' },
  ordering: { label: 'Ordering', color: '#5b3a8e' },
  sent: { label: 'Sent', color: '#b26a00' },
  preparing: { label: 'Preparing', color: '#2f6fb2' },
  ready: { label: 'Ready', color: '#1d7a3a' },
  served: { label: 'Served', color: '#40615a' },
  out_for_delivery: { label: 'Out for delivery', color: '#40615a' },
  delivered: { label: 'Delivered', color: '#40615a' },
};

/**
 * Derive each table's live state from today's floor orders (the light
 * rows served by GET /orders?scope=floor). The latest order at a table
 * wins. A table the signed-in server is currently building a party on
 * (myPartyTableId) reads "ordering" until its order is sent.
 * In-room tray pseudo-tables are not floor tables and are skipped.
 */
function floorStates(tables, orders, opts = {}) {
  const now = opts.now ? new Date(opts.now) : new Date();
  const latest = new Map();
  for (const o of orders || []) {
    if (!o.table_id || o.status === 'cancelled') continue;
    const prev = latest.get(o.table_id);
    if (!prev || new Date(o.sent_at) > new Date(prev.sent_at)) latest.set(o.table_id, o);
  }
  return (tables || [])
    .filter((t) => (t.venue || 'dining_room') !== 'in_room')
    .map((t) => {
      const order = latest.get(t.id) || null;
      let state = 'free';
      if (order && FLOOR_STATES[order.status]) state = order.status;
      if (opts.myPartyTableId && opts.myPartyTableId === t.id && (!order || order.status === 'served' || order.status === 'delivered')) state = 'ordering';
      const ageMin = order ? Math.max(0, Math.round((now - new Date(order.sent_at)) / 60000)) : null;
      return { table: t, state, order, ageMin };
    });
}

function floorCardHtml(s, esc) {
  const meta = FLOOR_STATES[s.state];
  const t = s.table;
  const detail = s.state === 'free'
    ? `<span class="ft-sub">Up to ${t.seats_max || '—'} seats</span>`
    : `<span class="ft-sub">${esc(s.order.meal_period || '')} · ${s.order.seats} seat${s.order.seats === 1 ? '' : 's'} · ${esc(s.order.server_name || '')}</span>` +
      `<span class="ft-age">${s.ageMin} min</span>`;
  return `<button class="floor-table st-${s.state}" data-floor-table="${esc(t.id)}" style="--ft:${meta.color}" aria-label="${esc(t.label)} — ${meta.label}">
    <span class="ft-label">${esc(t.label)}</span>
    <span class="ft-state">${meta.label}</span>${detail}</button>`;
}

function floorGridHtml(states, esc) {
  const venues = [];
  for (const s of states) {
    const v = s.table.venue || 'dining_room';
    if (!venues.includes(v)) venues.push(v);
  }
  const venueName = (v) => ({ dining_room: 'Dining room', bistro: 'Bistro', cafe: 'Café' }[v] || v.replace(/_/g, ' '));
  return venues.map((v) => {
    const rows = states.filter((s) => (s.table.venue || 'dining_room') === v);
    return `<h3 class="floor-venue">${esc(venueName(v))}</h3><div class="floor-grid">${rows.map((s) => floorCardHtml(s, esc)).join('')}</div>`;
  }).join('');
}

function floorListHtml(states, esc) {
  return `<div class="floor-list">${states.map((s) => {
    const meta = FLOOR_STATES[s.state];
    return `<button class="floor-row" data-floor-table="${esc(s.table.id)}">
      <span class="floor-dot" style="background:${meta.color}"></span>
      <strong>${esc(s.table.label)}</strong>
      <span>${meta.label}</span>
      <span class="muted">${s.order ? `${esc(s.order.meal_period || '')} · ${s.order.seats} seat${s.order.seats === 1 ? '' : 's'} · ${esc(s.order.server_name || '')} · ${s.ageMin} min` : `Up to ${s.table.seats_max || '—'} seats`}</span>
    </button>`;
  }).join('')}</div>`;
}

// ---------------- Dietary warning mirror (client-side only) ----------------
const TEXTURE_LEVELS = { pureed: 0, 'mechanical soft': 1, regular: 2 };
const DIET_CONFLICTS = {
  diabetic: ['high-sugar'],
  'low-sodium': ['high-sodium'],
  renal: ['high-sodium', 'high-potassium'],
  'low-fat': ['high-fat'],
  'heart-healthy': ['high-sodium', 'high-fat'],
};
function textureLevel(texture) {
  const key = String(texture || 'regular').toLowerCase();
  return Object.prototype.hasOwnProperty.call(TEXTURE_LEVELS, key) ? TEXTURE_LEVELS[key] : TEXTURE_LEVELS.regular;
}
// Phase 1 (RD-128): mirror of lib/allergens.js match tokens — the
// canonical ids and exact aliases of the ONE shared allergen list.
// The server list (GET /allergens, from lib/allergens.js) is the
// source of truth; this mirror exists only so the warning banner
// compares tokens the same way the server does.
const ALLERGEN_IDS_MIRROR = ['milk', 'eggs', 'fish', 'shellfish', 'tree nuts', 'peanuts', 'wheat', 'soy', 'sesame'];
const ALLERGEN_ALIASES_MIRROR = { 'tree nut': 'tree nuts', treenut: 'tree nuts', treenuts: 'tree nuts', peanut: 'peanuts', soybean: 'soy', soybeans: 'soy' };
function allergenMatchToken(raw) {
  const t = String(raw == null ? '' : raw).trim().toLowerCase().replace(/\s+/g, ' ');
  if (!t) return t;
  if (t.startsWith('custom:')) return t;
  if (ALLERGEN_IDS_MIRROR.includes(t)) return t;
  return ALLERGEN_ALIASES_MIRROR[t] || t;
}
/** Mirror of lib/dietary.evaluateItem — warnings only, never enforcement. */
function checkConflicts(dietary, item, settings) {
  const conflicts = [];
  const d = dietary || {};
  const allergyTokens = new Set((d.allergies || []).map(allergenMatchToken));
  for (const allergen of (item.allergen_tags || []).map((a) => String(a).toLowerCase())) {
    if (allergyTokens.has(allergenMatchToken(allergen))) conflicts.push({ type: 'allergen', detail: `${item.name} contains ${allergen}, which is a recorded allergy for this resident.` });
  }
  const dietType = String(d.diet_type || 'regular').toLowerCase();
  for (const flag of item.nutrition_flags || []) {
    if ((DIET_CONFLICTS[dietType] || []).includes(flag)) conflicts.push({ type: 'diet', detail: `${item.name} is flagged ${flag}, which conflicts with this resident's ${dietType} diet.` });
  }
  if (textureLevel(item.texture) > textureLevel(d.texture)) {
    conflicts.push({ type: 'texture', detail: `${item.name} is served ${item.texture || 'regular'} texture, but this resident's texture is ${d.texture || 'regular'}.` });
  }
  if (String(item.category).toLowerCase() === 'alcohol') {
    if (settings && settings.alcohol_enabled === false) conflicts.push({ type: 'facility-policy', detail: 'Alcohol service is disabled by facility policy.' });
    if (d.alcohol_allowed === false) conflicts.push({ type: 'alcohol-restricted', detail: 'This resident is flagged as not permitted alcohol (facility record).' });
  }
  return conflicts;
}

// ---------------- Manager charts (CSS-only, from real counts) ----------------
const STATUS_META = {
  sent: { label: 'Sent', color: '#b26a00' },
  preparing: { label: 'Preparing', color: '#2f6fb2' },
  ready: { label: 'Ready', color: '#57a773' },
  served: { label: 'Served', color: '#1d7a3a' },
  out_for_delivery: { label: 'Out for delivery', color: '#3f8f83' },
  delivered: { label: 'Delivered', color: '#40615a' },
  cancelled: { label: 'Cancelled', color: '#9c4a42' },
};
function donutCss(byStatus) {
  const entries = Object.entries(byStatus || {}).filter(([, v]) => v > 0);
  const total = entries.reduce((a, [, v]) => a + v, 0);
  if (!total) return { css: 'background:#e3eae4', total: 0, entries: [] };
  let acc = 0;
  const stops = entries.map(([k, v]) => {
    const color = (STATUS_META[k] || {}).color || '#8a9a8d';
    const from = (acc / total) * 360; acc += v;
    return `${color} ${from}deg ${(acc / total) * 360}deg`;
  });
  return { css: `background:conic-gradient(${stops.join(',')})`, total, entries };
}
function barRowsHtml(obj, esc, metaMap = STATUS_META) {
  const entries = Object.entries(obj || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return '<p class="muted">Nothing to chart yet today.</p>';
  const max = Math.max(...entries.map(([, v]) => v));
  return entries.map(([k, v]) => {
    const meta = metaMap[k] || { label: k.replace(/_/g, ' '), color: '#2e7d4f' };
    return `<div class="bar-row"><span class="bar-label">${esc(meta.label)}</span><span class="bar-track"><span class="bar-fill" style="width:${Math.round((v / max) * 100)}%;background:${meta.color}"></span></span><span class="bar-val">${v}</span></div>`;
  }).join('');
}

// ---------------- Designed empty states (Wave 9) ----------------
// Every major screen teaches its next action instead of showing a
// blank: a drawn mark, one plain sentence about what belongs here,
// and the action that fills it. Pure string builder, shared by the
// app screens and unit-tested with fixtures.
function emptyState(mark, title, body, actionHtml) {
  return `<div class="empty-state"><div class="es-mark" aria-hidden="true">${mark}</div>` +
    `<div class="es-title">${title}</div><p class="es-body">${body}</p>${actionHtml || ''}</div>`;
}

// ---------------- Money entry (Phase 1, RD-141) ----------------
// Price and credit-allowance forms take dollars; storage stays in
// cents. One conversion, shared by every form and unit-tested, so
// $8.50 can never become 850 in one place and 8 in another.
function dollarsToCents(value) {
  const n = typeof value === 'number' ? value : Number(String(value == null ? '' : value).trim().replace(/^\$/, '').replace(/,/g, ''));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100);
}
function centsToDollars(cents) {
  return ((Number(cents) || 0) / 100).toFixed(2);
}

const viewkitApi = { initials, avatarColor, AVATAR_COLORS, FLOOR_STATES, floorStates, floorGridHtml, floorListHtml, checkConflicts, allergenMatchToken, dollarsToCents, centsToDollars, STATUS_META, donutCss, barRowsHtml, emptyState };
if (typeof module !== 'undefined' && module.exports) module.exports = viewkitApi;
if (typeof window !== 'undefined') window.ResiView = viewkitApi;
