'use strict';
/* ResiDine frontend. All rules are enforced by the API; this file only
   renders and collects. An order counts as Sent only after the API
   confirms it. */
const $ = (id) => document.getElementById(id);
const state = { me: null, settings: null, seats: [], party: null, cart: [], menu: [], lastBlocked: null, lang: localStorage.getItem('rd-lang') || 'en', selfResident: null, selfCart: [], poResident: null, poCart: [], poMenu: [], kdsTickets: [] };
const money = (cents) => `$${((cents || 0) / 100).toFixed(2)}`;

// B-08: Spanish toggle for staff screens. Static screen chrome is
// translated; resident names, menu data, and order content come from the
// database and stay as entered (the same honest pattern used in the
// project's banking application).
const I18N = {
  en: { signin: 'Staff sign in', signin_btn: 'Sign in', family_menu: "Family menu — view this week's dishes", family_title: 'Menu for families', family_note: 'Nutrition values are entered by the facility. Items marked "not entered" have no values on file.', tab_orders: 'My orders', tab_table: 'New table', tab_residents: 'Residents', tab_preorders: 'Pre-orders', tab_handover: 'Handover', tab_menu: 'Menu', tab_staff: 'Staff & roster', tab_plans: 'Meal plans', tab_reports: 'Reports', tab_settings: 'Settings', kitchen_now: 'Kitchen right now', my_orders: 'My orders today', preorders_title: 'Pre-orders — plan a later meal', preorders_note: 'Choose a resident, a date, and a meal. A manager reviews every pre-order before it can reach the kitchen.', po_save: 'Save pre-order', po_submit: 'Save & send for manager review', po_mine: 'My pre-orders', handover_title: 'Shift handover notes', handover_new: 'New note for the next shift', handover_add: 'Add note', course: 'Course for next items', order_type: 'Order type', voice: 'Voice note / repeat', review: 'Review', send: 'Send whole order to kitchen', kds_load: 'Kitchen load', kds_tickets: 'Tickets (oldest first)', station: 'Station', venue: 'Venue', self_title: 'Order your meal', self_note: 'Find your name, pick your dishes, and send. If a dish is not right for your dietary record, a staff member will help you choose another.', self_where: 'Where will you eat?', meal: 'Meal', self_send: 'Send my order' },
  es: { signin: 'Inicio de sesión del personal', signin_btn: 'Iniciar sesión', family_menu: 'Menú familiar — vea los platos de esta semana', family_title: 'Menú para familias', family_note: 'Los valores nutricionales los ingresa el centro. Los artículos marcados como "no ingresado" no tienen valores registrados.', tab_orders: 'Mis pedidos', tab_table: 'Mesa nueva', tab_residents: 'Residentes', tab_preorders: 'Pedidos anticipados', tab_handover: 'Entrega de turno', tab_menu: 'Menú', tab_staff: 'Personal y turnos', tab_plans: 'Planes de comida', tab_reports: 'Informes', tab_settings: 'Ajustes', kitchen_now: 'Cocina ahora', my_orders: 'Mis pedidos de hoy', preorders_title: 'Pedidos anticipados — planifique una comida', preorders_note: 'Elija un residente, una fecha y una comida. Un gerente revisa cada pedido anticipado antes de que llegue a la cocina.', po_save: 'Guardar pedido anticipado', po_submit: 'Guardar y enviar a revisión del gerente', po_mine: 'Mis pedidos anticipados', handover_title: 'Notas de entrega de turno', handover_new: 'Nueva nota para el siguiente turno', handover_add: 'Agregar nota', course: 'Tiempo para los próximos platos', order_type: 'Tipo de pedido', voice: 'Nota de voz / repetir', review: 'Revisar', send: 'Enviar todo el pedido a la cocina', kds_load: 'Carga de cocina', kds_tickets: 'Tickets (más antiguos primero)', station: 'Estación', venue: 'Lugar', self_title: 'Pida su comida', self_note: 'Encuentre su nombre, elija sus platos y envíe. Si un plato no es adecuado para su registro dietético, un miembro del personal le ayudará a elegir otro.', self_where: '¿Dónde comerá?', meal: 'Comida', self_send: 'Enviar mi pedido' },
};
function applyLang() {
  const dict = I18N[state.lang] || I18N.en;
  document.querySelectorAll('[data-i18n]').forEach((el) => { if (dict[el.dataset.i18n]) el.textContent = dict[el.dataset.i18n]; });
  $('lang-toggle').textContent = state.lang === 'en' ? 'ES' : 'EN';
  document.documentElement.lang = state.lang === 'es' ? 'es' : 'en';
}

async function api(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(data.error || `Request failed (${res.status})`); err.status = res.status; err.data = data; throw err; }
  return data;
}
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function celebrationBadges(r) {
  let out = '';
  if (r.celebration && r.celebration.birthday_today) out += ' <span class="badge party">🎂 Birthday today</span>';
  if (r.celebration && r.celebration.anniversary_today) out += ' <span class="badge party">💐 Anniversary today</span>';
  return out;
}
function dietaryBadges(r) {
  if (!r.dietary) return '';
  const d = r.dietary; let out = '';
  if (d.allergies && d.allergies.length) out += ` <span class="badge allergy">⚠ Allergy: ${esc(d.allergies.join(', '))}</span>`;
  if (d.diet_type && d.diet_type !== 'regular') out += ` <span class="badge">${esc(d.diet_type)}</span>`;
  if (d.texture && d.texture !== 'regular') out += ` <span class="badge">${esc(d.texture)}</span>`;
  if (d.alcohol_allowed === false) out += ' <span class="badge allergy">No alcohol</span>';
  return out;
}

// ---------------- Boot / auth ----------------
async function boot() {
  try {
    state.settings = await api('/settings');
    if (state.settings.demo_data) $('demo-banner').hidden = false;
  } catch { /* settings load again after login */ }
  try {
    state.me = await api('/me');
    showApp();
  } catch { showLogin(); checkSetup(); }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
function showLogin() {
  $('view-login').hidden = false; $('view-server').hidden = true; $('view-kitchen').hidden = true; $('view-manager').hidden = true; $('view-self').hidden = true;
  $('signout').hidden = true; $('who').textContent = '';
}
function showApp() {
  $('view-login').hidden = true; $('signout').hidden = false;
  $('who').textContent = `${state.me.full_name} · ${state.me.role}`;
  $('view-server').hidden = state.me.role !== 'server' && state.me.role !== 'manager';
  $('view-kitchen').hidden = state.me.role !== 'kitchen' && state.me.role !== 'manager';
  $('view-manager').hidden = state.me.role !== 'manager';
  $('view-self').hidden = state.me.role !== 'kiosk';
  if (state.me.role === 'server' || state.me.role === 'manager') { loadServerHome(); loadTables(); }
  if (state.me.role === 'kitchen' || state.me.role === 'manager') loadKitchen();
  if (state.me.role === 'manager') loadManagerResidents();
}
$('login-btn').addEventListener('click', async () => {
  $('login-error').textContent = '';
  try {
    state.me = await api('/login', { method: 'POST', body: { login_name: $('login-name').value.trim(), password: $('login-pass').value } });
    state.settings = await api('/settings');
    if (state.settings.demo_data) $('demo-banner').hidden = false;
    showApp();
  } catch (e) { $('login-error').textContent = e.message; }
});
$('signout').addEventListener('click', async () => { await api('/logout', { method: 'POST' }); location.reload(); });

// First-run setup: on a fresh deployment there are no staff accounts, so
// nobody can sign in. Ask the API whether setup is complete; if not, show
// the one-time "create the first manager" form instead of the sign-in form.
async function checkSetup() {
  try {
    const s = await api('/setup/state');
    const needed = !s.setup_complete;
    $('setup-box').hidden = !needed;
    $('login-box').hidden = needed;
    return needed;
  } catch { $('setup-box').hidden = true; $('login-box').hidden = false; return false; }
}
$('setup-btn').addEventListener('click', async () => {
  $('setup-error').textContent = '';
  const pw = $('setup-pass').value;
  if (pw !== $('setup-pass2').value) {
    $('setup-error').textContent = 'The two passwords do not match. Type the same password in both boxes.';
    return;
  }
  try {
    await api('/setup', { method: 'POST', body: { full_name: $('setup-name').value.trim(), login_name: $('setup-login').value.trim(), password: pw } });
    $('setup-box').hidden = true;
    $('login-box').hidden = false;
    $('login-name').value = $('setup-login').value.trim();
    const note = $('login-note');
    note.hidden = false;
    note.textContent = 'Your manager account is created. Sign in with the login name and password you just chose.';
    $('login-pass').focus();
  } catch (e) { $('setup-error').textContent = e.message; }
});

// ---------------- Tabs ----------------
document.querySelectorAll('#view-server .tab').forEach((t) => t.addEventListener('click', () => {
  document.querySelectorAll('#view-server .tab').forEach((x) => x.classList.toggle('active', x === t));
  for (const name of ['home', 'party', 'lookup', 'preorders', 'handover']) $(`tab-${name}`).hidden = name !== t.dataset.tab;
  if (t.dataset.tab === 'preorders') loadPreorderList();
  if (t.dataset.tab === 'handover') loadHandover();
}));
document.querySelectorAll('#view-manager .tab').forEach((t) => t.addEventListener('click', () => {
  document.querySelectorAll('#view-manager .tab').forEach((x) => x.classList.toggle('active', x === t));
  for (const name of ['residents', 'menu', 'staff', 'plans', 'preorders', 'reports', 'settings']) $(`mtab-${name}`).hidden = name !== t.dataset.mtab;
  if (t.dataset.mtab === 'residents') loadManagerResidents();
  if (t.dataset.mtab === 'menu') loadManagerMenu();
  if (t.dataset.mtab === 'staff') loadManagerStaff();
  if (t.dataset.mtab === 'plans') loadPlans();
  if (t.dataset.mtab === 'preorders') loadManagerPreorders();
  if (t.dataset.mtab === 'reports') loadReports();
  if (t.dataset.mtab === 'settings') loadSettingsTab();
}));
$('lang-toggle').addEventListener('click', () => {
  state.lang = state.lang === 'en' ? 'es' : 'en';
  localStorage.setItem('rd-lang', state.lang);
  applyLang();
});

// ---------------- Server: home ----------------
async function loadServerHome() {
  try {
    const load = await api('/kitchen/load');
    $('load-box').textContent = `Open tickets: ${load.open_tickets} (sent ${load.by_status.sent}, preparing ${load.by_status.preparing}, ready ${load.by_status.ready})` +
      (load.avg_prep_minutes_today != null ? ` · Average prep today: ${load.avg_prep_minutes_today} min` : ' · No completed tickets yet today.');
  } catch { $('load-box').textContent = 'Kitchen load unavailable.'; }
  const orders = await api('/orders?scope=mine').catch(() => []);
  $('my-orders').innerHTML = orders.length ? orders.slice().reverse().map(orderCard).join('') : '<p class="muted">No orders yet today. Start a table to take your first order.</p>';
  document.querySelectorAll('[data-serve]').forEach((b) => b.addEventListener('click', () => advanceStatus(b.dataset.serve, 'served')));
  document.querySelectorAll('[data-deliver]').forEach((b) => b.addEventListener('click', () => advanceStatus(b.dataset.deliver, b.dataset.to)));
  document.querySelectorAll('[data-checks]').forEach((b) => b.addEventListener('click', () => toggleChecks(b.dataset.checks)));
}
function orderCard(o) {
  const mins = Math.max(0, Math.round((Date.now() - new Date(o.sent_at)) / 60000));
  const items = o.items.map((i) => `Seat ${i.seat_number} (${esc(i.resident_name || i.guest_label || 'Guest')}): ${i.quantity}× ${esc(i.item_name)}${i.course > 1 ? ` · course ${i.course}${i.course_status === 'held' ? ' (HELD)' : ''}` : ''}${i.modifiers ? ` — ${esc(i.modifiers)}` : ''}${i.special_instructions ? ` — “${esc(i.special_instructions)}”` : ''}`).join('<br>');
  let actions = '';
  if (o.status === 'ready' && o.order_type !== 'in_room') actions = `<button class="btn primary small" data-serve="${o.id}">Mark served</button> `;
  if (o.status === 'ready' && o.order_type === 'in_room') actions = `<button class="btn primary small" data-deliver="${o.id}" data-to="out_for_delivery">Out for delivery</button> `;
  if (o.status === 'out_for_delivery') actions = `<button class="btn primary small" data-deliver="${o.id}" data-to="delivered">Mark delivered</button> `;
  return `<div class="ticket ${o.age_band}"><strong>${esc(o.table_label || 'Table')}</strong> · ${esc(o.meal_period || '')}${o.order_type === 'in_room' ? ' · <span class="badge">In-room tray</span>' : ''} · <span class="status">${esc(o.status)}</span> · <span class="age">${mins} min</span><br>${items}<br>${actions}` +
    `<button class="btn small" data-checks="${o.id}">Split checks</button><div id="checks-${o.id}"></div></div>`;
}
async function toggleChecks(orderId) {
  const box = $(`checks-${orderId}`);
  if (!box) return;
  if (box.innerHTML) { box.innerHTML = ''; return; }
  try {
    const data = await api(`/orders/${orderId}/checks`);
    box.innerHTML = data.checks.map((c) => `<div class="seat-chip"><span>${esc(c.label)} (${c.kind}) — ${money(c.total_cents)} · ${esc(c.status)}${c.payment ? ` · ${esc(c.payment.method)}` : ''}</span>` +
      (c.status !== 'settled' ? `<span><select id="pay-${orderId}-${CSS.escape(c.check_key)}"><option value="plan">Meal plan</option><option value="card">Card</option><option value="cash">Cash</option><option value="room_charge">Room charge</option></select> <button class="btn small" data-settle="${orderId}" data-key="${esc(c.check_key)}">Settle</button></span>` : '') + '</div>').join('');
    box.querySelectorAll('[data-settle]').forEach((b) => b.addEventListener('click', async () => {
      const sel = document.getElementById(`pay-${orderId}-${CSS.escape(b.dataset.key)}`);
      try {
        await api(`/orders/${orderId}/checks/settle`, { method: 'POST', body: { check_key: b.dataset.key, method: sel ? sel.value : 'card' } });
        box.innerHTML = ''; toggleChecks(orderId);
      } catch (e) { alert(e.message); }
    }));
  } catch (e) { box.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}
async function advanceStatus(orderId, to) {
  try { await api(`/orders/${orderId}/status`, { method: 'POST', body: { to } }); loadServerHome(); loadKitchen(); }
  catch (e) { alert(e.message); }
}

// ---------------- Server: lookup ----------------
let lookupTimer;
$('lookup-q').addEventListener('input', () => {
  clearTimeout(lookupTimer);
  lookupTimer = setTimeout(async () => {
    const q = $('lookup-q').value.trim();
    const rows = await api(`/residents?q=${encodeURIComponent(q)}`).catch(() => []);
    $('lookup-results').innerHTML = rows.length ? rows.map((r) =>
      `<div class="result-row"><div><strong>${esc(r.first_name)} ${esc(r.last_name)}</strong> · Apt ${esc(r.apartment_number)}${r.has_photo ? ' · 📷' : ''}${celebrationBadges(r)}${dietaryBadges(r)}` +
      (r.plan ? `<br><span class="muted">Meal plan: ${esc(r.plan.plan_name)} — balance ${esc(r.plan.balance_display)}</span>` : '') +
      (r.preference_notes ? `<br><span class="muted">Prefers: ${esc(r.preference_notes)}</span>` : '') +
      (r.care_notes ? `<br><span class="muted">${esc(r.care_notes)}</span>` : '') + '</div></div>').join('')
      : '<p class="muted">No residents match that search.</p>';
  }, 200);
});

// ---------------- Server: party builder ----------------
async function loadTables() {
  const tables = await api('/tables').catch(() => []);
  $('party-table').innerHTML = tables.map((t) => `<option value="${t.id}">${esc(t.label)}</option>`).join('');
}
let seatSearchTimer;
$('seat-search').addEventListener('input', () => {
  clearTimeout(seatSearchTimer);
  seatSearchTimer = setTimeout(async () => {
    const q = $('seat-search').value.trim();
    if (!q) { $('seat-results').innerHTML = ''; return; }
    const rows = await api(`/residents?q=${encodeURIComponent(q)}`).catch(() => []);
    $('seat-results').innerHTML = rows.map((r) =>
      `<div class="result-row"><div><strong>${esc(r.first_name)} ${esc(r.last_name)}</strong> · Apt ${esc(r.apartment_number)}${celebrationBadges(r)}${dietaryBadges(r)}</div>` +
      `<button class="btn small" data-add-seat="${r.id}" data-name="${esc(r.first_name)} ${esc(r.last_name)}">Add seat</button></div>`).join('');
    document.querySelectorAll('[data-add-seat]').forEach((b) => b.addEventListener('click', () => {
      state.seats.push({ resident_id: b.dataset.addSeat, label: b.dataset.name });
      renderSeats();
    }));
  }, 200);
});
$('seat-add-guest').addEventListener('click', () => {
  const name = prompt('Guest name (for example, "Guest — Mrs. Ellis’s daughter"):');
  if (!name) return;
  state.seats.push({ resident_id: null, guest_label: name, label: `${name} (Guest)` });
  renderSeats();
});
$('seat-add').addEventListener('click', () => { $('seat-search').focus(); });
// Quick-start sizes set the target for this table; seats are then added
// one by one with no cap — a party table (5+) simply keeps growing.
let targetSeats = 0;
document.querySelectorAll('[data-quick-start]').forEach((b) => b.addEventListener('click', () => {
  targetSeats = Number(b.dataset.quickStart);
  renderSeats();
  $('seat-search').focus();
}));
function partyKindLabel(count) {
  if (count === 0) return 'No seats yet. A party table starts at five seats and grows as far as you keep adding.';
  if (count === 1) return 'Table of one · 1 seat';
  if (count < 5) return `Table of ${['', '', 'two', 'three', 'four'][count]} · ${count} seats`;
  return `Party table · ${count} seats — no limit, keep adding`;
}
function renderSeats() {
  const kind = partyKindLabel(state.seats.length);
  $('party-kind').textContent = targetSeats && state.seats.length < targetSeats
    ? `${kind} · building toward ${targetSeats} seats — add ${targetSeats - state.seats.length} more, or keep going past it`
    : kind;
  $('seat-list').innerHTML = state.seats.map((s, i) =>
    `<div class="seat-chip"><span>Seat ${i + 1}: ${esc(s.label)}${s.resident_id ? '' : ' <span class="badge guest">Guest</span>'}</span><button class="btn small" data-remove-seat="${i}">Remove</button></div>`).join('');
  document.querySelectorAll('[data-remove-seat]').forEach((b) => b.addEventListener('click', () => { state.seats.splice(Number(b.dataset.removeSeat), 1); renderSeats(); }));
}
$('party-create').addEventListener('click', async () => {
  $('party-error').textContent = '';
  if (!state.seats.length) { $('party-error').textContent = 'Add at least one seat first.'; return; }
  try {
    const party = await api('/parties', { method: 'POST', body: {
      table_id: $('party-table').value, meal_period: $('party-period').value,
      seats: state.seats.map((s, i) => ({ seat_number: i + 1, resident_id: s.resident_id, guest_label: s.guest_label || null })),
    } });
    state.party = await api(`/parties/${party.id}`);
    state.cart = [];
    $('order-card').hidden = false;
    $('order-title').textContent = `${state.party.meal_period} · ${state.seats.length} seat(s)`;
    const flags = state.party.seats.filter((s) => s.resident).map((s) => {
      const r = s.resident; const d = r.dietary || {};
      const bits = [];
      if (d.allergies && d.allergies.length) bits.push(`allergies: ${d.allergies.join(', ')}`);
      if (d.diet_type && d.diet_type !== 'regular') bits.push(d.diet_type);
      if (d.texture && d.texture !== 'regular') bits.push(`${d.texture} texture`);
      if (d.alcohol_allowed === false) bits.push('no alcohol');
      return bits.length ? `Seat ${s.seat_number} — ${r.first_name} ${r.last_name}: ${bits.join(' · ')}` : null;
    }).filter(Boolean);
    $('dietary-summary').textContent = flags.length ? `Dietary flags at this table:\n${flags.join('\n')}` : 'No dietary flags at this table.';
    $('order-seat').innerHTML = state.party.seats.map((s) =>
      `<option value="${s.id}">Seat ${s.seat_number} — ${esc(s.resident ? `${s.resident.first_name} ${s.resident.last_name}` : `${s.guest_label} (Guest)`)}${s.resident && s.resident.plan ? ` · plan balance ${esc(s.resident.plan.balance_display)}` : ''}</option>`).join('');
    await loadMenuGrid();
    renderReview();
    $('order-card').scrollIntoView({ behavior: 'smooth' });
  } catch (e) { $('party-error').textContent = e.message; }
});

// ---------------- Server: order entry ----------------
async function loadMenuGrid() {
  const period = state.party.meal_period;
  state.menu = await api(`/menu?meal_period=${encodeURIComponent(period)}`).catch(() => []);
  renderMenuGrid();
}
function renderMenuGrid() {
  const cat = $('order-category').value;
  const items = state.menu.filter((i) => !cat || i.category === cat);
  $('menu-grid').innerHTML = items.length ? items.map((i) =>
    `<button class="menu-item ${i.is_86d || !i.available ? 'is86' : ''}" data-item="${i.id}" ${i.is_86d || !i.available ? 'disabled' : ''}>${esc(i.name)}<small>${esc(i.category)}${i.allergen_tags.length ? ` · contains: ${esc(i.allergen_tags.join(', '))}` : ''}${i.is_86d ? ' · 86 (sold out)' : ''}</small></button>`).join('')
    : '<p class="muted">No items in this category for this meal.</p>';
  document.querySelectorAll('[data-item]').forEach((b) => b.addEventListener('click', () => {
    const item = state.menu.find((m) => m.id === b.dataset.item);
    state.cart.push({ seat_id: $('order-seat').value, menu_item_id: item.id, item_name: item.name, quantity: 1, modifiers: '', special_instructions: '', course: Number($('order-course').value) || 1 });
    renderReview();
  }));
}
$('order-category').addEventListener('change', renderMenuGrid);
function renderReview() {
  const seatLabel = (id) => { const s = state.party.seats.find((x) => x.id === id); return s ? `Seat ${s.seat_number}` : 'Seat'; };
  $('order-review').innerHTML = state.cart.length ? state.cart.map((c, i) =>
    `<div class="seat-chip"><span>${seatLabel(c.seat_id)}: ${esc(c.item_name)} ×${c.quantity}${c.course > 1 ? ` · course ${c.course} (held until fired)` : ''}</span><span><button class="btn small" data-note="${i}">Note</button> <button class="btn small" data-del="${i}">Remove</button></span></div>`).join('')
    : '<p class="muted">Nothing added yet. Tap menu items to build the order.</p>';
  // Nutrition summary from facility-entered menu values only.
  const totals = { calories: 0, sodium_mg: 0, sugar_g: 0, protein_g: 0 };
  let complete = state.cart.length > 0;
  for (const c of state.cart) {
    const item = state.menu.find((m) => m.id === c.menu_item_id);
    const n = (item && item.nutrition) || {};
    if (!Object.keys(n).length) complete = false;
    for (const k of Object.keys(totals)) totals[k] += (n[k] || 0) * (c.quantity || 1);
  }
  $('order-nutrition').textContent = state.cart.length
    ? `Nutrition (facility-entered values): ${totals.calories} cal · sodium ${totals.sodium_mg} mg · sugar ${totals.sugar_g} g · protein ${totals.protein_g} g${complete ? '' : ' — some items have no values entered, so totals are partial.'}`
    : '';
  document.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => { state.cart.splice(Number(b.dataset.del), 1); renderReview(); }));
  document.querySelectorAll('[data-note]').forEach((b) => b.addEventListener('click', () => {
    const c = state.cart[Number(b.dataset.note)];
    const note = prompt('Special instructions (for example, "sauce on the side"):', c.special_instructions || '');
    if (note !== null) { c.special_instructions = note; renderReview(); }
  }));
}
function selectedSeatResidentId() {
  const seat = state.party.seats.find((s) => s.id === $('order-seat').value);
  return seat ? seat.resident_id : null;
}
$('usual-btn').addEventListener('click', async () => {
  const residentId = selectedSeatResidentId();
  if (!residentId) { $('order-error').textContent = '“The usual” needs a resident seat, not a guest seat.'; return; }
  const seat = state.party.seats.find((s) => s.id === $('order-seat').value);
  const favs = (seat.resident && seat.resident.favorites) || [];
  if (!favs.length) { $('order-error').textContent = 'No favorites saved for this resident yet.'; return; }
  for (const f of favs) {
    const item = state.menu.find((m) => m.id === f.menu_item_id);
    if (item && !item.is_86d) state.cart.push({ seat_id: seat.id, menu_item_id: item.id, item_name: item.name, quantity: 1, modifiers: '', special_instructions: '' });
  }
  $('order-error').textContent = ''; renderReview();
});
$('repeat-btn').addEventListener('click', async () => {
  const residentId = selectedSeatResidentId();
  if (!residentId) { $('order-error').textContent = 'Quick-repeat needs a resident seat.'; return; }
  const last = await api(`/residents/${residentId}/last-order`).catch(() => null);
  if (!last || !last.items.length) { $('order-error').textContent = 'No previous order found for this resident.'; return; }
  const seatId = $('order-seat').value;
  for (const i of last.items) {
    const item = state.menu.find((m) => m.id === i.menu_item_id);
    if (item && !item.is_86d) state.cart.push({ seat_id: seatId, menu_item_id: item.id, item_name: item.name, quantity: i.quantity || 1, modifiers: i.modifiers || '', special_instructions: i.special_instructions || '' });
  }
  $('order-error').textContent = ''; renderReview();
});
async function sendOrder(override) {
  const payload = { party_id: state.party.id, order_type: $('order-type').value, items: state.cart.map((c) => ({ seat_id: c.seat_id, menu_item_id: c.menu_item_id, quantity: c.quantity, modifiers: c.modifiers, special_instructions: c.special_instructions, course: c.course || 1 })) };
  if (override) payload.override = override;
  return api('/orders', { method: 'POST', body: payload });
}
$('order-send').addEventListener('click', async () => {
  $('order-error').textContent = '';
  if (!state.cart.length) { $('order-error').textContent = 'Add at least one item before sending.'; return; }
  try {
    await sendOrder(null);
    alert('Order sent to the kitchen.');
    state.cart = []; state.party = null; state.seats = [];
    $('order-card').hidden = true; renderSeats();
    document.querySelector('[data-tab="home"]').click(); loadServerHome();
  } catch (e) {
    if (e.status === 422 && e.data.blocked) {
      state.lastBlocked = e.data.blocked;
      $('override-detail').innerHTML = e.data.blocked.map((b) => `<p><strong>Seat ${b.seat_number} — ${esc(b.item_name)}</strong><br>${b.conflicts.map((c) => esc(c.detail)).join('<br>')}</p>`).join('');
      $('override-modal').hidden = false;
    } else { $('order-error').textContent = e.message; }
  }
});
$('override-cancel').addEventListener('click', () => { $('override-modal').hidden = true; });
$('override-confirm').addEventListener('click', async () => {
  try {
    await sendOrder({ login_name: $('override-login').value.trim(), password: $('override-pass').value });
    $('override-modal').hidden = true;
    alert('Order sent with manager override (recorded in the audit log).');
    state.cart = []; state.party = null; state.seats = [];
    $('order-card').hidden = true; renderSeats();
    document.querySelector('[data-tab="home"]').click(); loadServerHome();
  } catch (e) { alert(e.message); }
});

// ---------------- Kitchen ----------------
async function loadKitchen() {
  if ($('view-kitchen').hidden) return;
  try {
    const load = await api('/kitchen/load');
    $('kds-load').textContent = `Open tickets: ${load.open_tickets} (sent ${load.by_status.sent}, preparing ${load.by_status.preparing}, ready ${load.by_status.ready})` +
      (load.avg_prep_minutes_today != null ? ` · Average prep today: ${load.avg_prep_minutes_today} min` : '');
  } catch { $('kds-load').textContent = 'Load unavailable.'; }
  const params = new URLSearchParams({ scope: 'kitchen' });
  if ($('kds-station').value) params.set('station', $('kds-station').value);
  if ($('kds-venue').value) params.set('venue', $('kds-venue').value);
  const tickets = await api(`/orders?${params.toString()}`).catch(() => []);
  state.kdsTickets = tickets;
  $('kds-tickets').innerHTML = tickets.length ? tickets.map((o) => {
    const mins = Math.max(0, Math.round((Date.now() - new Date(o.sent_at)) / 60000));
    const items = o.items.map((i) => {
      const allergy = i.resident_allergies && i.resident_allergies.length && i.allergen_tags.some((a) => i.resident_allergies.includes(a))
        ? ' <span class="badge allergy">⚠ ALLERGY ITEM</span>' : '';
      return `Seat ${i.seat_number} (${esc(i.resident_name || i.guest_label || 'Guest')}): ${i.quantity}× ${esc(i.item_name)}${i.course > 1 ? ` · course ${i.course}${i.course_status === 'held' ? ' <span class="badge allergy">HELD — do not fire yet</span>' : ''}` : ''}${allergy}${i.modifiers ? ` — ${esc(i.modifiers)}` : ''}${i.special_instructions ? ` — “${esc(i.special_instructions)}”` : ''}${i.dietary_override ? ' <span class="badge allergy">Manager override</span>' : ''}`;
    }).join('<br>');
    const heldCourses = [...new Set(o.items.filter((i) => i.course_status === 'held').map((i) => i.course))];
    const next = o.status === 'sent' ? 'preparing' : o.status === 'preparing' ? 'ready' : null;
    return `<div class="ticket ${o.age_band}"><strong>${esc(o.table_label || 'Table')}</strong> · Server ${esc(o.server_name || '')}${o.order_type === 'in_room' ? ' · <span class="badge">In-room tray</span>' : ''} · <span class="status">${esc(o.status)}</span> · <span class="age">${mins} min</span><br>${items}<br>` +
      (next ? `<button class="btn primary small" data-adv="${o.id}:${next}">Mark ${next}</button> ` : '') +
      heldCourses.map((c) => `<button class="btn small" data-fire="${o.id}:${c}">Fire course ${c}</button> `).join('') +
      `<button class="btn small" data-print="${o.id}">🖨 Print ticket</button> ` +
      `<button class="btn small" data-cancel="${o.id}">Cancel</button></div>`;
  }).join('') : '<p class="muted">No open tickets. New orders will appear here the moment a server sends them.</p>';
  document.querySelectorAll('[data-adv]').forEach((b) => b.addEventListener('click', () => { const [id, to] = b.dataset.adv.split(':'); advanceStatus(id, to); }));
  document.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', () => advanceStatus(b.dataset.cancel, 'cancelled')));
  document.querySelectorAll('[data-fire]').forEach((b) => b.addEventListener('click', async () => {
    const [id, course] = b.dataset.fire.split(':');
    try { await api(`/orders/${id}/fire-course`, { method: 'POST', body: { course: Number(course) } }); loadKitchen(); }
    catch (e) { alert(e.message); }
  }));
  document.querySelectorAll('[data-print]').forEach((b) => b.addEventListener('click', () => printTicket(b.dataset.print)));
  const menu = await api('/menu').catch(() => []);
  $('kds-86').innerHTML = menu.map((i) => `<button class="btn small ${i.is_86d ? 'danger' : ''}" data-86="${i.id}:${i.is_86d ? '0' : '1'}">${esc(i.name)} (${esc(i.meal_period)})${i.is_86d ? ' — 86’d' : ''}</button>`).join(' ');
  document.querySelectorAll('[data-86]').forEach((b) => b.addEventListener('click', async () => {
    const [id, val] = b.dataset['86'].split(':');
    await api(`/menu/${id}`, { method: 'PATCH', body: { is_86d: val === '1' } }).catch((e) => alert(e.message));
    loadKitchen();
  }));
}
setInterval(() => { if (state.me && !$('view-kitchen').hidden) loadKitchen(); }, 15000);
$('kds-station').addEventListener('change', loadKitchen);
$('kds-venue').addEventListener('change', loadKitchen);
// Printed ticket fallback: a plain, print-friendly copy of one ticket in
// a new window (the facility's choice — plan checklist, kitchen section).
function printTicket(orderId) {
  const o = state.kdsTickets.find((t) => t.id === orderId);
  if (!o) return;
  const w = window.open('', '_blank', 'width=420,height=640');
  if (!w) { alert('Pop-ups are blocked; allow them to print a ticket.'); return; }
  const rows = o.items.map((i) => `<tr><td>${i.seat_number}</td><td>${esc(i.resident_name || i.guest_label || 'Guest')}</td><td>${i.quantity}× ${esc(i.item_name)}${i.course > 1 ? ` (course ${i.course}${i.course_status === 'held' ? ', HELD' : ''})` : ''}${i.modifiers ? ` — ${esc(i.modifiers)}` : ''}${i.special_instructions ? ` — ${esc(i.special_instructions)}` : ''}</td></tr>`).join('');
  w.document.write(`<!DOCTYPE html><html><head><title>Ticket — ${esc(o.table_label || 'Table')}</title><style>body{font-family:monospace;font-size:15px;margin:16px}table{border-collapse:collapse;width:100%}td{border-bottom:1px dashed #999;padding:4px 2px;vertical-align:top}h1{font-size:19px}</style></head><body><h1>${esc(o.table_label || 'Table')} — ${esc(o.meal_period || '')}</h1><p>Server: ${esc(o.server_name || '')} · Status: ${esc(o.status)} · Sent: ${esc(new Date(o.sent_at).toLocaleTimeString())}${o.order_type === 'in_room' ? ' · IN-ROOM TRAY' : ''}</p><table>${rows}</table><p>Printed ticket — the kitchen display remains the live record.</p><script>window.onload=()=>window.print()<\/script></body></html>`);
  w.document.close();
}

// ---------------- Manager ----------------
async function loadManagerResidents() {
  const rows = await api('/residents').catch(() => []);
  $('mtab-residents').innerHTML = `<h2>Residents</h2>` +
    rows.map((r) => `<div class="result-row"><div><strong>${esc(r.first_name)} ${esc(r.last_name)}</strong> · Apt ${esc(r.apartment_number)}${r.has_photo ? ' · 📷 photo on file' : ''}${celebrationBadges(r)}${dietaryBadges(r)}` +
      (r.plan ? `<br><span class="muted">Meal plan: ${esc(r.plan.plan_name)} — balance ${esc(r.plan.balance_display)}</span>` : '') +
      (r.preference_notes ? `<br><span class="muted">Prefers: ${esc(r.preference_notes)}</span>` : '') + `</div>` +
      `<span><button class="btn small" data-diet="${r.id}">Edit dietary</button> <button class="btn small" data-photo="${r.id}">${r.has_photo ? 'Replace photo' : 'Add photo'}</button>${r.has_photo ? ` <button class="btn small" data-photo-remove="${r.id}">Remove photo</button>` : ''}</span></div>` +
      `<div class="result-row" id="photo-row-${r.id}" hidden><div><input type="file" id="photo-file-${r.id}" accept="image/*"><label style="font-weight:400"><input type="checkbox" id="photo-consent-${r.id}" style="width:auto"> The resident or their representative has consented to this photo being stored for identity confirmation at the table.</label></div><button class="btn small primary" data-photo-upload="${r.id}">Upload photo</button></div>`).join('') +
    `<h3>Add resident</h3><div class="row"><input id="nr-first" placeholder="First name"><input id="nr-last" placeholder="Last name"><input id="nr-apt" placeholder="Apartment #"></div>
     <div class="row"><input id="nr-pref" placeholder="Preference notes (optional)"><input id="nr-birth" type="date" aria-label="Birth date"></div>
     <button class="btn primary" id="nr-add">Add resident</button> <span id="nr-msg" class="muted"></span>`;
  $('nr-add').addEventListener('click', async () => {
    try {
      await api('/residents', { method: 'POST', body: { first_name: $('nr-first').value, last_name: $('nr-last').value, apartment_number: $('nr-apt').value, preference_notes: $('nr-pref').value, birth_date: $('nr-birth').value || null } });
      loadManagerResidents();
    } catch (e) { $('nr-msg').textContent = e.message; }
  });
  document.querySelectorAll('[data-photo]').forEach((b) => b.addEventListener('click', () => { $(`photo-row-${b.dataset.photo}`).hidden = false; }));
  document.querySelectorAll('[data-photo-remove]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Remove this resident\'s photo?')) return;
    await api(`/residents/${b.dataset.photoRemove}/photo`, { method: 'PUT', body: { photo_data_url: null } });
    loadManagerResidents();
  }));
  document.querySelectorAll('[data-photo-upload]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.photoUpload;
    const file = $(`photo-file-${id}`).files[0];
    if (!file) { alert('Choose an image file first.'); return; }
    if (!$(`photo-consent-${id}`).checked) { alert('Consent must be confirmed before a photo can be stored.'); return; }
    const dataUrl = await new Promise((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.onerror = reject; fr.readAsDataURL(file); });
    try {
      await api(`/residents/${id}/photo`, { method: 'PUT', body: { photo_data_url: dataUrl, consent_confirmed: true } });
      loadManagerResidents();
    } catch (e) { alert(e.message); }
  }));
  document.querySelectorAll('[data-diet]').forEach((b) => b.addEventListener('click', async () => {
    const r = rows.find((x) => x.id === b.dataset.diet);
    const allergies = prompt('Allergies (comma separated):', (r.dietary && r.dietary.allergies.join(', ')) || '');
    if (allergies === null) return;
    const diet = prompt('Diet type (regular, diabetic, low-sodium, renal, low-fat, heart-healthy):', (r.dietary && r.dietary.diet_type) || 'regular');
    if (diet === null) return;
    const texture = prompt('Texture (regular, mechanical soft, pureed):', (r.dietary && r.dietary.texture) || 'regular');
    if (texture === null) return;
    const alcohol = confirm('Is this resident allowed alcohol? OK = allowed, Cancel = not allowed.');
    await api(`/residents/${r.id}/dietary`, { method: 'PUT', body: { allergies: allergies.split(',').map((s) => s.trim()).filter(Boolean), diet_type: diet, texture, alcohol_allowed: alcohol } });
    loadManagerResidents();
  }));
}
async function loadManagerMenu() {
  const items = await api('/menu').catch(() => []);
  $('mtab-menu').innerHTML = `<h2>Menu</h2><table class="grid"><tr><th>Item</th><th>Meal</th><th>Category</th><th>Price</th><th>Station</th><th>Plan</th><th>Allergens</th><th>86</th></tr>` +
    items.map((i) => `<tr><td>${esc(i.name)}</td><td>${esc(i.meal_period)}</td><td>${esc(i.category)}</td><td>${money(i.price_cents)}</td><td>${esc(i.station || 'kitchen')}</td><td>${i.plan_eligible === false ? 'not eligible' : `${i.plan_cost_units != null ? i.plan_cost_units : 1} unit(s)`}</td><td>${esc(i.allergen_tags.join(', '))}</td><td><button class="btn small" data-m86="${i.id}:${i.is_86d ? '0' : '1'}">${i.is_86d ? 'Un-86' : '86 it'}</button></td></tr>`).join('') + '</table>' +
    `<h3>Add menu item</h3><div class="row"><input id="nm-name" placeholder="Name"><select id="nm-period"><option>breakfast</option><option>lunch</option><option>dinner</option></select><select id="nm-cat"><option>entrée</option><option>starter</option><option>side</option><option>beverage</option><option>alcohol</option><option>dessert</option></select></div>
     <div class="row"><input id="nm-allergens" placeholder="Allergen tags (comma separated)"><input id="nm-flags" placeholder="Nutrition flags: high-sugar, high-sodium…"><select id="nm-texture"><option>regular</option><option>mechanical soft</option><option>pureed</option></select></div>
     <div class="row"><input id="nm-price" type="number" min="0" step="1" placeholder="Price (cents, e.g. 850 = $8.50)"><input id="nm-plancost" type="number" min="0" step="1" placeholder="Plan cost (units, e.g. 1)"><select id="nm-station"><option>kitchen</option><option>grill</option><option>salad</option><option>bar</option><option>dessert</option></select></div>
     <div class="row"><input id="nm-cal" type="number" min="0" placeholder="Calories (facility-entered)"><input id="nm-sodium" type="number" min="0" placeholder="Sodium mg (facility-entered)"><input id="nm-sugar" type="number" min="0" placeholder="Sugar g (facility-entered)"><input id="nm-protein" type="number" min="0" placeholder="Protein g (facility-entered)"></div>
     <label style="font-weight:400"><input type="checkbox" id="nm-eligible" style="width:auto" checked> Eligible under meal plans</label>
     <button class="btn primary" id="nm-add">Add item</button> <span id="nm-msg" class="muted"></span>`;
  $('nm-add').addEventListener('click', async () => {
    try {
      const nutrition = {};
      if ($('nm-cal').value) nutrition.calories = Number($('nm-cal').value);
      if ($('nm-sodium').value) nutrition.sodium_mg = Number($('nm-sodium').value);
      if ($('nm-sugar').value) nutrition.sugar_g = Number($('nm-sugar').value);
      if ($('nm-protein').value) nutrition.protein_g = Number($('nm-protein').value);
      await api('/menu', { method: 'POST', body: { name: $('nm-name').value, meal_period: $('nm-period').value, category: $('nm-cat').value, allergen_tags: $('nm-allergens').value.split(',').map((s) => s.trim()).filter(Boolean), nutrition_flags: $('nm-flags').value.split(',').map((s) => s.trim()).filter(Boolean), texture: $('nm-texture').value, price_cents: Number($('nm-price').value) || 0, plan_cost_units: $('nm-plancost').value === '' ? 1 : Number($('nm-plancost').value), station: $('nm-station').value, nutrition, plan_eligible: $('nm-eligible').checked } });
      loadManagerMenu();
    } catch (e) { $('nm-msg').textContent = e.message; }
  });
  document.querySelectorAll('[data-m86]').forEach((b) => b.addEventListener('click', async () => {
    const [id, val] = b.dataset.m86.split(':');
    await api(`/menu/${id}`, { method: 'PATCH', body: { is_86d: val === '1' } });
    loadManagerMenu();
  }));
}
async function loadManagerStaff() {
  const staff = await api('/staff').catch(() => []);
  const shifts = await api('/shifts').catch(() => []);
  $('mtab-staff').innerHTML = `<h2>Staff accounts</h2>` +
    staff.map((s) => `<div class="result-row"><div><strong>${esc(s.full_name)}</strong> · ${esc(s.login_name)} · ${esc(s.role)} ${s.active ? '' : '· <span class="badge allergy">inactive</span>'}</div><input type="password" placeholder="New password" data-pw-input="${s.id}" autocomplete="new-password"><button class="btn small" data-set-pw="${s.id}">Set password</button><button class="btn small" data-toggle-staff="${s.id}:${s.active ? '0' : '1'}">${s.active ? 'Deactivate' : 'Reactivate'}</button><span class="muted" data-pw-msg="${s.id}"></span></div>`).join('') +
    `<h3>Create account</h3><div class="row"><input id="ns-name" placeholder="Full name"><input id="ns-login" placeholder="Login name"><input id="ns-pass" type="password" placeholder="Password"><select id="ns-role"><option>server</option><option>kitchen</option><option>manager</option></select></div>
     <button class="btn primary" id="ns-add">Create account</button> <span id="ns-msg" class="muted"></span>
     <h3>Today's roster</h3>` +
    (shifts.length ? shifts.map((s) => `<div class="seat-chip"><span>${esc(s.meal_period)} — ${esc(s.staff_name || '')} (${esc(s.role_on_shift)})</span></div>`).join('') : '<p class="muted">No roster entries for today yet.</p>') +
    `<div class="row"><select id="sh-staff">${staff.filter((s) => s.active).map((s) => `<option value="${s.id}">${esc(s.full_name)}</option>`).join('')}</select><select id="sh-period"><option>breakfast</option><option>lunch</option><option>dinner</option></select><button class="btn" id="sh-add">Add to today's roster</button></div>`;
  $('ns-add').addEventListener('click', async () => {
    try {
      await api('/staff', { method: 'POST', body: { full_name: $('ns-name').value, login_name: $('ns-login').value, password: $('ns-pass').value, role: $('ns-role').value } });
      loadManagerStaff();
    } catch (e) { $('ns-msg').textContent = e.message; }
  });
  $('sh-add').addEventListener('click', async () => {
    await api('/shifts', { method: 'POST', body: { service_date: new Date().toISOString().slice(0, 10), meal_period: $('sh-period').value, staff_id: $('sh-staff').value, role_on_shift: 'server' } });
    loadManagerStaff();
  });
  document.querySelectorAll('[data-toggle-staff]').forEach((b) => b.addEventListener('click', async () => {
    const [id, val] = b.dataset.toggleStaff.split(':');
    await api(`/staff/${id}`, { method: 'PATCH', body: { active: val === '1' } });
    loadManagerStaff();
  }));
  document.querySelectorAll('[data-set-pw]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.setPw;
    const input = document.querySelector(`[data-pw-input="${id}"]`);
    const msg = document.querySelector(`[data-pw-msg="${id}"]`);
    const pw = input ? input.value : '';
    if (!pw) { if (msg) msg.textContent = 'Type a new password first, then press Set password.'; return; }
    const acct = staff.find((s) => s.id === id);
    try {
      await api(`/staff/${id}`, { method: 'PATCH', body: { password: pw } });
      input.value = '';
      // No list reload here: the confirmation message must stay visible.
      if (msg) msg.textContent = `Password updated for ${acct ? acct.full_name : 'this account'}.`;
    } catch (e) { if (msg) msg.textContent = e.message; }
  }));
}
async function loadReports() {
  const period = 'dinner';
  const rep = await api(`/reports/summary?meal_period=${period}`).catch(() => null);
  if (!rep) { $('mtab-reports').innerHTML = '<h2>Reports</h2><p class="muted">Reports unavailable.</p>'; return; }
  const kv = (obj) => Object.entries(obj || {}).map(([k, v]) => `${esc(k)}: ${v}`).join('\n') || '—';
  $('mtab-reports').innerHTML = `<h2>Reports — ${esc(rep.date)}</h2>
    <p><strong>Total orders:</strong> ${rep.total_orders} · <strong>Average send-to-ready:</strong> ${rep.avg_send_to_ready_minutes != null ? `${rep.avg_send_to_ready_minutes} min` : '—'}</p>
    <h3>Orders by meal period</h3><p class="kv">${kv(rep.by_meal_period)}</p>
    <h3>Orders by server</h3><p class="kv">${kv(rep.by_server)}</p>
    <h3>Items by resident</h3><p class="kv">${kv(rep.by_resident)}</p>
    <h3>Dietary override log</h3><p class="kv">${rep.dietary_overrides.length ? rep.dietary_overrides.map((o) => `${esc(o.at)} — ${esc(o.detail)}`).join('\n') : 'No overrides today.'}</p>
    <h3>⚠ Missed-meal check — dinner</h3><p class="kv">${rep.missed_meals && rep.missed_meals.length ? rep.missed_meals.map((m) => `${esc(m.name)} (Apt ${esc(m.apartment_number)}) — no dinner order yet; please check on them.`).join('\n') : 'Every resident has a dinner order.'}</p>
    <h3>Billing / accounting export</h3>
    <p><a class="btn" href="/api/reports/export.csv" download>⬇ Download today's charges (CSV)</a></p>
    <div id="integrations-box"><p class="muted">Loading integration status…</p></div>`;
  api('/integrations').then((data) => {
    $('integrations-box').innerHTML = '<h3>Integrations</h3>' + data.integrations.map((i) =>
      `<div class="result-row"><div><strong>${esc(i.name)}</strong> — ${i.status === 'available' ? '<span class="badge">Available</span>' : '<span class="badge allergy">Not connected</span>'}<br><span class="muted">${esc(i.detail)}</span></div></div>`).join('');
  }).catch(() => { $('integrations-box').innerHTML = ''; });
}
async function loadSettingsTab() {
  const s = await api('/settings');
  $('mtab-settings').innerHTML = `<h2>Facility settings</h2>
    <p><strong>${esc(s.facility_name || '')}</strong></p>
    <label><input type="checkbox" id="set-alcohol" style="width:auto" ${s.alcohol_enabled ? 'checked' : ''}> Alcohol service enabled (facility policy)</label>
    <button class="btn primary" id="set-save">Save</button> <span id="set-msg" class="muted"></span>`;
  $('set-save').addEventListener('click', async () => {
    await api('/settings', { method: 'PATCH', body: { alcohol_enabled: $('set-alcohol').checked } });
    $('set-msg').textContent = 'Saved.';
  });
}

// ---------------- Family menu (public, Wave 5) ----------------
$('family-btn').addEventListener('click', async () => {
  const card = $('family-card');
  card.hidden = !card.hidden;
  if (card.hidden) return;
  try {
    const data = await api('/public/menu');
    const byPeriod = {};
    for (const i of data.items) { (byPeriod[i.meal_period] = byPeriod[i.meal_period] || []).push(i); }
    $('family-menu').innerHTML = Object.entries(byPeriod).map(([period, items]) =>
      `<h3 style="text-transform:capitalize">${esc(period)}</h3>` + items.map((i) => {
        const n = i.nutrition || {};
        const nut = Object.keys(n).length ? `${n.calories != null ? `${n.calories} cal` : ''}${n.sodium_mg != null ? ` · sodium ${n.sodium_mg} mg` : ''}${n.sugar_g != null ? ` · sugar ${n.sugar_g} g` : ''}${n.protein_g != null ? ` · protein ${n.protein_g} g` : ''}` : 'Nutrition: not entered';
        return `<div class="result-row"><div><strong>${esc(i.name)}</strong> <span class="muted">(${esc(i.category)})</span>${i.is_86d ? ' <span class="badge allergy">Sold out today</span>' : ''}<br><span class="muted">${esc(i.description || '')}</span><br><span class="muted">${esc(nut)}${i.allergen_tags.length ? ` · Contains: ${esc(i.allergen_tags.join(', '))}` : ''}</span></div></div>`;
      }).join('')).join('') || '<p class="muted">No menu published yet.</p>';
  } catch (e) { $('family-menu').innerHTML = `<p class="error">${esc(e.message)}</p>`; }
});

// ---------------- Voice-assisted ordering (Wave 5) ----------------
// An accelerator on the touch flow only: speech fills a note or triggers
// "the usual" / quick-repeat. Sending always goes through the normal
// review screen and the server-side dietary hard stops.
$('voice-btn').addEventListener('click', () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { $('voice-msg').textContent = 'Voice is not available in this browser — the touch flow works as usual.'; return; }
  const rec = new SR();
  rec.lang = state.lang === 'es' ? 'es-US' : 'en-US';
  $('voice-msg').textContent = 'Listening… say "usual", "repeat", or dictate a note for the last item added.';
  rec.onresult = (ev) => {
    const text = ev.results[0][0].transcript.trim();
    const lower = text.toLowerCase();
    $('voice-msg').textContent = `Heard: “${text}”`;
    if (lower.includes('usual')) { $('usual-btn').click(); return; }
    if (lower.includes('repeat') || lower.includes('last time') || lower.includes('otra vez')) { $('repeat-btn').click(); return; }
    const last = state.cart[state.cart.length - 1];
    if (last) { last.special_instructions = text; renderReview(); }
    else $('voice-msg').textContent = 'Add an item first, then dictate its note.';
  };
  rec.onerror = () => { $('voice-msg').textContent = 'Voice did not come through — the touch flow works as usual.'; };
  rec.start();
});

// ---------------- Handover notes (B-09) ----------------
async function loadHandover() {
  const rows = await api('/handover').catch(() => []);
  $('handover-list').innerHTML = rows.length ? rows.map((r) =>
    `<div class="seat-chip"><span>${esc(r.note)}<br><span class="muted">${esc(r.author_name || '')}${r.meal_period ? ` · ${esc(r.meal_period)}` : ''} · ${esc(new Date(r.created_at).toLocaleTimeString())}</span></span></div>`).join('')
    : '<p class="muted">No handover notes yet today.</p>';
}
$('handover-add').addEventListener('click', async () => {
  try {
    await api('/handover', { method: 'POST', body: { note: $('handover-note').value } });
    $('handover-note').value = '';
    $('handover-msg').textContent = 'Note added for the next shift.';
    loadHandover();
  } catch (e) { $('handover-msg').textContent = e.message; }
});

// ---------------- Pre-orders (Wave 3) ----------------
let poSearchTimer;
$('po-search').addEventListener('input', () => {
  clearTimeout(poSearchTimer);
  poSearchTimer = setTimeout(async () => {
    const q = $('po-search').value.trim();
    if (!q) { $('po-results').innerHTML = ''; return; }
    const rows = await api(`/residents?q=${encodeURIComponent(q)}`).catch(() => []);
    $('po-results').innerHTML = rows.map((r) =>
      `<div class="result-row"><div><strong>${esc(r.first_name)} ${esc(r.last_name)}</strong> · Apt ${esc(r.apartment_number)}${dietaryBadges(r)}</div>` +
      `<button class="btn small" data-po-pick="${r.id}" data-name="${esc(r.first_name)} ${esc(r.last_name)}">Plan for this resident</button></div>`).join('');
    document.querySelectorAll('[data-po-pick]').forEach((b) => b.addEventListener('click', async () => {
      state.poResident = { id: b.dataset.poPick, name: b.dataset.name };
      state.poCart = [];
      $('po-for').textContent = `Pre-order for ${b.dataset.name} — ${$('po-date').value || 'pick a date'} · ${$('po-period').value}`;
      $('po-builder').hidden = false;
      await loadPoMenu();
      renderPoReview();
    }));
  }, 200);
});
async function loadPoMenu() {
  state.poMenu = await api(`/menu?meal_period=${encodeURIComponent($('po-period').value)}`).catch(() => []);
  $('po-menu').innerHTML = state.poMenu.map((i) =>
    `<button class="menu-item ${i.is_86d || !i.available ? 'is86' : ''}" data-po-item="${i.id}" ${i.is_86d || !i.available ? 'disabled' : ''}>${esc(i.name)}<small>${esc(i.category)} · ${money(i.price_cents)}${i.allergen_tags.length ? ` · contains: ${esc(i.allergen_tags.join(', '))}` : ''}</small></button>`).join('');
  document.querySelectorAll('[data-po-item]').forEach((b) => b.addEventListener('click', () => {
    const item = state.poMenu.find((m) => m.id === b.dataset.poItem);
    state.poCart.push({ menu_item_id: item.id, item_name: item.name, quantity: 1 });
    renderPoReview();
  }));
}
$('po-period').addEventListener('change', () => { if (state.poResident) loadPoMenu(); });
function renderPoReview() {
  $('po-review').innerHTML = state.poCart.length ? state.poCart.map((c, i) =>
    `<div class="seat-chip"><span>${esc(c.item_name)} ×${c.quantity}</span><button class="btn small" data-po-del="${i}">Remove</button></div>`).join('')
    : '<p class="muted">Nothing added yet.</p>';
  document.querySelectorAll('[data-po-del]').forEach((b) => b.addEventListener('click', () => { state.poCart.splice(Number(b.dataset.poDel), 1); renderPoReview(); }));
}
async function savePreorder(submit) {
  $('po-error').textContent = '';
  if (!state.poResident) { $('po-error').textContent = 'Pick a resident first.'; return; }
  if (!$('po-date').value) { $('po-error').textContent = 'Pick a service date.'; return; }
  if (!state.poCart.length) { $('po-error').textContent = 'Add at least one item.'; return; }
  try {
    const pre = await api('/preorders', { method: 'POST', body: { resident_id: state.poResident.id, service_date: $('po-date').value, meal_period: $('po-period').value, items: state.poCart.map((c) => ({ menu_item_id: c.menu_item_id, quantity: c.quantity })) } });
    if (submit) await api(`/preorders/${pre.id}/submit`, { method: 'POST' });
    state.poCart = []; $('po-builder').hidden = true;
    alert(submit ? 'Pre-order saved and sent for manager review.' : 'Pre-order saved (still open — submit it when ready).');
    loadPreorderList();
  } catch (e) {
    if (e.status === 422 && e.data.blocked) {
      $('po-error').textContent = 'Dietary hard stop: ' + e.data.blocked.flatMap((b) => b.conflicts.map((c) => c.detail)).join(' ');
    } else $('po-error').textContent = e.message;
  }
}
$('po-save').addEventListener('click', () => savePreorder(false));
$('po-submit').addEventListener('click', () => savePreorder(true));
async function loadPreorderList() {
  const rows = await api('/preorders').catch(() => []);
  $('po-list').innerHTML = rows.length ? rows.map((p) =>
    `<div class="result-row"><div><strong>${esc(p.resident_name || '')}</strong> · ${esc(p.service_date)} · ${esc(p.meal_period)} · <span class="status">${esc(p.status.replace('_', ' '))}</span><br><span class="muted">${p.items.map((i) => `${i.quantity}× ${esc(i.item_name)}`).join(', ')}</span>${p.review_note ? `<br><span class="muted">Manager: ${esc(p.review_note)}</span>` : ''}</div></div>`).join('')
    : '<p class="muted">No pre-orders yet.</p>';
}

// ---------------- Manager: meal plans (Wave 2) ----------------
async function loadPlans() {
  const plansList = await api('/plans').catch(() => []);
  const accounts = await api('/plans/accounts').catch(() => []);
  $('mtab-plans').innerHTML = `<h2>Meal plans</h2>` +
    plansList.map((p) => `<div class="result-row"><div><strong>${esc(p.name)}</strong> · ${esc(p.plan_type)} · allowance ${p.plan_type === 'credits' ? money(p.period_allowance) : `${p.period_allowance} ${esc(p.plan_type)}`} · overage: ${esc(p.overage_policy)} ${p.active ? '' : '· <span class="badge allergy">inactive</span>'}</div></div>`).join('') +
    `<h3>Create plan</h3><div class="row"><input id="np-name" placeholder="Plan name"><select id="np-type"><option>credits</option><option>meals</option><option>points</option></select><input id="np-allow" type="number" min="0" placeholder="Period allowance (cents for credits)"><select id="np-over"><option>allow</option><option>block</option></select></div>
     <button class="btn primary" id="np-add">Create plan</button> <span id="np-msg" class="muted"></span>
     <h3>Resident accounts</h3>` +
    (accounts.length ? accounts.map((a) => `<div class="result-row"><div><strong>${esc(a.resident_name || '')}</strong> · Apt ${esc(a.apartment_number || '')} · ${esc(a.plan_name || '')} — balance <strong>${esc(a.balance_display || '')}</strong> <span class="muted">(${esc(a.period_label || '')})</span></div><span><input type="number" id="adj-${a.resident_id}" placeholder="+/- units" style="width:110px"> <button class="btn small" data-adj="${a.resident_id}">Adjust</button></span></div>`).join('') : '<p class="muted">No plan accounts yet.</p>') +
    `<h3>Assign a plan</h3><div class="row"><input id="as-search" placeholder="Search resident by name or apartment #"><select id="as-plan">${plansList.filter((p) => p.active).map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></div><div id="as-results"></div>
     <h3>New period</h3><p class="muted">Resetting the period restores every account to its plan allowance and writes a ledger row per account.</p>
     <button class="btn" id="plan-reset">Reset period for all accounts</button> <span id="plan-reset-msg" class="muted"></span>
     <h3>Recent ledger</h3><div id="plan-txns"><p class="muted">Loading…</p></div>`;
  $('np-add').addEventListener('click', async () => {
    try {
      await api('/plans', { method: 'POST', body: { name: $('np-name').value, plan_type: $('np-type').value, period_allowance: Number($('np-allow').value) || 0, overage_policy: $('np-over').value } });
      loadPlans();
    } catch (e) { $('np-msg').textContent = e.message; }
  });
  $('plan-reset').addEventListener('click', async () => {
    if (!confirm('Reset the period for ALL plan accounts? Balances return to the plan allowance.')) return;
    const r = await api('/plans/reset-period', { method: 'POST', body: {} });
    $('plan-reset-msg').textContent = `Reset ${r.accounts_reset} account(s) for ${r.period_label}.`;
    loadPlans();
  });
  document.querySelectorAll('[data-adj]').forEach((b) => b.addEventListener('click', async () => {
    const amount = Number($(`adj-${b.dataset.adj}`).value);
    if (!amount) return;
    await api(`/plans/accounts/${b.dataset.adj}/adjust`, { method: 'POST', body: { amount_units: amount, note: 'Manager adjustment (backend)' } });
    loadPlans();
  }));
  let asTimer;
  $('as-search').addEventListener('input', () => {
    clearTimeout(asTimer);
    asTimer = setTimeout(async () => {
      const q = $('as-search').value.trim();
      if (!q) { $('as-results').innerHTML = ''; return; }
      const rows = await api(`/residents?q=${encodeURIComponent(q)}`).catch(() => []);
      $('as-results').innerHTML = rows.map((r) => `<div class="result-row"><div><strong>${esc(r.first_name)} ${esc(r.last_name)}</strong> · Apt ${esc(r.apartment_number)}</div><button class="btn small" data-assign="${r.id}">Assign selected plan</button></div>`).join('');
      document.querySelectorAll('[data-assign]').forEach((b) => b.addEventListener('click', async () => {
        await api('/plans/assign', { method: 'POST', body: { resident_id: b.dataset.assign, plan_id: $('as-plan').value } });
        loadPlans();
      }));
    }, 200);
  });
  const txns = await api('/plans/transactions').catch(() => []);
  $('plan-txns').innerHTML = txns.length ? txns.slice(0, 20).map((t) => `<div class="seat-chip"><span>${esc(t.kind)} · ${t.amount_units} units · balance after ${t.balance_after}<br><span class="muted">${esc(t.note || '')} · ${esc(new Date(t.created_at).toLocaleString())}</span></span></div>`).join('') : '<p class="muted">No ledger rows yet.</p>';
}

// ---------------- Manager: pre-order review (Wave 3) ----------------
async function loadManagerPreorders() {
  const rows = await api('/preorders').catch(() => []);
  const render = (list) => list.length ? list.map((p) =>
    `<div class="result-row"><div><strong>${esc(p.resident_name || '')}</strong> (Apt ${esc(p.apartment_number || '')}) · ${esc(p.service_date)} · ${esc(p.meal_period)} · <span class="status">${esc(p.status.replace('_', ' '))}</span><br><span class="muted">${p.items.map((i) => `${i.quantity}× ${esc(i.item_name)}`).join(', ')}</span>${p.review_note ? `<br><span class="muted">Note: ${esc(p.review_note)}</span>` : ''}</div>` +
    `<span>${p.status === 'pending_review' ? `<button class="btn small primary" data-review="${p.id}:approved">Approve</button> <button class="btn small" data-review="${p.id}:needs_adjustment">Needs adjustment</button> <button class="btn small" data-review="${p.id}:no_service">No service</button>` : ''}${p.status === 'approved' ? `<button class="btn small primary" data-release="${p.id}">Release to kitchen</button>` : ''}</span></div>`).join('')
    : '<p class="muted">Nothing here.</p>';
  $('mtab-preorders').innerHTML = `<h2>Pre-orders</h2><h3>Awaiting review</h3>${render(rows.filter((p) => p.status === 'pending_review'))}<h3>Approved — ready to release</h3>${render(rows.filter((p) => p.status === 'approved'))}<h3>All pre-orders</h3>${render(rows)}`;
  document.querySelectorAll('[data-review]').forEach((b) => b.addEventListener('click', async () => {
    const [id, decision] = b.dataset.review.split(':');
    const note = decision === 'approved' ? '' : (prompt('Note for the server (optional):') || '');
    await api(`/preorders/${id}/review`, { method: 'POST', body: { decision, note } });
    loadManagerPreorders();
  }));
  document.querySelectorAll('[data-release]').forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/preorders/${b.dataset.release}/release`, { method: 'POST', body: {} }); loadManagerPreorders(); }
    catch (e) { alert(e.message); }
  }));
}

// ---------------- Self-ordering (Wave 5) ----------------
let selfSearchTimer;
$('self-search').addEventListener('input', () => {
  clearTimeout(selfSearchTimer);
  selfSearchTimer = setTimeout(async () => {
    const q = $('self-search').value.trim();
    if (!q) { $('self-results').innerHTML = ''; return; }
    const rows = await api(`/residents?q=${encodeURIComponent(q)}`).catch(() => []);
    $('self-results').innerHTML = rows.map((r) =>
      `<div class="result-row"><div><strong>${esc(r.first_name)} ${esc(r.last_name)}</strong> · Apt ${esc(r.apartment_number)}${r.has_photo ? ' · 📷' : ''}${dietaryBadges(r)}</div>` +
      `<button class="btn small" data-self-pick="${r.id}" data-name="${esc(r.first_name)} ${esc(r.last_name)}">This is me</button></div>`).join('');
    document.querySelectorAll('[data-self-pick]').forEach((b) => b.addEventListener('click', async () => {
      state.selfResident = { id: b.dataset.selfPick, name: b.dataset.name };
      state.selfCart = [];
      $('self-for').textContent = `Ordering for ${b.dataset.name}`;
      $('self-builder').hidden = false;
      await loadSelfMenu();
      renderSelfReview();
    }));
  }, 200);
});
async function loadSelfMenu() {
  const items = await api(`/menu?meal_period=${encodeURIComponent($('self-period').value)}`).catch(() => []);
  $('self-menu').innerHTML = items.map((i) =>
    `<button class="menu-item ${i.is_86d || !i.available ? 'is86' : ''}" data-self-item="${i.id}" data-name="${esc(i.name)}" ${i.is_86d || !i.available ? 'disabled' : ''}>${esc(i.name)}<small>${esc(i.category)}${i.allergen_tags.length ? ` · contains: ${esc(i.allergen_tags.join(', '))}` : ''}${i.is_86d ? ' · sold out' : ''}</small></button>`).join('');
  document.querySelectorAll('[data-self-item]').forEach((b) => b.addEventListener('click', () => {
    state.selfCart.push({ menu_item_id: b.dataset.selfItem, item_name: b.dataset.name, quantity: 1 });
    renderSelfReview();
  }));
}
$('self-period').addEventListener('change', () => { if (state.selfResident) loadSelfMenu(); });
function renderSelfReview() {
  $('self-review').innerHTML = state.selfCart.length ? state.selfCart.map((c, i) =>
    `<div class="seat-chip"><span>${esc(c.item_name)} ×${c.quantity}</span><button class="btn small" data-self-del="${i}">Remove</button></div>`).join('')
    : '<p class="muted">Nothing added yet. Tap dishes to add them.</p>';
  document.querySelectorAll('[data-self-del]').forEach((b) => b.addEventListener('click', () => { state.selfCart.splice(Number(b.dataset.selfDel), 1); renderSelfReview(); }));
}
$('self-send').addEventListener('click', async () => {
  $('self-error').textContent = ''; $('self-msg').textContent = '';
  if (!state.selfCart.length) { $('self-error').textContent = 'Add at least one dish first.'; return; }
  try {
    await api('/self-orders', { method: 'POST', body: { resident_id: state.selfResident.id, meal_period: $('self-period').value, mode: $('self-mode').value, items: state.selfCart.map((c) => ({ menu_item_id: c.menu_item_id, quantity: c.quantity })) } });
    state.selfCart = [];
    renderSelfReview();
    $('self-msg').textContent = $('self-mode').value === 'in_room'
      ? 'Thank you — your order is with the kitchen and will be brought to your room.'
      : 'Thank you — your order is with the kitchen.';
  } catch (e) {
    // No override exists on this channel by design: the resident is told
    // in plain words and a staff member helps (server-side hard stop).
    $('self-error').textContent = e.message;
  }
});

applyLang();
boot();
