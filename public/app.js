'use strict';
/* ResiDine frontend. All rules are enforced by the API; this file only
   renders and collects. An order counts as Sent only after the API
   confirms it. */
const $ = (id) => document.getElementById(id);
// [safe-storage:start]
// Wave 12 hotfix — safe device storage. Some browsers and embedded
// webviews refuse localStorage outright (blocked cookies or site
// data, strict in-app browser settings): even reading it throws.
// This script once read it in the state literal below — its first
// top-level statement — so on such a browser the whole script died
// before any event handler attached: the page rendered in full and
// every button was dead. All storage access now goes through
// storeGet / storeSet; when the real store throws, an in-memory map
// holds the preference for the session instead. Keys and values are
// unchanged ('rd-lang', 'rd-large-text'), so behavior on a healthy
// browser is identical.
const memoryStore = new Map();
function storeGet(key, fallback = null) {
  try {
    const value = localStorage.getItem(key);
    if (value !== null && value !== undefined) return value;
  } catch { /* storage refused — fall through to the session copy */ }
  return memoryStore.has(key) ? memoryStore.get(key) : fallback;
}
function storeSet(key, value) {
  memoryStore.set(key, String(value));
  try { localStorage.setItem(key, value); } catch { /* the session copy above carries it */ }
}
// [safe-storage:end]
const state = { me: null, settings: null, seats: [], party: null, cart: [], menu: [], menuAll: null, myOrders: [], floorView: 'floor', floorStates: [], lastBlocked: null, lang: storeGet('rd-lang') || 'en', selfResident: null, selfCart: [], poResident: null, poCart: [], poMenu: [], kdsTickets: [], largeText: storeGet('rd-large-text') === '1', cycleSel: null, challengeToken: null, account: null, enrolling: false, resetTimer: null, codeTimer: null };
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

// Wave 9: large-text mode for resident-facing surfaces (kiosk /
// in-room self-ordering and, via the same stored preference, the
// dining-room board). It is a display preference only — persisted per
// device in localStorage, like the language choice — and it scales
// the resident surfaces without changing staff workflows.
function applyLargeText() {
  document.body.classList.toggle('large-text', state.largeText);
  const btn = $('text-toggle');
  if (btn) btn.textContent = state.largeText ? 'A− Regular text' : 'A+ Large text';
}
// Wave 9: skeleton loading rows in the design system's shapes, shown
// while a screen's first data is in flight (never as fake content).
function skeletonRows(n = 3) {
  return `<div class="skeleton-wrap" aria-hidden="true">${'<div class="skeleton-row"><span class="sk sk-block"></span><span class="sk sk-line"></span></div>'.repeat(n)}</div>`;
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
// Wave 11: in-flight affordance for the buttons whose request gates a
// whole screen (sign-in, Send). A slow response must never look like
// a dead tap: the button disables and says what it is doing until the
// request settles, then its original label is restored either way.
function setBusy(btn, busy, busyLabel) {
  if (!btn) return;
  if (busy) {
    if (btn.dataset.label === undefined) btn.dataset.label = btn.textContent;
    btn.disabled = true;
    if (busyLabel) btn.textContent = busyLabel;
  } else {
    btn.disabled = false;
    if (btn.dataset.label !== undefined) { btn.textContent = btn.dataset.label; delete btn.dataset.label; }
  }
}
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// Wave 7: inline SVG icon set for the main actions (stroke icons, no
// external assets, inherit currentColor).
const ICONS = {
  orders: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  covers: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3 2.8-4.5 5.5-4.5S13.9 16 14.5 19"/><path d="M16 5.4a3.2 3.2 0 0 1 0 5.9M17.8 14.9c1.6.7 2.5 2 2.8 4.1"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  alert: '<path d="M12 4 2.8 20h18.4z"/><path d="M12 10v4.2"/><circle cx="12" cy="17" r=".4" fill="currentColor"/>',
  ticket: '<path d="M4 8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2.2a2.8 2.8 0 0 0 0 5.6V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2.2a2.8 2.8 0 0 0 0-5.6z"/><path d="M13 6v2M13 11v2M13 16v2"/>',
  print: '<path d="M7 8V4h10v4"/><rect x="4" y="8" width="16" height="8" rx="2"/><path d="M7 13h10v7H7z"/>',
  send: '<path d="M21 3 10.5 13.5"/><path d="M21 3 14 21l-3.5-7.5L3 10z"/>',
  board: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4M7 9h6M7 12.5h10"/>',
  puzzle: '<path d="M10 4a2.5 2.5 0 0 1 5 0v1h4a1 1 0 0 1 1 1v4h-1a2.5 2.5 0 0 0 0 5h1v4a1 1 0 0 1-1 1h-4v-1a2.5 2.5 0 0 0-5 0v1H6a1 1 0 0 1-1-1v-4h1a2.5 2.5 0 0 0 0-5H5V6a1 1 0 0 1 1-1h4z"/>',
  check: '<path d="M4.5 12.5 10 18 19.5 6.5"/>',
};
function icon(name) {
  return `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}
// Wave 7: optional-module state, delivered by GET /settings (the server
// expands it to booleans). Interface modules remove their controls when
// off; server modules are refused by the API as well.
function feat(id) {
  return !state.settings || !state.settings.features || state.settings.features[id] !== false;
}
function applyFeatures() {
  const voiceBtn = $('voice-btn'); if (voiceBtn) voiceBtn.style.display = feat('voice_ordering') ? '' : 'none';
  const langBtn = $('lang-toggle'); if (langBtn) langBtn.style.display = feat('spanish_toggle') ? '' : 'none';
  if (!feat('spanish_toggle') && state.lang !== 'en') { state.lang = 'en'; storeSet('rd-lang', 'en'); applyLang(); }
  const stationLabel = $('kds-station-label'); if (stationLabel) stationLabel.style.display = feat('station_routing') ? '' : 'none';
  const typeSel = $('order-type');
  if (typeSel) { const opt = typeSel.querySelector('option[value="in_room"]'); if (opt) opt.hidden = !feat('in_room_delivery'); if (!feat('in_room_delivery')) typeSel.value = 'dine_in'; }
  const selfMode = $('self-mode');
  if (selfMode) { const opt = selfMode.querySelector('option[value="in_room"]'); if (opt) opt.hidden = !feat('in_room_delivery'); if (!feat('in_room_delivery')) selfMode.value = 'kiosk'; }
  const selfOff = $('self-disabled');
  if (selfOff) {
    const off = !feat('self_order_kiosk');
    selfOff.hidden = !off;
    for (const id of ['self-search', 'self-results', 'self-builder']) { const el = $(id); if (el) el.style.display = off ? 'none' : ''; }
    const row = document.querySelector('#view-self .row'); if (row) row.style.display = off ? 'none' : '';
    const note = document.querySelector('#view-self [data-i18n="self_note"]'); if (note) note.style.display = off ? 'none' : '';
  }
}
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
  if (d.diet_type && d.diet_type !== 'regular') out += ` <span class="badge diet">${esc(d.diet_type)}</span>`;
  if (d.texture && d.texture !== 'regular') out += ` <span class="badge diet">${esc(d.texture)}</span>`;
  if (d.alcohol_allowed === false) out += ' <span class="badge allergy">No alcohol</span>';
  return out;
}

// Wave 8: original stroke-art tiles per menu category (no imagery is
// hotlinked or copied; these are drawn for ResiDine).
const CAT_ART = {
  'entrée': '<path d="M4 17a8 6.5 0 0 1 16 0z"/><path d="M2.5 18.5h19"/><path d="M9 7.5c1-1.2 1-2.2 0-3.4M12.5 7c1-1.2 1-2.2 0-3.4M16 7.5c1-1.2 1-2.2 0-3.4"/>',
  starter: '<path d="M4 11h16a8 8 0 0 1-16 0z"/><path d="M7 7.5c1.5-1.8 3.5-2.5 5-1.5C13 4.6 15 4 16.5 5c-.3 1.8-1.7 3-3.5 3.2"/>',
  side: '<path d="M5 10l2.5 9h9L19 10"/><path d="M8.5 10l1-5M12.5 10V4.5M16.5 10l-1-5"/>',
  beverage: '<path d="M6 4h11l-1.2 16h-8.6z"/><path d="M6.8 9h9.6M14 4l2.5-1.8"/>',
  alcohol: '<path d="M6 3.5h12c0 4.5-2.4 7-6 7S6 8 6 3.5z"/><path d="M12 10.5V19M8.5 20.5h7M6.2 6.5h11.6"/>',
  dessert: '<path d="M5 20.5h14M6.5 20.5a5.5 5.5 0 0 1 11 0"/><path d="M12 15V12.5"/><circle cx="12" cy="10.5" r="1.6"/><path d="M12 8.9c.3-1.3 1.2-2 2.5-2.2-.2 1.3-1 2.1-2.5 2.2z"/>',
};
function miArt(category) {
  const cat = String(category || '').toLowerCase();
  const cls = CAT_ART[cat] ? `cat-${cat}` : 'cat-default';
  const art = CAT_ART[cat] || CAT_ART['entrée'];
  return `<span class="mi-art ${cls}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${art}</svg></span>`;
}
function menuItemCard(i, attrs) {
  return `<button class="menu-item ${i.is_86d || !i.available ? 'is86' : ''}" ${attrs} ${i.is_86d || !i.available ? 'disabled' : ''}>${miArt(i.category)}<span class="mi-body"><span class="mi-name">${esc(i.name)}</span><small>${esc(i.category)}${i.allergen_tags.length ? ` · contains: ${esc(i.allergen_tags.join(', '))}` : ''}${i.is_86d ? ' · 86 (sold out)' : ''}</small></span><span class="mi-price">${money(i.price_cents)}</span></button>`;
}

// Wave 8: resident profile cards — search results read like people
// profiles (initial avatar, apartment, warning-color dietary badges,
// "the usual" visible), not table rows.
function avatarHtml(r) {
  const name = `${r.first_name || ''} ${r.last_name || ''}`;
  return `<span class="avatar" style="background:${ResiView.avatarColor(name)}" aria-hidden="true">${esc(ResiView.initials(r.first_name, r.last_name))}</span>`;
}
function usualLine(r) {
  const favs = (r && r.favorites) || [];
  if (!favs.length) return '';
  const names = favs.map((f) => {
    const item = (state.menuAll || []).find((m) => m.id === f.menu_item_id);
    return item ? item.name : null;
  }).filter(Boolean);
  const label = names.length ? names.join(' · ') : `${favs.length} favorite(s) saved`;
  return `<div class="pc-usual">★ <strong>The usual:</strong> ${esc(label)}</div>`;
}
async function ensureMenuAll() {
  if (!state.menuAll) state.menuAll = await api('/menu').catch(() => []);
  return state.menuAll;
}
function residentCard(r, actionsHtml) {
  return `<div class="profile-card rise">${avatarHtml(r)}<div class="pc-main">
    <div class="pc-name">${esc(r.first_name)} ${esc(r.last_name)} <span class="apt">Apt ${esc(r.apartment_number)}</span>${r.has_photo ? ' <span class="badge">📷 Photo on file</span>' : ''}${celebrationBadges(r)}${dietaryBadges(r)}</div>
    ${r.plan ? `<div class="pc-sub">Meal plan: ${esc(r.plan.plan_name)} — balance ${esc(r.plan.balance_display)}</div>` : ''}
    ${r.preference_notes ? `<div class="pc-sub">Prefers: ${esc(r.preference_notes)}</div>` : ''}
    ${r.care_notes ? `<div class="pc-sub">${esc(r.care_notes)}</div>` : ''}
    ${usualLine(r)}
    </div><div class="pc-actions">${actionsHtml || ''}</div></div>`;
}

// ---------------- Boot / auth ----------------
async function boot() {
  // Wave 13 diagnostic beacon (stage 2 of 2): complete the build stamp
  // the inline script in index.html started. Reaching this line proves
  // app.js loaded and executed; see the stamp legend in index.html.
  const stampEl = $('build-stamp');
  if (stampEl) stampEl.textContent += ' · app code OK';
  // Wave 11: settings and session are independent — fetch them in
  // parallel instead of one after the other, and let each land when
  // it lands. Outcomes are unchanged: settings failure is retried
  // after login; a missing session shows the sign-in screen.
  const [settingsRes, meRes] = await Promise.allSettled([api('/settings'), api('/me')]);
  if (settingsRes.status === 'fulfilled') {
    state.settings = settingsRes.value;
    if (state.settings.demo_data) $('demo-banner').hidden = false;
  }
  if (meRes.status === 'fulfilled') {
    state.me = meRes.value;
    showApp();
  } else { showLogin(); checkSetup(); }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
function showLogin() {
  $('view-login').hidden = false; $('view-server').hidden = true; $('view-kitchen').hidden = true; $('view-manager').hidden = true; $('view-self').hidden = true; $('view-account').hidden = true;
  $('signout').hidden = true; $('account-btn').hidden = true; $('demo-badge').hidden = true; $('who').textContent = '';
  state.challengeToken = null;
  $('totp-box').hidden = true; $('login-box').hidden = false;
}
function showApp() {
  $('view-login').hidden = true; $('signout').hidden = false;
  $('who').textContent = `${state.me.full_name} · ${state.me.role}`;
  const role = state.me.role;
  // Wave 15: the demo visitor explores the same screens read-only
  // (the server refuses every change it tries). Its nav is trimmed
  // to the exploration surface and it carries a read-only badge.
  const isDemo = role === 'demo';
  $('demo-badge').hidden = !isDemo;
  $('account-btn').hidden = isDemo;
  $('view-account').hidden = true;
  $('view-server').hidden = !(role === 'server' || role === 'manager' || isDemo);
  $('view-kitchen').hidden = !(role === 'kitchen' || role === 'manager' || isDemo);
  $('view-manager').hidden = !(role === 'manager' || isDemo);
  $('view-self').hidden = role !== 'kiosk';
  document.querySelectorAll('#view-server .tab').forEach((t) => { t.hidden = isDemo && ['party', 'preorders', 'handover'].includes(t.dataset.tab); });
  document.querySelectorAll('#view-manager .tab').forEach((t) => { t.hidden = isDemo && ['staff', 'cycles', 'plans', 'preorders', 'features', 'settings'].includes(t.dataset.mtab); });
  const kds86 = $('kds-86');
  if (kds86 && kds86.closest('.card')) kds86.closest('.card').hidden = isDemo;
  applyFeatures();
  if (role === 'server' || role === 'manager' || isDemo) { loadServerHome(); loadTables(); }
  if (role === 'kitchen' || role === 'manager' || isDemo) loadKitchen();
  if (role === 'manager' || isDemo) loadManagerHome();
}
function afterSignIn() {
  // Wave 11: the first screens do not wait for settings. Show the
  // app as soon as sign-in lands; settings (demo banner, feature
  // switches) fetch alongside and apply when they arrive.
  showApp();
  api('/settings').then((s) => {
    state.settings = s;
    if (s.demo_data) $('demo-banner').hidden = false;
    applyFeatures();
  }).catch(() => { /* feature defaults stay on; settings retry on next load */ });
}
$('login-btn').addEventListener('click', async () => {
  const btn = $('login-btn');
  $('login-error').textContent = '';
  setBusy(btn, true, state.lang === 'es' ? 'Iniciando sesión…' : 'Signing in…');
  try {
    const res = await api('/login', { method: 'POST', body: { login_name: $('login-name').value.trim(), password: $('login-pass').value } });
    // Wave 15: with two-factor sign-in on, a correct password is
    // only half the sign-in. The API answers with a challenge
    // instead of a session; the code step below completes it.
    if (res && res.two_factor_required) {
      state.challengeToken = res.challenge_token;
      $('login-box').hidden = true;
      $('totp-box').hidden = false;
      $('totp-code').value = '';
      $('totp-error').textContent = '';
      $('totp-code').focus();
      return;
    }
    state.me = res;
    afterSignIn();
  } catch (e) { $('login-error').textContent = e.message; }
  finally { setBusy(btn, false); }
});
$('totp-btn').addEventListener('click', async () => {
  const btn = $('totp-btn');
  $('totp-error').textContent = '';
  setBusy(btn, true, 'Verifying…');
  try {
    state.me = await api('/login/totp', { method: 'POST', body: { challenge_token: state.challengeToken, code: $('totp-code').value.trim() } });
    state.challengeToken = null;
    $('totp-box').hidden = true;
    $('login-box').hidden = false;
    afterSignIn();
  } catch (e) { $('totp-error').textContent = e.message; }
  finally { setBusy(btn, false); }
});
$('totp-back-btn').addEventListener('click', () => {
  state.challengeToken = null;
  $('totp-box').hidden = true;
  $('login-box').hidden = false;
});
$('account-btn').addEventListener('click', () => {
  for (const v of ['view-server', 'view-kitchen', 'view-manager', 'view-self']) $(v).hidden = true;
  $('view-account').hidden = false;
  loadMyAccount();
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
    await api('/setup', { method: 'POST', body: { full_name: $('setup-name').value.trim(), login_name: $('setup-login').value.trim(), email: $('setup-email').value.trim(), password: pw } });
    $('setup-box').hidden = true;
    $('login-box').hidden = false;
    $('login-name').value = $('setup-login').value.trim();
    const note = $('login-note');
    note.hidden = false;
    note.textContent = 'Your manager account is created. Sign in with the login name and password you just chose.';
    $('login-pass').focus();
  } catch (e) { $('setup-error').textContent = e.message; }
});

// Forgot password (Wave 10): two steps against the public reset routes.
// The API always answers the request step generically, so this screen
// shows the same note whether or not a code was actually sent — it
// never reveals whether a login name or email exists.
// Wave 15: the reset flow shows which step you are on, and the
// code step offers a resend with a one-minute countdown (the API
// rate-limits requests anyway; the countdown keeps the screen
// honest about the wait instead of letting taps pile up).
function resetToStep(n) {
  $('reset-step1').hidden = n !== 1;
  $('reset-step2').hidden = n !== 2;
  document.querySelectorAll('#reset-steps li').forEach((li) => li.classList.toggle('on', Number(li.dataset.rstep) === n));
}
function startResendCountdown() {
  const btn = $('reset-resend-btn');
  const note = $('reset-resend-note');
  if (state.resetTimer) clearInterval(state.resetTimer);
  let left = 60;
  btn.disabled = true;
  note.textContent = `You can send a new code in ${left}s.`;
  state.resetTimer = setInterval(() => {
    left -= 1;
    if (left <= 0) {
      clearInterval(state.resetTimer);
      state.resetTimer = null;
      btn.disabled = false;
      note.textContent = '';
    } else {
      note.textContent = `You can send a new code in ${left}s.`;
    }
  }, 1000);
}
$('forgot-btn').addEventListener('click', () => {
  $('login-box').hidden = true;
  $('reset-box').hidden = false;
  resetToStep(1);
  $('reset-login').value = $('login-name').value.trim();
  $('reset-login').focus();
});
$('reset-back-btn').addEventListener('click', () => {
  if (state.resetTimer) { clearInterval(state.resetTimer); state.resetTimer = null; }
  $('reset-box').hidden = true;
  $('login-box').hidden = false;
});
$('reset-send-btn').addEventListener('click', async () => {
  try {
    const res = await api('/password-reset/request', { method: 'POST', body: { login_name: $('reset-login').value.trim() } });
    const note = $('reset-note1');
    note.hidden = false;
    note.textContent = res.message || 'If an account matches, a code has been sent.';
    resetToStep(2);
    $('reset-error').textContent = '';
    startResendCountdown();
    $('reset-code').focus();
  } catch (e) {
    const note = $('reset-note1');
    note.hidden = false;
    note.textContent = e.message;
  }
});
$('reset-resend-btn').addEventListener('click', async () => {
  try {
    const res = await api('/password-reset/request', { method: 'POST', body: { login_name: $('reset-login').value.trim() } });
    $('reset-resend-note').textContent = res.message || 'A new code is on its way — the old one no longer works.';
    $('reset-error').textContent = '';
    startResendCountdown();
  } catch (e) { $('reset-error').textContent = e.message; }
});
$('reset-confirm-btn').addEventListener('click', async () => {
  $('reset-error').textContent = '';
  const pw = $('reset-pass').value;
  if (pw !== $('reset-pass2').value) {
    $('reset-error').textContent = 'The two passwords do not match. Type the same password in both boxes.';
    return;
  }
  try {
    const res = await api('/password-reset/confirm', { method: 'POST', body: { login_name: $('reset-login').value.trim(), code: $('reset-code').value.trim(), new_password: pw } });
    if (state.resetTimer) { clearInterval(state.resetTimer); state.resetTimer = null; }
    $('reset-box').hidden = true;
    $('login-box').hidden = false;
    $('login-name').value = $('reset-login').value.trim();
    const note = $('login-note');
    note.hidden = false;
    note.textContent = res.message || 'Your password has been reset. Sign in with the new password.';
    $('login-pass').focus();
  } catch (e) { $('reset-error').textContent = e.message; }
});

// ---------------- My account (Wave 15) ----------------
async function loadMyAccount() {
  try {
    const a = await api('/my-account');
    state.account = a;
    $('account-profile').textContent = `${a.full_name} · login ${a.login_name} · ${a.role}${a.is_owner ? ' · Owner account (protected)' : ''}`;
    $('account-email').value = a.email || '';
    // The owner account's password change needs a second factor;
    // the API says which one applies (authenticator, emailed code,
    // or none-ready, in which case the button stays disabled and
    // the warning box explains what to do first).
    $('account-factor-totp').hidden = !(a.is_owner && a.owner_second_factor === 'totp');
    $('account-factor-email').hidden = !(a.is_owner && a.owner_second_factor === 'email');
    $('account-factor-none').hidden = !(a.is_owner && a.owner_second_factor === 'none');
    $('account-pw-btn').disabled = Boolean(a.is_owner && a.owner_second_factor === 'none');
    const scOff = !a.security_center_enabled;
    $('account-totp-state').textContent = scOff
      ? 'The security center is turned off for this facility (Features & Plugins), so two-factor sign-in cannot be set up or used right now.'
      : (a.totp_enabled ? '' : 'Two-factor sign-in is off for your account.');
    $('account-totp-off-box').hidden = scOff || a.totp_enabled || state.enrolling;
    $('account-totp-enroll-box').hidden = !state.enrolling;
    $('account-totp-on-box').hidden = !a.totp_enabled;
    $('account-totp-codes-left').textContent = a.totp_enabled ? `${a.recovery_codes_remaining} recovery code${a.recovery_codes_remaining === 1 ? '' : 's'} left unused.` : '';
    $('account-sessions').innerHTML = a.sessions.length
      ? a.sessions.map((s) => `<div class="result-row"><div>${s.current ? '<strong>This session (this device)</strong>' : 'Another session'}<br><span class="muted">Signed in ${esc(new Date(s.created_at).toLocaleString())} · last active ${esc(new Date(s.last_seen_at).toLocaleString())}</span></div></div>`).join('')
      : '<p class="muted">No sessions on file.</p>';
  } catch (e) { $('account-profile').textContent = e.message; }
}
$('account-email-btn').addEventListener('click', async () => {
  const msg = $('account-email-msg');
  try {
    const r = await api('/my-account/email', { method: 'POST', body: { email: $('account-email').value.trim() } });
    if (state.me) state.me.email = r.email;
    msg.textContent = r.email ? 'Email saved. Password reset codes will go to this address.' : 'Email cleared. Password reset by email is now unavailable for your account.';
  } catch (e) { msg.textContent = e.message; }
});
$('account-send-code-btn').addEventListener('click', async () => {
  const note = $('account-code-note');
  try {
    const r = await api('/my-account/password/code-request', { method: 'POST' });
    note.textContent = r.message || '';
    if (r.sent) {
      const btn = $('account-send-code-btn');
      btn.disabled = true;
      let left = 60;
      if (state.codeTimer) clearInterval(state.codeTimer);
      state.codeTimer = setInterval(() => {
        left -= 1;
        if (left <= 0) { clearInterval(state.codeTimer); state.codeTimer = null; btn.disabled = false; }
      }, 1000);
    }
  } catch (e) { note.textContent = e.message; }
});
$('account-pw-btn').addEventListener('click', async () => {
  const msg = $('account-pw-msg');
  const a = state.account || {};
  const body = { current_password: $('account-pw-current').value, new_password: $('account-pw-new').value };
  if (a.is_owner && a.owner_second_factor === 'totp') body.second_factor = $('account-code-totp').value.trim();
  if (a.is_owner && a.owner_second_factor === 'email') body.second_factor = $('account-code-email').value.trim();
  try {
    await api('/my-account/password', { method: 'POST', body });
    $('account-pw-current').value = '';
    $('account-pw-new').value = '';
    msg.textContent = 'Password changed. Your other sessions were signed out; this one stays signed in.';
  } catch (e) { msg.textContent = e.message; }
});
$('account-totp-enroll-btn').addEventListener('click', async () => {
  try {
    const r = await api('/my-account/totp/enroll', { method: 'POST' });
    state.enrolling = true;
    $('account-totp-secret').textContent = r.secret;
    $('account-totp-url').textContent = r.otpauth_url;
    $('account-totp-codes').textContent = r.recovery_codes.join('    ');
    $('account-totp-off-box').hidden = true;
    $('account-totp-enroll-box').hidden = false;
    $('account-totp-err').textContent = '';
  } catch (e) { $('account-totp-state').textContent = e.message; }
});
$('account-totp-activate-btn').addEventListener('click', async () => {
  try {
    await api('/my-account/totp/activate', { method: 'POST', body: { code: $('account-totp-code').value.trim() } });
    state.enrolling = false;
    $('account-totp-code').value = '';
    loadMyAccount();
  } catch (e) { $('account-totp-err').textContent = e.message; }
});
$('account-totp-disable-btn').addEventListener('click', async () => {
  try {
    await api('/my-account/totp/disable', { method: 'POST', body: { current_password: $('account-totp-disable-pass').value } });
    $('account-totp-disable-pass').value = '';
    $('account-totp-disable-err').textContent = '';
    loadMyAccount();
  } catch (e) { $('account-totp-disable-err').textContent = e.message; }
});
$('account-revoke-btn').addEventListener('click', async () => {
  const msg = $('account-sessions-msg');
  try {
    const r = await api('/my-account/sessions/revoke-others', { method: 'POST' });
    msg.textContent = r.revoked ? `Signed out ${r.revoked} other session${r.revoked === 1 ? '' : 's'}.` : 'There were no other sessions to sign out.';
    loadMyAccount();
  } catch (e) { msg.textContent = e.message; }
});

// Wave 15: show/hide toggles and the plain-language strength meter
// on the static password fields (sign-in, setup, reset, My Account).
// The meter is guidance only — the rule itself is the manager-set
// minimum length, and the server enforces it; the wording never
// promises more than length and variety can tell.
function passwordStrength(v) {
  const min = (state.settings && state.settings.password_min_length) || 8;
  if (!v) return null;
  if (v.length < min) return { label: `Too short — at least ${min} characters.`, pct: 15, cls: 'weak' };
  let score = 1;
  if (v.length >= min + 4) score += 1;
  if (/[a-z]/.test(v) && /[A-Z]/.test(v)) score += 1;
  if (/\d/.test(v)) score += 1;
  if (/[^A-Za-z0-9]/.test(v)) score += 1;
  if (score <= 2) return { label: 'Okay — it meets the rule. Longer is stronger.', pct: 45, cls: 'okay' };
  if (score === 3) return { label: 'Good password.', pct: 70, cls: 'good' };
  return { label: 'Strong password.', pct: 100, cls: 'strong' };
}
function bindPasswordTools() {
  document.querySelectorAll('[data-pw-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = $(btn.dataset.pwToggle);
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Hide' : 'Show';
    });
  });
  document.querySelectorAll('[data-pw-meter]').forEach((box) => {
    const input = $(box.dataset.pwMeter);
    if (!input) return;
    input.addEventListener('input', () => {
      const s = passwordStrength(input.value);
      box.hidden = !s;
      if (!s) return;
      const fill = box.querySelector('.pw-meter-fill');
      fill.style.width = `${s.pct}%`;
      fill.className = `pw-meter-fill ${s.cls}`;
      box.querySelector('.pw-meter-text').textContent = s.label;
    });
  });
}
bindPasswordTools();

// ---------------- Tabs ----------------
document.querySelectorAll('#view-server .tab').forEach((t) => t.addEventListener('click', () => {
  document.querySelectorAll('#view-server .tab').forEach((x) => x.classList.toggle('active', x === t));
  for (const name of ['home', 'party', 'lookup', 'preorders', 'handover']) $(`tab-${name}`).hidden = name !== t.dataset.tab;
  if (t.dataset.tab === 'preorders') loadPreorderList();
  if (t.dataset.tab === 'handover') loadHandover();
}));
document.querySelectorAll('#view-manager .tab').forEach((t) => t.addEventListener('click', () => {
  document.querySelectorAll('#view-manager .tab').forEach((x) => x.classList.toggle('active', x === t));
  for (const name of ['home', 'residents', 'menu', 'cycles', 'staff', 'plans', 'preorders', 'reports', 'features', 'settings']) $(`mtab-${name}`).hidden = name !== t.dataset.mtab;
  if (t.dataset.mtab === 'home') loadManagerHome();
  if (t.dataset.mtab === 'residents') loadManagerResidents();
  if (t.dataset.mtab === 'menu') loadManagerMenu();
  if (t.dataset.mtab === 'cycles') loadCycles();
  if (t.dataset.mtab === 'staff') loadManagerStaff();
  if (t.dataset.mtab === 'plans') loadPlans();
  if (t.dataset.mtab === 'preorders') loadManagerPreorders();
  if (t.dataset.mtab === 'reports') loadReports();
  if (t.dataset.mtab === 'features') loadFeatures();
  if (t.dataset.mtab === 'settings') loadSettingsTab();
}));
$('lang-toggle').addEventListener('click', () => {
  state.lang = state.lang === 'en' ? 'es' : 'en';
  storeSet('rd-lang', state.lang);
  applyLang();
});
$('text-toggle').addEventListener('click', () => {
  state.largeText = !state.largeText;
  storeSet('rd-large-text', state.largeText ? '1' : '0');
  applyLargeText();
});

// ---------------- Server: home ----------------
async function loadServerHome() {
  // Wave 11: the kitchen-load line and my-orders list are independent
  // — fetch them in parallel and render each as soon as its own data
  // lands, instead of chaining them one after another.
  const loadP = api('/kitchen/load').then((load) => {
    $('load-box').textContent = `Open tickets: ${load.open_tickets} (sent ${load.by_status.sent}, preparing ${load.by_status.preparing}, ready ${load.by_status.ready})` +
      (load.avg_prep_minutes_today != null ? ` · Average prep today: ${load.avg_prep_minutes_today} min` : ' · No completed tickets yet today.');
  }).catch(() => { $('load-box').textContent = 'Kitchen load unavailable.'; });
  const orders = await api('/orders?scope=mine').catch(() => []);
  state.myOrders = orders;
  $('my-orders').innerHTML = orders.length ? orders.slice().reverse().map(orderCard).join('') : ResiView.emptyState('🧾', 'No orders yet today', 'Tap a free table on the floor above — or start from the New table tab — and the orders you send will appear here with their live status.', '');
  bindOrderCardActions($('my-orders'));
  loadFloor();
  await loadP;
}
function bindOrderCardActions(root) {
  if (!root) return;
  root.querySelectorAll('[data-serve]').forEach((b) => b.addEventListener('click', () => advanceStatus(b.dataset.serve, 'served')));
  root.querySelectorAll('[data-deliver]').forEach((b) => b.addEventListener('click', () => advanceStatus(b.dataset.deliver, b.dataset.to)));
  root.querySelectorAll('[data-checks]').forEach((b) => b.addEventListener('click', () => toggleChecks(b.dataset.checks)));
  root.querySelectorAll('[data-rate]').forEach((b) => b.addEventListener('click', async () => {
    const [orderId, rating] = b.dataset.rate.split(':');
    const input = root.querySelector(`[data-fb-comment="${orderId}"]`);
    try {
      await api(`/orders/${orderId}/feedback`, { method: 'POST', body: { rating: Number(rating), comment: input ? input.value : '' } });
      loadServerHome();
    } catch (e) { alert(e.message); }
  }));
}

// ---------------- Dining-room floor view (Wave 8) ----------------
// The centerpiece of the server home: every table in the room as a
// live card — state color, seats, server, age — derived from the
// tables list plus the light floor feed (GET /orders?scope=floor).
// Tapping a free table starts a party on it; tapping an occupied one
// opens its order below the grid.
async function loadFloor() {
  const box = $('floor-box');
  if (!box) return;
  if (!box.querySelector('.floor-table')) box.innerHTML = skeletonRows(2);
  const [tables, orders] = await Promise.all([
    api('/tables').catch(() => []),
    api('/orders?scope=floor').catch(() => []),
  ]);
  state.floorStates = ResiView.floorStates(tables, orders, { myPartyTableId: state.party ? state.party.table_id : null });
  $('floor-legend').innerHTML = Object.entries(ResiView.FLOOR_STATES)
    .filter(([k]) => ['free', 'ordering', 'sent', 'preparing', 'ready', 'served'].includes(k))
    .map(([, m]) => `<span><span class="floor-dot" style="background:${m.color}"></span>${m.label}</span>`).join('');
  box.innerHTML = state.floorStates.length
    ? (state.floorView === 'list' ? ResiView.floorListHtml(state.floorStates, esc) : ResiView.floorGridHtml(state.floorStates, esc))
    : ResiView.emptyState('🪑', 'No tables in the dining room yet', 'Tables are the floor plan servers work from. A manager adds them under Settings — then every table shows here with its live state.', '');
  box.querySelectorAll('[data-floor-table]').forEach((b) => b.addEventListener('click', () => floorTableTap(b.dataset.floorTable)));
}
function floorTableTap(tableId) {
  const s = state.floorStates.find((x) => x.table.id === tableId);
  if (!s) return;
  const detail = $('floor-detail');
  if (s.state === 'free' || s.state === 'ordering') {
    detail.innerHTML = '';
    const sel = $('party-table');
    if (sel) sel.value = tableId;
    document.querySelector('[data-tab="party"]').click();
    if (s.state === 'free') $('seat-search').focus();
    return;
  }
  const mine = state.myOrders.find((o) => o.id === s.order.id);
  if (mine) {
    detail.innerHTML = orderCard(mine);
    bindOrderCardActions(detail);
  } else {
    detail.innerHTML = `<div class="ticket rise"><strong>${esc(s.table.label)}</strong> · ${esc(s.order.meal_period || '')} · <span class="status">${esc(s.order.status)}</span> · <span class="age">${s.ageMin} min</span><br>` +
      `${s.order.seats} seat(s) · ${s.order.items_count} item(s) · Server ${esc(s.order.server_name || '')}. This table is being served by ${esc(s.order.server_name || 'another server')}.</div>`;
  }
  detail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
$('floor-view-grid').addEventListener('click', () => { state.floorView = 'floor'; $('floor-view-grid').classList.add('active'); $('floor-view-list').classList.remove('active'); loadFloor(); });
$('floor-view-list').addEventListener('click', () => { state.floorView = 'list'; $('floor-view-list').classList.add('active'); $('floor-view-grid').classList.remove('active'); loadFloor(); });
setInterval(() => {
  if (state.me && !$('view-server').hidden && !$('tab-home').hidden) loadFloor();
}, 30000);
// Wave 9: one-tap meal ratings (1–5 as faces). Offered only on
// completed orders (served / delivered) — the API refuses feedback
// on anything else — and only while the feedback module is on.
const RATING_FACES = ['😞', '😕', '😐', '🙂', '😊'];
function feedbackHtml(o) {
  if (o.feedback) {
    return `<div class="fb-done">Meal rated ${'★'.repeat(o.feedback.rating)}${'☆'.repeat(5 - o.feedback.rating)}${o.feedback.comment ? ` — “${esc(o.feedback.comment)}”` : ''}</div>`;
  }
  if ((o.status === 'served' || o.status === 'delivered') && feat('resident_feedback')) {
    return `<div class="fb-row"><span class="fb-q">How was this meal?</span>` +
      RATING_FACES.map((f, i) => `<button class="fb-face" data-rate="${o.id}:${i + 1}" title="${i + 1} of 5" aria-label="Rate ${i + 1} of 5">${f}</button>`).join('') +
      `<input class="fb-comment" data-fb-comment="${o.id}" placeholder="Optional comment" aria-label="Optional comment"></div>`;
  }
  return '';
}
function orderCard(o) {
  const mins = Math.max(0, Math.round((Date.now() - new Date(o.sent_at)) / 60000));
  const items = o.items.map((i) => `Seat ${i.seat_number} (${esc(i.resident_name || i.guest_label || 'Guest')}): ${i.quantity}× ${esc(i.item_name)}${i.course > 1 ? ` · course ${i.course}${i.course_status === 'held' ? ' (HELD)' : ''}` : ''}${i.modifiers ? ` — ${esc(i.modifiers)}` : ''}${i.special_instructions ? ` — “${esc(i.special_instructions)}”` : ''}`).join('<br>');
  let actions = '';
  if (o.status === 'ready' && o.order_type !== 'in_room') actions = `<button class="btn primary small" data-serve="${o.id}">Mark served</button> `;
  if (o.status === 'ready' && o.order_type === 'in_room') actions = `<button class="btn primary small" data-deliver="${o.id}" data-to="out_for_delivery">Out for delivery</button> `;
  if (o.status === 'out_for_delivery') actions = `<button class="btn primary small" data-deliver="${o.id}" data-to="delivered">Mark delivered</button> `;
  return `<div class="ticket ${o.age_band}"><strong>${esc(o.table_label || 'Table')}</strong> · ${esc(o.meal_period || '')}${o.order_type === 'in_room' ? ' · <span class="badge">In-room tray</span>' : ''} · <span class="status">${esc(o.status)}</span> · <span class="age">${mins} min</span><br>${items}<br>${actions}` +
    `<button class="btn small" data-checks="${o.id}">Split checks</button><div id="checks-${o.id}"></div>${feedbackHtml(o)}</div>`;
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
    await ensureMenuAll();
    $('lookup-results').innerHTML = rows.length ? rows.map((r) =>
      residentCard(r, `<button class="btn small primary" data-start-table="${r.id}" data-name="${esc(r.first_name)} ${esc(r.last_name)}">Start a table</button>`)).join('')
      : ResiView.emptyState('🔎', 'No residents match that search', 'Try a first name, a last name, or an apartment number. If the person is new, a manager adds them under Residents first.', '');
    document.querySelectorAll('[data-start-table]').forEach((b) => b.addEventListener('click', () => {
      if (!state.seats.some((s) => s.resident_id === b.dataset.startTable)) {
        state.seats.push({ resident_id: b.dataset.startTable, label: b.dataset.name });
      }
      renderSeats();
      document.querySelector('[data-tab="party"]').click();
    }));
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
    await ensureMenuAll();
    $('seat-results').innerHTML = rows.map((r) =>
      residentCard(r, `<button class="btn small primary" data-add-seat="${r.id}" data-name="${esc(r.first_name)} ${esc(r.last_name)}">Add seat</button>`)).join('');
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
    const dsum = $('dietary-summary');
    dsum.textContent = flags.length ? `⚠ Dietary flags at this table — check every order against these:\n${flags.join('\n')}` : '✓ No dietary flags at this table.';
    dsum.className = `dietary-banner ${flags.length ? 'has-flags' : 'clear'}`;
    $('order-seat').innerHTML = state.party.seats.map((s) =>
      `<option value="${s.id}">Seat ${s.seat_number} — ${esc(s.resident ? `${s.resident.first_name} ${s.resident.last_name}` : `${s.guest_label} (Guest)`)}${s.resident && s.resident.plan ? ` · plan balance ${esc(s.resident.plan.balance_display)}` : ''}</option>`).join('');
    buildCatRail();
    await loadMenuGrid();
    renderReview();
    renderSeatRail();
    $('order-card').scrollIntoView({ behavior: 'smooth' });
  } catch (e) { $('party-error').textContent = e.message; }
});

// ---------------- Server: order entry ----------------
async function loadMenuGrid() {
  const period = state.party.meal_period;
  state.menu = await api(`/menu?meal_period=${encodeURIComponent(period)}`).catch(() => []);
  renderMenuGrid();
}
const CATEGORIES = ['', 'entrée', 'starter', 'side', 'beverage', 'alcohol', 'dessert'];
function buildCatRail() {
  const rail = $('cat-rail');
  if (!rail) return;
  rail.innerHTML = CATEGORIES.map((c) =>
    `<button class="cat-btn ${($('order-category').value || '') === c ? 'active' : ''}" data-cat="${esc(c)}">${c ? miArt(c) : '<span class="mi-art cat-default"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg></span>'}<span>${c ? esc(c) : 'All'}</span></button>`).join('');
  rail.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => {
    $('order-category').value = b.dataset.cat;
    rail.querySelectorAll('.cat-btn').forEach((x) => x.classList.toggle('active', x === b));
    renderMenuGrid();
  }));
}
function renderMenuGrid() {
  const cat = $('order-category').value;
  const items = state.menu.filter((i) => !cat || i.category === cat);
  $('menu-grid').innerHTML = items.length ? items.map((i) => menuItemCard(i, `data-item="${i.id}"`)).join('')
    : '<p class="muted">No items in this category for this meal.</p>';
  document.querySelectorAll('[data-item]').forEach((b) => b.addEventListener('click', () => {
    const item = state.menu.find((m) => m.id === b.dataset.item);
    state.cart.push({ seat_id: $('order-seat').value, menu_item_id: item.id, item_name: item.name, quantity: 1, modifiers: '', special_instructions: '', course: Number($('order-course').value) || 1 });
    renderReview();
    renderSeatRail();
  }));
}
$('order-category').addEventListener('change', renderMenuGrid);
// Wave 8: per-seat rail — tap a seat to order for them; the count badge
// is that seat's running item count, and a red ⚠ marks a seat whose
// resident has dietary flags the server must keep in view.
function renderSeatRail() {
  const rail = $('seat-rail');
  if (!rail || !state.party) return;
  const activeId = $('order-seat').value;
  rail.innerHTML = state.party.seats.map((s) => {
    const count = state.cart.filter((c) => c.seat_id === s.id).reduce((a, c) => a + (c.quantity || 1), 0);
    const name = s.resident ? `${s.resident.first_name} ${s.resident.last_name}` : `${s.guest_label} (Guest)`;
    const d = s.resident && s.resident.dietary;
    const warn = d && ((d.allergies && d.allergies.length) || (d.diet_type && d.diet_type !== 'regular') || (d.texture && d.texture !== 'regular') || d.alcohol_allowed === false);
    return `<button class="seat-btn ${s.id === activeId ? 'active' : ''}" data-seat-pick="${s.id}"><span class="sb-name">Seat ${s.seat_number} — ${esc(name)}${warn ? ' <span class="sb-warn" title="Dietary flags on file">⚠</span>' : ''}</span><span class="sb-count">${count}</span></button>`;
  }).join('');
  rail.querySelectorAll('[data-seat-pick]').forEach((b) => b.addEventListener('click', () => {
    $('order-seat').value = b.dataset.seatPick;
    renderSeatRail();
  }));
}
// Wave 8: live dietary warning banner. Mirrors the server rules so a
// conflict is unmissable *while the order is being built* — full-width,
// plain words, item by item. It never blocks or allows anything: the
// server-side hard stop at Send (with manager override) is unchanged.
function cartConflicts() {
  if (!state.party) return [];
  const out = [];
  for (const c of state.cart) {
    const seat = state.party.seats.find((s) => s.id === c.seat_id);
    const item = state.menu.find((m) => m.id === c.menu_item_id);
    if (!seat || !item) continue;
    const dietary = seat.resident_id ? (seat.resident && seat.resident.dietary) : null;
    const conflicts = ResiView.checkConflicts(dietary, item, state.settings || {});
    if (conflicts.length) out.push({ seat_number: seat.seat_number, who: seat.resident ? `${seat.resident.first_name} ${seat.resident.last_name}` : (seat.guest_label || 'Guest'), conflicts });
  }
  return out;
}
function renderConflictBanner() {
  const banner = $('conflict-banner');
  if (!banner) return;
  const blocked = cartConflicts();
  if (!blocked.length) { banner.hidden = true; banner.innerHTML = ''; return; }
  banner.hidden = false;
  banner.innerHTML = `<strong>⛔ Dietary conflict — read before sending</strong><ul>` +
    blocked.map((b) => b.conflicts.map((c) => `<li>Seat ${b.seat_number} (${esc(b.who)}): ${esc(c.detail)}</li>`).join('')).join('') +
    `</ul><span>Sending will stop and ask for a manager, exactly as it does today — or remove the item now.</span>`;
}
function renderReview() {
  const seatLabel = (id) => { const s = state.party.seats.find((x) => x.id === id); return s ? `Seat ${s.seat_number}` : 'Seat'; };
  $('order-review').innerHTML = state.cart.length ? state.cart.map((c, i) => {
    const item = state.menu.find((m) => m.id === c.menu_item_id);
    const price = item ? money((item.price_cents || 0) * (c.quantity || 1)) : '';
    return `<div class="ticket-line"><span class="tl-main"><span class="tl-seat">${seatLabel(c.seat_id)}</span> · ${esc(c.item_name)} ×${c.quantity}${c.course > 1 ? ` · course ${c.course} (held)` : ''}<br><span class="muted">${price}</span></span><span><button class="btn small" data-note="${i}">Note</button> <button class="btn small" data-del="${i}">Remove</button></span></div>`;
  }).join('')
    : '<p class="muted">Nothing added yet. Tap menu items to build the order.</p>';
  const totalCents = state.cart.reduce((a, c) => { const item = state.menu.find((m) => m.id === c.menu_item_id); return a + (item ? (item.price_cents || 0) * (c.quantity || 1) : 0); }, 0);
  $('ticket-total').innerHTML = state.cart.length ? `<div class="ticket-total"><span>Ticket total</span><span>${money(totalCents)}</span></div>` : '';
  renderConflictBanner();
  // Nutrition summary from facility-entered menu values only — and
  // only while the nutrition module is on (Features & Plugins).
  const totals = { calories: 0, sodium_mg: 0, sugar_g: 0, protein_g: 0 };
  let complete = state.cart.length > 0;
  for (const c of state.cart) {
    const item = state.menu.find((m) => m.id === c.menu_item_id);
    const n = (item && item.nutrition) || {};
    if (!Object.keys(n).length) complete = false;
    for (const k of Object.keys(totals)) totals[k] += (n[k] || 0) * (c.quantity || 1);
  }
  $('order-nutrition').textContent = state.cart.length && feat('nutrition_summaries')
    ? `Nutrition (facility-entered values): ${totals.calories} cal · sodium ${totals.sodium_mg} mg · sugar ${totals.sugar_g} g · protein ${totals.protein_g} g${complete ? '' : ' — some items have no values entered, so totals are partial.'}`
    : '';
  document.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => { state.cart.splice(Number(b.dataset.del), 1); renderReview(); renderSeatRail(); }));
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
  $('order-error').textContent = ''; renderReview(); renderSeatRail();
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
  $('order-error').textContent = ''; renderReview(); renderSeatRail();
});
async function sendOrder(override) {
  const payload = { party_id: state.party.id, order_type: $('order-type').value, items: state.cart.map((c) => ({ seat_id: c.seat_id, menu_item_id: c.menu_item_id, quantity: c.quantity, modifiers: c.modifiers, special_instructions: c.special_instructions, course: c.course || 1 })) };
  if (override) payload.override = override;
  return api('/orders', { method: 'POST', body: payload });
}
$('order-send').addEventListener('click', async () => {
  const btn = $('order-send');
  $('order-error').textContent = '';
  if (!state.cart.length) { $('order-error').textContent = 'Add at least one item before sending.'; return; }
  // Wave 11: the button shows the send is in flight until the server
  // confirms — an order still counts only on that confirmation.
  setBusy(btn, true, state.lang === 'es' ? 'Enviando…' : 'Sending…');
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
  } finally { setBusy(btn, false); }
});
$('override-cancel').addEventListener('click', () => { $('override-modal').hidden = true; });
$('override-confirm').addEventListener('click', async () => {
  const btn = $('override-confirm');
  setBusy(btn, true, 'Sending…');
  try {
    await sendOrder({ login_name: $('override-login').value.trim(), password: $('override-pass').value });
    $('override-modal').hidden = true;
    alert('Order sent with manager override (recorded in the audit log).');
    state.cart = []; state.party = null; state.seats = [];
    $('order-card').hidden = true; renderSeats();
    document.querySelector('[data-tab="home"]').click(); loadServerHome();
  } catch (e) { alert(e.message); }
  finally { setBusy(btn, false); }
});

// ---------------- Kitchen ----------------
async function loadKitchen() {
  if ($('view-kitchen').hidden) return;
  if (!$('kds-tickets').innerHTML) $('kds-tickets').innerHTML = skeletonRows(3);
  // Wave 11: the load line, the tickets, and the 86 board are
  // independent — start all three fetches now and render each as
  // its own data lands, instead of chaining them in sequence.
  const loadP = api('/kitchen/load').then((load) => {
    $('kds-load').textContent = `Open tickets: ${load.open_tickets} (sent ${load.by_status.sent}, preparing ${load.by_status.preparing}, ready ${load.by_status.ready})` +
      (load.avg_prep_minutes_today != null ? ` · Average prep today: ${load.avg_prep_minutes_today} min` : '');
  }).catch(() => { $('kds-load').textContent = 'Load unavailable.'; });
  const params = new URLSearchParams({ scope: 'kitchen' });
  if ($('kds-station').value) params.set('station', $('kds-station').value);
  if ($('kds-venue').value) params.set('venue', $('kds-venue').value);
  const menuP = api('/menu').catch(() => []);
  const tickets = await api(`/orders?${params.toString()}`).catch(() => []);
  state.kdsTickets = tickets;
  // Wave 8: dark control-room tickets with oversized age, grouped into
  // station lanes when no single station is chosen — each lane shows
  // only its own items, the way a real KDS splits the line. Action
  // buttons ride on the first lane a ticket appears in.
  const kdsTicket = (o, onlyStation, withActions) => {
    const mins = Math.max(0, Math.round((Date.now() - new Date(o.sent_at)) / 60000));
    const shown = onlyStation ? o.items.filter((i) => (i.station || 'kitchen') === onlyStation) : o.items;
    const items = shown.map((i) => {
      const allergy = i.resident_allergies && i.resident_allergies.length && i.allergen_tags.some((a) => i.resident_allergies.includes(a))
        ? ' <span class="badge allergy">⚠ ALLERGY ITEM</span>' : '';
      const station = !onlyStation && i.station && i.station !== 'kitchen' ? ` <span class="badge station st-${esc(i.station)}">${esc(i.station)}</span>` : '';
      return `Seat ${i.seat_number} (${esc(i.resident_name || i.guest_label || 'Guest')}): ${i.quantity}× ${esc(i.item_name)}${station}${i.course > 1 ? ` · course ${i.course}${i.course_status === 'held' ? ' <span class="badge allergy">HELD — do not fire yet</span>' : ''}` : ''}${allergy}${i.modifiers ? ` — ${esc(i.modifiers)}` : ''}${i.special_instructions ? ` — “${esc(i.special_instructions)}”` : ''}${i.dietary_override ? ' <span class="badge allergy">Manager override</span>' : ''}`;
    }).join('<br>');
    const heldCourses = [...new Set(o.items.filter((i) => i.course_status === 'held').map((i) => i.course))];
    const next = o.status === 'sent' ? 'preparing' : o.status === 'preparing' ? 'ready' : null;
    const actions = withActions ? (next ? `<button class="btn primary small" data-adv="${o.id}:${next}">Mark ${next}</button> ` : '') +
      heldCourses.map((c) => `<button class="btn small" data-fire="${o.id}:${c}">Fire course ${c}</button> `).join('') +
      (feat('printed_tickets') ? `<button class="btn small" data-print="${o.id}">${icon('print')} Print ticket</button> ` : '') +
      `<button class="btn small" data-cancel="${o.id}">Cancel</button>` : '';
    return `<div class="ticket ${o.age_band}"><div class="t-head"><span class="t-table">${esc(o.table_label || 'Table')}</span><span class="age">${mins} min</span><span class="status">${esc(o.status)}</span></div>` +
      `<div class="muted">Server ${esc(o.server_name || '')}${o.order_type === 'in_room' ? ' · <span class="badge">In-room tray</span>' : ''}</div><div class="t-items">${items}</div>${actions}</div>`;
  };
  if (!tickets.length) {
    $('kds-tickets').innerHTML = ResiView.emptyState('🍳', 'The kitchen is clear', 'No open tickets right now. The moment a server sends an order, its ticket lands here — oldest first, with allergen flags and course holds.', '');
  } else if ($('kds-station').value) {
    $('kds-tickets').innerHTML = tickets.map((o) => kdsTicket(o, null, true)).join('');
  } else {
    const stationOrder = ['kitchen', 'grill', 'salad', 'bar', 'dessert'];
    const lanes = stationOrder
      .map((st) => ({ st, list: tickets.filter((o) => o.items.some((i) => (i.station || 'kitchen') === st)) }))
      .filter((l) => l.list.length);
    const acted = new Set();
    $('kds-tickets').innerHTML = `<div class="kds-lanes">${lanes.map((l) =>
      `<section class="kds-lane"><div class="kds-lane-head st-${l.st}">${esc(l.st)}<span class="lane-count">${l.list.length}</span></div>` +
      l.list.map((o) => { const first = !acted.has(o.id); acted.add(o.id); return kdsTicket(o, l.st, first); }).join('') + '</section>').join('')}</div>`;
  }
  document.querySelectorAll('[data-adv]').forEach((b) => b.addEventListener('click', () => { const [id, to] = b.dataset.adv.split(':'); advanceStatus(id, to); }));
  document.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', () => advanceStatus(b.dataset.cancel, 'cancelled')));
  document.querySelectorAll('[data-fire]').forEach((b) => b.addEventListener('click', async () => {
    const [id, course] = b.dataset.fire.split(':');
    try { await api(`/orders/${id}/fire-course`, { method: 'POST', body: { course: Number(course) } }); loadKitchen(); }
    catch (e) { alert(e.message); }
  }));
  document.querySelectorAll('[data-print]').forEach((b) => b.addEventListener('click', () => printTicket(b.dataset.print)));
  const menu = await menuP;
  $('kds-86').innerHTML = menu.map((i) => `<button class="btn small kds-86btn ${i.is_86d ? 'danger' : ''}" data-86="${i.id}:${i.is_86d ? '0' : '1'}">${esc(i.name)} (${esc(i.meal_period)})${i.is_86d ? ' — 86’d' : ''}</button>`).join(' ');
  document.querySelectorAll('[data-86]').forEach((b) => b.addEventListener('click', async () => {
    const [id, val] = b.dataset['86'].split(':');
    await api(`/menu/${id}`, { method: 'PATCH', body: { is_86d: val === '1' } }).catch((e) => alert(e.message));
    loadKitchen();
  }));
  await loadP;
}
setInterval(() => { if (state.me && !$('view-kitchen').hidden) loadKitchen(); }, 15000);
$('kds-station').addEventListener('change', loadKitchen);
$('kds-venue').addEventListener('change', loadKitchen);
// Printed ticket fallback (upgraded in Wave 7): a print-styled copy of
// one ticket in a new window — allergen banner first, items grouped by
// station, course and seat on every line (the facility's choice — plan
// checklist, kitchen section).
function printTicket(orderId) {
  const o = state.kdsTickets.find((t) => t.id === orderId);
  if (!o) return;
  const w = window.open('', '_blank', 'width=460,height=680');
  if (!w) { alert('Pop-ups are blocked; allow them to print a ticket.'); return; }
  const isAllergyItem = (i) => i.resident_allergies && i.resident_allergies.length && i.allergen_tags.some((a) => i.resident_allergies.includes(a));
  const allergyItems = o.items.filter(isAllergyItem);
  const banner = allergyItems.length
    ? `<div class="allergen-banner">⚠ ALLERGEN ON THIS TICKET<br>${allergyItems.map((i) => `Seat ${i.seat_number} (${esc(i.resident_name || 'Guest')}): ${esc(i.item_name)} — allergen: ${esc(i.allergen_tags.filter((a) => i.resident_allergies.includes(a)).join(', '))}`).join('<br>')}</div>`
    : '';
  const stations = [...new Set(o.items.map((i) => i.station || 'kitchen'))];
  const sections = stations.map((st) => {
    const rows = o.items.filter((i) => (i.station || 'kitchen') === st).map((i) =>
      `<tr><td class="c-seat">${i.seat_number}</td><td class="c-who">${esc(i.resident_name || i.guest_label || 'Guest')}</td><td>${i.quantity}× <strong>${esc(i.item_name)}</strong>${isAllergyItem(i) ? ' <span class="flag">⚠ ALLERGEN</span>' : ''}${i.dietary_override ? ' <span class="flag">MANAGER OVERRIDE</span>' : ''}<br><span class="sub">Course ${i.course || 1}${i.course_status === 'held' ? ' — HELD, do not fire yet' : ''}${i.modifiers ? ` · ${esc(i.modifiers)}` : ''}${i.special_instructions ? ` · “${esc(i.special_instructions)}”` : ''}</span></td></tr>`).join('');
    return `<h2 class="station-h">${esc(st)}</h2><table>${rows}</table>`;
  }).join('');
  const css = `@page{margin:10mm}body{font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#000;margin:0}h1{font-size:21px;margin:0 0 2px}.meta{font-size:13px;margin:0 0 10px}.allergen-banner{border:3px solid #000;background:#eee;font-weight:700;font-size:15px;padding:8px 10px;margin:0 0 12px;line-height:1.5}.station-h{font-size:13px;text-transform:uppercase;letter-spacing:.12em;border-bottom:2px solid #000;padding-bottom:2px;margin:14px 0 4px}table{border-collapse:collapse;width:100%}td{border-bottom:1px dashed #999;padding:5px 4px;vertical-align:top}.c-seat{width:34px;font-weight:700;font-size:16px}.c-who{width:110px}.flag{font-weight:800}.sub{font-size:12.5px}.foot{margin-top:14px;font-size:12px}`;
  w.document.write(`<!DOCTYPE html><html><head><title>Ticket — ${esc(o.table_label || 'Table')}</title><style>${css}</style></head><body><h1>${esc(o.table_label || 'Table')} — ${esc(o.meal_period || '')}</h1><p class="meta">Server: ${esc(o.server_name || '')} · Status: ${esc(o.status)} · Sent: ${esc(new Date(o.sent_at).toLocaleTimeString())}${o.order_type === 'in_room' ? ' · IN-ROOM TRAY' : ''}</p>${banner}${sections}<p class="foot">Printed ticket — the kitchen display remains the live record.</p><script>window.onload=()=>window.print()<\/script></body></html>`);
  w.document.close();
}

// ---------------- Manager ----------------
// Wave 7: manager home — tiles computed by GET /reports/dashboard from
// today's real order, audit, and staff rows. Nothing here is estimated.
async function loadManagerHome() {
  const box = $('mtab-home');
  const d = await api('/reports/dashboard').catch(() => null);
  if (!d) { box.innerHTML = '<h2>Today at a glance</h2><p class="muted">Dashboard unavailable.</p>'; return; }
  const bs = d.by_status || {};
  const statusLine = ['sent', 'preparing', 'ready', 'served', 'out_for_delivery', 'delivered', 'cancelled']
    .filter((s) => bs[s]).map((s) => `${bs[s]} ${s.replace(/_/g, ' ')}`).join(' · ') || 'No orders yet today';
  const a = d.alerts || {};
  const alertCount = (a.dietary_overrides_today || 0) + (a.locked_accounts || []).length + (a.residents_without_order_today || []).length;
  box.innerHTML = `<h2>Today at a glance — ${esc(d.date)}</h2>
    <div class="tiles">
      <div class="tile"><div class="tile-head">${icon('orders')} Orders today</div><div class="tile-num">${d.total_orders}</div><div class="tile-sub">${esc(statusLine)}</div></div>
      <div class="tile"><div class="tile-head">${icon('covers')} Covers served</div><div class="tile-num">${d.covers_served}</div><div class="tile-sub">Seats with items on orders served or delivered</div></div>
      <div class="tile"><div class="tile-head">${icon('clock')} Avg send → ready</div><div class="tile-num">${d.avg_send_to_ready_minutes != null ? `${d.avg_send_to_ready_minutes} min` : '—'}</div><div class="tile-sub">${d.open_tickets} ticket(s) open in the kitchen now</div></div>
      <div class="tile ${alertCount ? 'alert' : ''}"><div class="tile-head">${icon('alert')} Open alerts</div><div class="tile-num">${alertCount}</div><div class="tile-sub">Overrides, locked accounts, residents with no order yet</div></div>
    </div>
    ${(() => { const dn = ResiView.donutCss(bs); return `<h3>Orders by status — today</h3><div class="charts">
      <div class="donut-wrap"><div class="donut" style="${dn.css}"><div class="donut-hole"><span class="dh-num">${dn.total}</span><span class="dh-label">orders</span></div></div>
      <div class="donut-legend">${dn.entries.map(([k, v]) => `<span class="dl-row"><span class="floor-dot" style="background:${(ResiView.STATUS_META[k] || {}).color || '#8a9a8d'}"></span>${esc((ResiView.STATUS_META[k] || {}).label || k)}<b>${v}</b></span>`).join('') || '<span class="muted">No orders yet today</span>'}</div></div>
      <div>${ResiView.barRowsHtml(bs, esc)}</div></div>`; })()}
    <h3>Needs attention</h3>
    ${(a.locked_accounts || []).length ? a.locked_accounts.map((x) => `<div class="result-row"><div>🔒 <strong>${esc(x.full_name)}</strong> (${esc(x.login_name)}) is locked out after too many failed sign-ins. Reset their password under Staff &amp; roster to unlock.</div></div>`).join('') : ''}
    ${a.dietary_overrides_today ? `<div class="result-row"><div>⛔ ${a.dietary_overrides_today} dietary override(s) today — see the override log under Reports.</div></div>` : ''}
    ${(a.residents_without_order_today || []).length ? `<div class="result-row"><div>🍽️ No order yet today for: ${a.residents_without_order_today.map((r) => `${esc(r.name)} (Apt ${esc(r.apartment_number)})`).join(', ')} — worth a check-in at the next meal.</div></div>` : '<div class="result-row"><div>Every resident has an order today.</div></div>'}
    <p><button class="btn" id="dash-refresh">${icon('check')} Refresh</button> <a class="btn" href="/board.html" target="_blank" rel="noopener">${icon('board')} Open the dining-room menu board</a></p>
    <div id="gs-box">${skeletonRows(2)}</div>`;
  $('dash-refresh').addEventListener('click', loadManagerHome);
  loadGettingStarted();
}

// Wave 9: getting-started checklist + demo data tools on the manager
// Home. The checklist is computed by the API from real rows (demo
// records never count toward the real steps), and each unfinished
// step jumps to the tab that completes it. The demo panel loads the
// fictional seed dataset into this live facility — every record
// flagged as demo — and removes exactly those records again.
async function loadGettingStarted() {
  const box = $('gs-box');
  if (!box) return;
  const [gs, demo] = await Promise.all([
    api('/manager/getting-started').catch(() => null),
    api('/demo-data').catch(() => null),
  ]);
  if (!gs) { box.innerHTML = ''; return; }
  const tabFor = { residents: 'residents', menu: 'menu', staff: 'staff', first_order: 'home' };
  const stepsHtml = gs.steps.map((s) => `<div class="gs-step ${s.done ? 'done' : ''}">
      <span class="gs-mark">${s.done ? icon('check') : ''}</span>
      <div class="gs-main"><div class="gs-label">${esc(s.label)}${s.done ? ` <span class="muted">(${s.count})</span>` : ''}</div>
      <div class="muted">${esc(s.hint)}</div></div>
      ${s.done ? '' : `<button class="btn small" data-gs-go="${tabFor[s.id]}">Go</button>`}
    </div>`).join('');
  const demoCounts = demo && demo.loaded
    ? Object.entries(demo.counts).filter(([, n]) => n > 0).map(([t, n]) => `${n} ${t.replace(/_/g, ' ')}`).join(' · ')
    : '';
  box.innerHTML = `<h3>Getting started — ${gs.done_count} of ${gs.steps.length} done</h3>
    ${gs.all_done ? '<p class="ok-note">Your dining room is set up. Everything below is live and ready for service.</p>' : stepsHtml}
    <div class="demo-panel">
      <div class="dp-main"><div class="dp-title">🧪 Explore with demo data</div>
      <p class="muted">Load the fictional demo dining room — residents, menus, staff logins, and meal plans, all clearly flagged as demo — to explore every screen with real-looking content. Removing it deletes exactly those records and nothing else; your own residents, menus, and staff are never touched.</p>
      ${demo && demo.loaded ? `<p><span class="badge party">Demo data is loaded</span> <span class="muted">${esc(demoCounts)}</span></p>` : ''}
      </div>
      ${demo && demo.loaded
        ? '<button class="btn danger" id="demo-remove">Remove demo data</button>'
        : '<button class="btn primary" id="demo-load">Load demo data</button>'}
      <span id="demo-msg" class="muted" role="status"></span>
    </div>`;
  box.querySelectorAll('[data-gs-go]').forEach((b) => b.addEventListener('click', () => {
    const tab = document.querySelector(`#view-manager [data-mtab="${b.dataset.gsGo}"]`);
    if (tab) tab.click();
  }));
  const loadBtn = $('demo-load');
  if (loadBtn) loadBtn.addEventListener('click', async () => {
    loadBtn.disabled = true;
    $('demo-msg').textContent = 'Loading demo data…';
    try {
      const res = await api('/demo-data/load', { method: 'POST' });
      const total = Object.values(res.inserted || {}).reduce((a, n) => a + n, 0);
      $('demo-msg').textContent = `Loaded ${total} demo records. The amber demo banner is on — everything flagged demo can be removed in one click.`;
      state.settings = await api('/settings').catch(() => state.settings);
      if (state.settings && state.settings.demo_data) $('demo-banner').hidden = false;
      loadManagerHome();
    } catch (e) { $('demo-msg').textContent = e.message; loadBtn.disabled = false; }
  });
  const removeBtn = $('demo-remove');
  if (removeBtn) removeBtn.addEventListener('click', async () => {
    if (!confirm('Remove all demo data? Only the flagged demo records are deleted — your own residents, menus, and staff stay exactly as they are.')) return;
    removeBtn.disabled = true;
    $('demo-msg').textContent = 'Removing demo data…';
    try {
      const res = await api('/demo-data/remove', { method: 'POST' });
      const total = Object.values(res.removed || {}).reduce((a, n) => a + n, 0);
      const retired = Object.values(res.fallback || {}).reduce((a, n) => a + n, 0);
      $('demo-msg').textContent = `Removed ${total} demo records${retired ? `; ${retired} record(s) that live orders referenced were retired (hidden) instead of deleted, so order history stays intact` : ''}.`;
      state.settings = await api('/settings').catch(() => state.settings);
      if (state.settings) $('demo-banner').hidden = !state.settings.demo_data;
      loadManagerHome();
    } catch (e) { $('demo-msg').textContent = e.message; removeBtn.disabled = false; }
  });
}

// ---------------- Menu cycle planner (Wave 9, manager) ----------------
// A cycle is a rotation of 1–6 weeks. The manager assigns existing
// menu items to day-of-cycle + meal period slots; while a cycle is
// active, the daily menu everywhere (order entry, kitchen, family
// menu, dining-room board) resolves from it. The API does the date
// math; this screen only collects assignments and previews results.
async function loadCycles() {
  const box = $('mtab-cycles');
  if (!feat('menu_cycle_planner')) {
    box.innerHTML = `<h2>Menu cycles</h2>` + ResiView.emptyState('🗓️', 'The menu cycle planner is turned off', 'Turn it on under Features & Plugins to plan rotating menus. While it is off, every screen shows the full menu.', '');
    return;
  }
  box.innerHTML = `<h2>Menu cycles</h2>${skeletonRows(3)}`;
  const [cycleList, menuAll] = await Promise.all([
    api('/menu-cycles').catch(() => null),
    ensureMenuAll(),
  ]);
  if (!cycleList) { box.innerHTML = '<h2>Menu cycles</h2><p class="muted">The planner could not be loaded.</p>'; return; }
  if (!state.cycleSel || !cycleList.some((c) => c.id === state.cycleSel)) {
    const active = cycleList.find((c) => c.active);
    state.cycleSel = active ? active.id : (cycleList[0] ? cycleList[0].id : null);
  }
  const sel = cycleList.find((c) => c.id === state.cycleSel) || null;
  const today = new Date().toISOString().slice(0, 10);
  const dayLabel = (cycle, dayIndex) => {
    const d = new Date(`${cycle.start_date}T12:00:00`);
    d.setDate(d.getDate() + dayIndex);
    return `Week ${Math.floor(dayIndex / 7) + 1} · ${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}`;
  };
  const slotItems = (cycle, dayIndex, period) => {
    const slot = cycle.slots.find((s) => s.day_index === dayIndex && s.meal_period === period);
    return slot ? slot.menu_item_ids : [];
  };
  box.innerHTML = `<h2>Menu cycles</h2>
    <p class="muted">Plan a rotating menu once, and the dining room runs on it: while a cycle is <strong>active</strong>, the menu on order entry, the kitchen screen, the family menu, and the dining-room board for each day comes from that day's slots. Dishes not assigned to a day do not appear that day. Dietary hard stops and meal-plan rules apply to cycle dishes exactly as they do to the full menu.</p>
    <h3>Create a cycle</h3>
    <div class="row"><input id="cy-name" placeholder="Cycle name (e.g., Spring rotation)"><label>Length <select id="cy-weeks">${[1, 2, 3, 4, 5, 6].map((n) => `<option value="${n}" ${n === 4 ? 'selected' : ''}>${n} week${n > 1 ? 's' : ''}</option>`).join('')}</select></label><label>Starts <input id="cy-start" type="date" value="${today}"></label></div>
    <button class="btn primary" id="cy-create">Create cycle</button> <span id="cy-msg" class="muted"></span>
    ${cycleList.length ? `<h3>Your cycles</h3>` + cycleList.map((c) => `<div class="result-row"><div><strong>${esc(c.name)}</strong> · ${c.length_weeks} week(s) · starts ${esc(c.start_date)} · ${c.slots.reduce((a, s) => a + s.menu_item_ids.length, 0)} dish assignment(s) ${c.active ? '<span class="badge">Active — the dining room is running on this cycle</span>' : ''}</div>
      <span><button class="btn small" data-cy-edit="${c.id}">${sel && sel.id === c.id ? 'Editing below' : 'Edit days'}</button>
      ${c.active ? `<button class="btn small" data-cy-active="${c.id}:0">Deactivate</button>` : `<button class="btn small" data-cy-active="${c.id}:1">Make active</button>`}
      <button class="btn small danger" data-cy-del="${c.id}">Delete</button></span></div>`).join('') : ResiView.emptyState('🗓️', 'No menu cycles yet', 'Create your first cycle above, then assign dishes to its days. Until a cycle is active, every screen shows the full menu.', '')}
    ${sel ? `<h3>Days — ${esc(sel.name)}</h3>
    <p class="muted">Pick the dishes for each day and meal, then save that meal. A meal with no dishes saved shows nothing that day — that is how a closed or special-service day is planned.</p>
    ${Array.from({ length: sel.total_days }, (_, d) => `<div class="cycle-day"><div class="cy-day-head">${dayLabel(sel, d)}</div>` +
      ['breakfast', 'lunch', 'dinner'].map((p) => {
        const chosen = slotItems(sel, d, p);
        const options = menuAll.filter((i) => i.meal_period === p);
        return `<div class="cy-slot"><span class="cy-period">${esc(p)}</span><select multiple size="4" id="cy-slot-${d}-${p}" aria-label="Day ${d + 1} ${p} dishes">${options.map((i) => `<option value="${i.id}" ${chosen.includes(i.id) ? 'selected' : ''}>${esc(i.name)}</option>`).join('')}</select><button class="btn small" data-cy-save="${d}:${p}">Save ${esc(p)}</button></div>`;
      }).join('') + '</div>').join('')}
    <h3>Preview any day</h3>
    <div class="row"><label>Date <input id="cy-prev-date" type="date" value="${today}"></label><button class="btn" id="cy-preview">Preview this day</button></div>
    <div id="cy-prev-out"></div>` : ''}`;
  $('cy-create').addEventListener('click', async () => {
    try {
      const created = await api('/menu-cycles', { method: 'POST', body: { name: $('cy-name').value, length_weeks: Number($('cy-weeks').value), start_date: $('cy-start').value } });
      state.cycleSel = created.id;
      loadCycles();
    } catch (e) { $('cy-msg').textContent = e.message; }
  });
  box.querySelectorAll('[data-cy-edit]').forEach((b) => b.addEventListener('click', () => { state.cycleSel = b.dataset.cyEdit; loadCycles(); }));
  box.querySelectorAll('[data-cy-active]').forEach((b) => b.addEventListener('click', async () => {
    const [id, val] = b.dataset.cyActive.split(':');
    try { await api(`/menu-cycles/${id}`, { method: 'PATCH', body: { active: val === '1' } }); loadCycles(); }
    catch (e) { alert(e.message); }
  }));
  box.querySelectorAll('[data-cy-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Delete this menu cycle and all its day assignments? Menu items themselves are not deleted.')) return;
    try { await api(`/menu-cycles/${b.dataset.cyDel}`, { method: 'DELETE' }); if (state.cycleSel === b.dataset.cyDel) state.cycleSel = null; loadCycles(); }
    catch (e) { alert(e.message); }
  }));
  box.querySelectorAll('[data-cy-save]').forEach((b) => b.addEventListener('click', async () => {
    const [day, period] = b.dataset.cySave.split(':');
    const select = $(`cy-slot-${day}-${period}`);
    const ids = [...select.selectedOptions].map((o) => o.value);
    try {
      await api(`/menu-cycles/${sel.id}/slots`, { method: 'PUT', body: { day_index: Number(day), meal_period: period, menu_item_ids: ids } });
      b.textContent = 'Saved ✓';
      setTimeout(loadCycles, 600);
    } catch (e) { alert(e.message); }
  }));
  const prevBtn = $('cy-preview');
  if (prevBtn) prevBtn.addEventListener('click', async () => {
    const out = $('cy-prev-out');
    try {
      const data = await api(`/menu-cycles/preview?date=${encodeURIComponent($('cy-prev-date').value)}&cycle_id=${encodeURIComponent(sel.id)}`);
      out.innerHTML = `<p><strong>${esc(data.date)}</strong> falls on <strong>day ${data.position.day_index + 1} of ${data.position.total_days}</strong> of “${esc(data.cycle.name)}” (week ${data.position.week} of ${data.position.total_weeks}, ${esc(data.position.weekday_name)}).</p>` +
        ['breakfast', 'lunch', 'dinner'].map((p) => `<h4>${esc(p)}</h4>` + (data.periods[p].length
          ? data.periods[p].map((i) => `<div class="seat-chip"><span>${esc(i.name)} <span class="muted">(${esc(i.category)})</span>${i.is_86d ? ' <span class="badge allergy">86 today</span>' : ''}</span></div>`).join('')
          : '<p class="muted">No dishes assigned — nothing would be served from the cycle this meal.</p>')).join('');
    } catch (e) { out.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
  });
}

// Wave 7: Features & Plugins — every row is a module that really exists
// in this app; the switch writes the facility setting and the app
// honors it (server modules are refused by the API; interface modules
// lose their controls). See lib/features.js.
async function loadFeatures() {
  const box = $('mtab-features');
  const data = await api('/features').catch(() => null);
  if (!data) { box.innerHTML = '<h2>Features &amp; Plugins</h2><p class="muted">Feature list unavailable.</p>'; return; }
  box.innerHTML = `<h2>Features &amp; Plugins</h2>
    <p class="muted">Optional modules in this ResiDine. Turning a module off takes effect immediately — server-enforced modules are refused by the API itself, and interface modules lose their on-screen controls. Nothing on this list is decorative.</p>` +
    data.features.map((f) => `<div class="feature-row"><div class="f-main"><div class="f-name">${icon('puzzle')} ${esc(f.name)}</div>
      <div class="muted">${esc(f.description)}</div>
      <div><span class="badge">${f.enforcement === 'server' ? 'Enforced by the server' : 'Interface feature'}</span> ${f.id === 'menu_board' ? '<a href="/board.html" target="_blank" rel="noopener">Open the board</a>' : ''}</div></div>
      <label class="switch" title="Turn ${esc(f.name)} on or off"><input type="checkbox" data-feature="${esc(f.id)}" ${f.enabled ? 'checked' : ''}><span class="track"></span></label></div>`).join('') +
    `<p id="feat-msg" class="muted"></p>`;
  box.querySelectorAll('[data-feature]').forEach((input) => input.addEventListener('change', async () => {
    const id = input.dataset.feature;
    try {
      state.settings = await api('/settings', { method: 'PATCH', body: { features: { [id]: input.checked } } });
      $('feat-msg').textContent = `${id} is now ${input.checked ? 'on' : 'off'}.`;
      applyFeatures();
    } catch (e) { $('feat-msg').textContent = e.message; input.checked = !input.checked; }
  }));
}

async function loadManagerResidents() {
  const rows = await api('/residents').catch(() => []);
  await ensureMenuAll();
  $('mtab-residents').innerHTML = `<h2>Residents</h2>` +
    (rows.length ? '' : ResiView.emptyState('👥', 'No residents yet', 'Residents are the heart of ResiDine — every order, dietary record, and meal plan hangs off a resident profile. Add the first resident with the form below, or load the demo data from the Home tab to explore with a fictional dining room first.', '')) +
    rows.map((r) => residentCard(r, `<button class="btn small" data-diet="${r.id}">Edit dietary</button><button class="btn small" data-photo="${r.id}">${r.has_photo ? 'Replace photo' : 'Add photo'}</button>${r.has_photo ? `<button class="btn small" data-photo-remove="${r.id}">Remove photo</button>` : ''}`) +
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
  const periods = ['breakfast', 'lunch', 'dinner'].filter((p) => items.some((i) => i.meal_period === p));
  const otherPeriods = [...new Set(items.map((i) => i.meal_period))].filter((p) => !periods.includes(p));
  const groupHtml = (p) => `<h3 class="menu-group-head">${esc(p)}</h3><div class="menu-admin-grid">` +
    items.filter((i) => i.meal_period === p).map((i) => `<div class="menu-admin-card ${i.is_86d ? 'is86' : ''}">${miArt(i.category)}<div class="ma-main"><div class="ma-name">${esc(i.name)} · ${money(i.price_cents)}</div><div class="ma-meta">${esc(i.category)} · station ${esc(i.station || 'kitchen')} · ${i.plan_eligible === false ? 'not plan-eligible' : `plan ${i.plan_cost_units != null ? i.plan_cost_units : 1} unit(s)`}${i.allergen_tags.length ? `<br>Contains: ${esc(i.allergen_tags.join(', '))}` : ''}</div></div><button class="btn small" data-m86="${i.id}:${i.is_86d ? '0' : '1'}">${i.is_86d ? 'Un-86' : '86 it'}</button></div>`).join('') + '</div>';
  $('mtab-menu').innerHTML = `<h2>Menu</h2>` + (items.length ? [...periods, ...otherPeriods].map(groupHtml).join('') : ResiView.emptyState('🍽️', 'The menu is empty', 'Nothing can be ordered until dishes exist. Add the first dish with the form below — name, meal, category, allergen tags, and price — and it appears on order entry, the kitchen screen, and the family menu right away.', '')) +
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
  const locked = await api('/staff/locked').catch(() => []);
  // Wave 15: the owner row shows no credential controls at all (the
  // API refuses them anyway) — the owner's password, email, and 2FA
  // change only in the owner's own My Account. Other rows show a
  // 2FA badge and, when 2FA is on, the manager's rescue button.
  const staffRow = (s) => {
    const badges = `${s.active ? '' : '· <span class="badge allergy">inactive</span>'}${s.is_owner ? ' · <span class="badge ok">Owner — protected</span>' : ''}${s.totp_enabled ? ' · <span class="badge ok">2FA on</span>' : ''}`;
    const head = `<div><strong>${esc(s.full_name)}</strong> · ${esc(s.login_name)} · ${esc(s.role)} ${badges}<br><span class="muted">Reset email: ${s.email ? esc(s.email) : 'none on file — password reset by email is unavailable for this account'}</span></div>`;
    if (s.is_owner) {
      return `<div class="result-row">${head}<span class="muted">The owner account's password, email, and two-factor settings can only be changed by the owner, in My Account.</span></div>`;
    }
    const totpBtn = s.totp_enabled ? `<button class="btn small" data-totp-reset="${s.id}">Reset 2FA</button>` : '';
    return `<div class="result-row">${head}<input type="password" placeholder="New password" data-pw-input="${s.id}" autocomplete="new-password"><button class="btn small" data-set-pw="${s.id}">Set password</button><input type="email" placeholder="Email for password resets" data-email-input="${s.id}" value="${s.email ? esc(s.email) : ''}" autocomplete="email"><button class="btn small" data-set-email="${s.id}">Set email</button>${totpBtn}<button class="btn small" data-toggle-staff="${s.id}:${s.active ? '0' : '1'}">${s.active ? 'Deactivate' : 'Reactivate'}</button><span class="muted" data-pw-msg="${s.id}"></span></div>`;
  };
  $('mtab-staff').innerHTML = `<h2>Staff accounts</h2>` +
    staff.map(staffRow).join('') +
    `<h3>Locked accounts</h3>` +
    (locked.length
      ? locked.map((s) => `<div class="result-row"><div><strong>${esc(s.full_name)}</strong> · ${esc(s.login_name)} · ${esc(s.role)}<br><span class="muted">${s.failed_attempts} wrong passwords in a row · locked until ${esc(new Date(s.locked_until).toLocaleString())}</span></div><button class="btn small" data-unlock="${s.id}">Unlock</button><span class="muted" data-unlock-msg="${s.id}"></span></div>`).join('')
      : '<p class="muted">No accounts are locked right now. An account locks after too many wrong passwords in a row; unlocking clears the lock and does not change the password.</p>') +
    `<h3>Demo visitor login</h3>
     <p class="muted">One read-only login that is safe to share in public — for example in a LinkedIn post — so visitors can explore ResiDine with the demo data loaded. A demo visitor can look at the dining room, menu, residents, kitchen, and reports, but cannot change anything, and never sees staff accounts or settings. <strong>Share this login — never your own manager login.</strong></p>
     <button class="btn" id="demo-acct-btn">Create / reset the demo login</button> <span id="demo-acct-msg" class="muted"></span>` +
    `<h3>Create account</h3><div class="row"><input id="ns-name" placeholder="Full name"><input id="ns-login" placeholder="Login name"><input id="ns-email" type="email" placeholder="Email (for password resets)"><input id="ns-pass" type="password" placeholder="Password"><select id="ns-role"><option>server</option><option>kitchen</option><option>manager</option></select></div>
     <button class="btn primary" id="ns-add">Create account</button> <span id="ns-msg" class="muted"></span>
     <h3>Today's roster</h3>` +
    (shifts.length ? shifts.map((s) => `<div class="seat-chip"><span>${esc(s.meal_period)} — ${esc(s.staff_name || '')} (${esc(s.role_on_shift)})</span></div>`).join('') : '<p class="muted">No roster entries for today yet.</p>') +
    `<div class="row"><select id="sh-staff">${staff.filter((s) => s.active).map((s) => `<option value="${s.id}">${esc(s.full_name)}</option>`).join('')}</select><select id="sh-period"><option>breakfast</option><option>lunch</option><option>dinner</option></select><button class="btn" id="sh-add">Add to today's roster</button></div>`;
  $('ns-add').addEventListener('click', async () => {
    try {
      await api('/staff', { method: 'POST', body: { full_name: $('ns-name').value, login_name: $('ns-login').value, email: $('ns-email').value.trim() || undefined, password: $('ns-pass').value, role: $('ns-role').value } });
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
  document.querySelectorAll('[data-set-email]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.setEmail;
    const input = document.querySelector(`[data-email-input="${id}"]`);
    const msg = document.querySelector(`[data-pw-msg="${id}"]`);
    const acct = staff.find((s) => s.id === id);
    try {
      await api(`/staff/${id}`, { method: 'PATCH', body: { email: input ? input.value.trim() : '' } });
      if (msg) msg.textContent = `Email updated for ${acct ? acct.full_name : 'this account'}.`;
    } catch (e) { if (msg) msg.textContent = e.message; }
  }));
  // Wave 15: unlock a locked account (clears the lock, not the password).
  document.querySelectorAll('[data-unlock]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.unlock;
    const msg = document.querySelector(`[data-unlock-msg="${id}"]`);
    try {
      await api(`/staff/${id}/unlock`, { method: 'POST' });
      loadManagerStaff();
    } catch (e) { if (msg) msg.textContent = e.message; }
  }));
  // Wave 15: the manager's 2FA rescue — clears a staff member's
  // two-factor sign-in so a lost phone is not a lost account.
  document.querySelectorAll('[data-totp-reset]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.totpReset;
    const msg = document.querySelector(`[data-pw-msg="${id}"]`);
    const acct = staff.find((s) => s.id === id);
    try {
      await api(`/staff/${id}/totp-reset`, { method: 'POST' });
      if (msg) msg.textContent = `Two-factor sign-in reset for ${acct ? acct.full_name : 'this account'} — they sign in with their password and can set 2FA up again in My Account.`;
    } catch (e) { if (msg) msg.textContent = e.message; }
  }));
  // Wave 15: create/reset the single public demo visitor login. The
  // password comes back in this response only, because the manager
  // needs it to share — it belongs to a read-only account.
  $('demo-acct-btn').addEventListener('click', async () => {
    const msg = $('demo-acct-msg');
    try {
      const r = await api('/staff/demo-account', { method: 'POST', body: {} });
      // No list reload here (same rule as Set password): the reload
      // would wipe the very password the manager needs to copy.
      msg.innerHTML = `Demo login ready — login name <strong>demo</strong> · password <strong>${esc(r.password)}</strong>. Post these two publicly so visitors can look around; they cannot change anything.`;
    } catch (e) { msg.textContent = e.message; }
  });
}
async function loadReports() {
  const period = 'dinner';
  const rep = await api(`/reports/summary?meal_period=${period}`).catch(() => null);
  if (!rep) { $('mtab-reports').innerHTML = '<h2>Reports</h2><p class="muted">Reports unavailable.</p>'; return; }
  const kv = (obj) => Object.entries(obj || {}).map(([k, v]) => `${esc(k)}: ${v}`).join('\n') || '—';
  $('mtab-reports').innerHTML = `<h2>Reports — ${esc(rep.date)}</h2>
    ${rep.total_orders === 0 ? ResiView.emptyState('📊', 'No orders to report yet today', 'Reports are computed from real orders, checks, and plan charges. As soon as the first order is sent today, this page fills in — orders by meal and server, the override log, and the missed-meal check.', '') : ''}
    <p><strong>Total orders:</strong> ${rep.total_orders} · <strong>Average send-to-ready:</strong> ${rep.avg_send_to_ready_minutes != null ? `${rep.avg_send_to_ready_minutes} min` : '—'}</p>
    <h3>Orders by meal period</h3><p class="kv">${kv(rep.by_meal_period)}</p>
    <h3>Orders by server</h3><p class="kv">${kv(rep.by_server)}</p>
    <h3>Items by resident</h3><p class="kv">${kv(rep.by_resident)}</p>
    <h3>Dietary override log</h3><p class="kv">${rep.dietary_overrides.length ? rep.dietary_overrides.map((o) => `${esc(o.at)} — ${esc(o.detail)}`).join('\n') : 'No overrides today.'}</p>
    <h3>⚠ Missed-meal check — dinner</h3><p class="kv">${rep.missed_meals && rep.missed_meals.length ? rep.missed_meals.map((m) => `${esc(m.name)} (Apt ${esc(m.apartment_number)}) — no dinner order yet; please check on them.`).join('\n') : 'Every resident has a dinner order.'}</p>
    <h3>Billing / accounting export</h3>
    <p><a class="btn" href="/api/reports/export.csv" download>⬇ Download today's charges (CSV)</a></p>
    <div id="integrations-box"><p class="muted">Loading integration status…</p></div>
    <div id="prod-box"></div>
    <div id="feedback-box"></div>
    <div id="stmt-box"></div>`;
  api('/integrations').then((data) => {
    $('integrations-box').innerHTML = '<h3>Integrations</h3>' + data.integrations.map((i) =>
      `<div class="result-row"><div><strong>${esc(i.name)}</strong> — ${i.status === 'available' ? '<span class="badge">Available</span>' : '<span class="badge allergy">Not connected</span>'}<br><span class="muted">${esc(i.detail)}</span></div></div>`).join('');
  }).catch(() => { $('integrations-box').innerHTML = ''; });
  loadProductionSheet();
  loadFeedbackReport();
  loadStatements();
}

// Wave 9: kitchen production sheet — counts by item and station for a
// date + meal, from approved/released pre-orders plus the day's sent
// orders. The sources are printed on the sheet; nothing is forecast.
async function loadProductionSheet() {
  const box = $('prod-box');
  if (!box) return;
  if (!feat('kitchen_production_sheet')) { box.innerHTML = ''; return; }
  const today = new Date().toISOString().slice(0, 10);
  box.innerHTML = `<h3>Kitchen production sheet</h3>
    <p class="muted">How many of each dish the kitchen should produce for one meal — counted from approved pre-orders plus orders already sent that day. Sources are named on the sheet itself.</p>
    <div class="row"><label>Date <input id="prod-date" type="date" value="${today}"></label><label>Meal <select id="prod-period"><option>breakfast</option><option>lunch</option><option selected>dinner</option></select></label><button class="btn" id="prod-load">Build sheet</button><button class="btn" id="prod-print" disabled>${icon('print')} Print sheet</button></div>
    <div id="prod-out"><p class="muted">Choose a date and meal, then build the sheet.</p></div>`;
  let lastData = null;
  $('prod-load').addEventListener('click', async () => {
    const out = $('prod-out');
    out.innerHTML = skeletonRows(3);
    try {
      lastData = await api(`/reports/production?date=${encodeURIComponent($('prod-date').value)}&meal_period=${encodeURIComponent($('prod-period').value)}`);
      $('prod-print').disabled = false;
      const stations = [...new Set(lastData.rows.map((r) => r.station))];
      out.innerHTML = `<p class="muted">Sources — pre-orders: ${esc(lastData.sources.preorders)} (${lastData.preorder_count}). Orders: ${esc(lastData.sources.orders)} (${lastData.order_count}).</p>` +
        (lastData.rows.length ? stations.map((st) => `<h4>Station: ${esc(st)}</h4><table class="grid"><tr><th>Dish</th><th>Pre-orders</th><th>Sent orders</th><th>Total to produce</th></tr>` +
          lastData.rows.filter((r) => r.station === st).map((r) => `<tr><td>${esc(r.name)}</td><td>${r.preorder_qty}</td><td>${r.order_qty}</td><td><strong>${r.total_qty}</strong></td></tr>`).join('') + '</table>').join('') +
          `<p><strong>Totals:</strong> ${lastData.totals.preorder_qty} from pre-orders · ${lastData.totals.order_qty} from sent orders · <strong>${lastData.totals.total_qty} to produce</strong></p>`
          : ResiView.emptyState('🍳', 'Nothing to produce for this meal yet', 'No approved pre-orders and no sent orders match this date and meal. The sheet fills in as pre-orders are approved and servers send orders.', ''));
    } catch (e) { out.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
  });
  $('prod-print').addEventListener('click', () => {
    if (!lastData) return;
    const w = window.open('', '_blank', 'width=760,height=900');
    if (!w) { alert('Pop-ups are blocked; allow them to print the sheet.'); return; }
    const stations = [...new Set(lastData.rows.map((r) => r.station))];
    const css = `@page{margin:12mm}body{font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#000;margin:0}h1{font-size:22px;margin:0 0 2px}h2{font-size:14px;text-transform:uppercase;letter-spacing:.1em;border-bottom:2px solid #000;padding-bottom:2px;margin:16px 0 4px}.meta{font-size:13px;margin:0 0 10px}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #bbb;padding:5px 6px;text-align:left}td.n,th.n{text-align:right}.foot{margin-top:14px;font-size:12px}`;
    const sections = stations.map((st) => `<h2>Station — ${esc(st)}</h2><table><tr><th>Dish</th><th class="n">Pre-orders</th><th class="n">Sent orders</th><th class="n">Total</th></tr>` +
      lastData.rows.filter((r) => r.station === st).map((r) => `<tr><td>${esc(r.name)}</td><td class="n">${r.preorder_qty}</td><td class="n">${r.order_qty}</td><td class="n"><strong>${r.total_qty}</strong></td></tr>`).join('') + '</table>').join('');
    w.document.write(`<!DOCTYPE html><html><head><title>Production sheet — ${esc(lastData.meal_period)} ${esc(lastData.date)}</title><style>${css}</style></head><body><h1>Production sheet — ${esc(lastData.meal_period)}, ${esc(lastData.date)}</h1><p class="meta">Pre-orders counted: ${esc(lastData.sources.preorders)} (${lastData.preorder_count}). Orders counted: ${esc(lastData.sources.orders)} (${lastData.order_count}).</p>${sections}<p><strong>Total to produce: ${lastData.totals.total_qty}</strong> (${lastData.totals.preorder_qty} pre-order + ${lastData.totals.order_qty} sent orders)</p><p class="foot">Printed from ResiDine. Counts reflect the moment this sheet was built; the kitchen display remains the live record.</p><script>window.onload=()=>window.print()<\/script></body></html>`);
    w.document.close();
  });
}

// Wave 9: resident feedback report — averages and recent comments by
// meal period, from ratings residents left on completed orders.
async function loadFeedbackReport() {
  const box = $('feedback-box');
  if (!box) return;
  if (!feat('resident_feedback')) { box.innerHTML = ''; return; }
  const data = await api('/reports/feedback').catch(() => null);
  if (!data) { box.innerHTML = ''; return; }
  const stars = (avg) => avg == null ? '—' : `${'★'.repeat(Math.round(avg))}${'☆'.repeat(5 - Math.round(avg))} ${avg}/5`;
  box.innerHTML = `<h3>Resident meal feedback</h3>
    ${data.overall.count ? `<p><strong>Overall:</strong> ${stars(data.overall.average)} from ${data.overall.count} rating(s)</p>
    <p class="kv">${['breakfast', 'lunch', 'dinner'].map((p) => `${p}: ${data.by_period[p].count ? `${data.by_period[p].average}/5 (${data.by_period[p].count})` : 'no ratings yet'}`).join('\n')}</p>
    <h4>Recent comments</h4>
    ${data.recent.filter((r) => r.comment).length ? data.recent.filter((r) => r.comment).map((r) => `<div class="result-row"><div>${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)} — “${esc(r.comment)}”<br><span class="muted">${esc(r.resident_name || 'Guest')} ${r.apartment_number ? `(Apt ${esc(r.apartment_number)})` : ''} · ${esc(r.meal_period || '')} · ${esc(new Date(r.created_at).toLocaleString())}</span></div></div>`).join('') : '<p class="muted">Ratings so far have no written comments.</p>'}`
    : ResiView.emptyState('😊', 'No meal feedback yet', 'After an order is served or delivered, the resident can leave a one-tap rating on the kiosk or in-room screen (and on the server\'s order card). Averages and comments will appear here.', '')}`;
}

// Wave 9: month-end resident statements — per-resident totals from
// settled checks and the meal-plan ledger for one month, printable
// per resident and exportable as CSV.
async function loadStatements() {
  const box = $('stmt-box');
  if (!box) return;
  if (!feat('monthly_statements')) { box.innerHTML = ''; return; }
  const month = new Date().toISOString().slice(0, 7);
  box.innerHTML = `<h3>Month-end resident statements</h3>
    <p class="muted">What each resident's dining actually came to for a month — settled checks and meal-plan ledger rows only. A resident with no activity shows honest zeros.</p>
    <div class="row"><label>Month <input id="stmt-month" type="month" value="${month}"></label><button class="btn" id="stmt-load">Build statements</button><a class="btn" id="stmt-csv" href="#" download>⬇ Statements CSV</a></div>
    <div id="stmt-out"><p class="muted">Choose a month, then build the statements.</p></div>`;
  const syncCsv = () => { $('stmt-csv').href = `/api/reports/statements.csv?month=${encodeURIComponent($('stmt-month').value)}`; };
  syncCsv();
  $('stmt-month').addEventListener('change', syncCsv);
  $('stmt-load').addEventListener('click', async () => {
    const out = $('stmt-out');
    const m = $('stmt-month').value;
    out.innerHTML = skeletonRows(3);
    try {
      const data = await api(`/reports/statements?month=${encodeURIComponent(m)}`);
      out.innerHTML = data.residents.length ? `<table class="grid"><tr><th>Resident</th><th>Plan</th><th>Settled</th><th>Plan charges</th><th>Overages</th><th>Adjustments</th><th>Refunds</th><th></th></tr>` +
        data.residents.map((r) => `<tr><td>${esc(r.name)} <span class="muted">(Apt ${esc(r.apartment_number)})</span></td><td>${esc(r.plan_name || '—')}${r.balance_display ? `<br><span class="muted">Balance ${esc(r.balance_display)}</span>` : ''}</td><td>${money(r.settled_cents)} (${r.settled_count})</td><td>${r.charges_units}</td><td>${r.overage_units}</td><td>${r.adjustments_units}</td><td>${r.refunds_units}</td><td><button class="btn small" data-stmt-print="${r.resident_id}">Print</button></td></tr>`).join('') +
        `</table><p><strong>All residents:</strong> ${money(data.totals.settled_cents)} settled across ${data.totals.settled_count} check(s) · ${data.totals.charges_units} plan charge unit(s) · ${data.totals.overage_units} overage unit(s).</p>`
        : ResiView.emptyState('🧾', `No dining activity in ${esc(m)}`, 'No settled checks and no meal-plan ledger rows fall in this month. Statements appear here as soon as a check is settled or a plan is charged.', '');
      out.querySelectorAll('[data-stmt-print]').forEach((b) => b.addEventListener('click', () => printStatement(b.dataset.stmtPrint, m)));
    } catch (e) { out.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
  });
}
async function printStatement(residentId, month) {
  let st;
  try { st = await api(`/reports/statements/${residentId}?month=${encodeURIComponent(month)}`); }
  catch (e) { alert(e.message); return; }
  const w = window.open('', '_blank', 'width=760,height=900');
  if (!w) { alert('Pop-ups are blocked; allow them to print the statement.'); return; }
  const css = `@page{margin:14mm}body{font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#000;margin:0}h1{font-size:22px;margin:0 0 2px}h2{font-size:14px;text-transform:uppercase;letter-spacing:.1em;border-bottom:2px solid #000;padding-bottom:2px;margin:16px 0 4px}.meta{font-size:13px;margin:0 0 10px}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #bbb;padding:5px 6px;text-align:left}td.n,th.n{text-align:right}.foot{margin-top:14px;font-size:12px}`;
  const checkRows = st.checks.length ? st.checks.map((c) => `<tr><td>${esc(new Date(c.settled_at).toLocaleDateString())}</td><td>${esc(c.label || c.check_key)}</td><td>${esc(c.method || '')}</td><td class="n">${money(c.amount_cents)}</td></tr>`).join('') : '<tr><td colspan="4">No settled checks this month.</td></tr>';
  const txnRows = st.transactions.length ? st.transactions.map((t) => `<tr><td>${esc(new Date(t.created_at).toLocaleDateString())}</td><td>${esc(t.kind)}</td><td>${esc(t.note || '')}</td><td class="n">${t.amount_units}</td></tr>`).join('') : '<tr><td colspan="4">No meal-plan activity this month.</td></tr>';
  w.document.write(`<!DOCTYPE html><html><head><title>Statement — ${esc(st.resident.name)} — ${esc(month)}</title><style>${css}</style></head><body><h1>Dining statement — ${esc(month)}</h1><p class="meta">${esc(st.resident.name)} · Apartment ${esc(st.resident.apartment_number)}${st.plan ? ` · Meal plan: ${esc(st.plan.name)} (${esc(st.plan.plan_type)})` : ' · No meal plan'}${st.account ? ` · Current balance: ${esc(st.account.balance_display)}` : ''}</p><h2>Settled checks — total ${money(st.totals.settled_cents)}</h2><table><tr><th>Date</th><th>Check</th><th>Paid by</th><th class="n">Amount</th></tr>${checkRows}</table><h2>Meal-plan activity</h2><table><tr><th>Date</th><th>Kind</th><th>Note</th><th class="n">Units</th></tr>${txnRows}</table><p>Charges ${st.totals.charges_units} · Overages ${st.totals.overage_units} · Adjustments ${st.totals.adjustments_units} · Refunds ${st.totals.refunds_units} · Resets ${st.totals.resets_units}</p><p class="foot">Statement generated from ResiDine dining records for ${esc(month)}. Amounts reflect settled checks and meal-plan ledger entries only.</p><script>window.onload=()=>window.print()<\/script></body></html>`);
  w.document.close();
}
async function loadSettingsTab() {
  const s = await api('/settings');
  state.settings = s;
  const attempts = s.login_attempts || 5;
  const options = [3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<option value="${n}" ${n === attempts ? 'selected' : ''}>${n} attempts</option>`).join('');
  $('mtab-settings').innerHTML = `<h2>Facility settings</h2>
    <p><strong>${esc(s.facility_name || '')}</strong></p>
    <label><input type="checkbox" id="set-alcohol" style="width:auto" ${s.alcohol_enabled ? 'checked' : ''}> Alcohol service enabled (facility policy)</label>
    <h3>Sign-in lockout</h3>
    <p class="muted">How many wrong passwords in a row lock a staff account, so staff are not sent back to a manager over a simple typo. A locked account stays locked for ${s.lockout_minutes || 15} minutes, or until a manager resets its password under Staff &amp; roster. Changes take effect immediately.</p>
    <label>Failed sign-in attempts before lockout <select id="set-attempts">${options}</select></label>
    <h3>Password policy</h3>
    <p class="muted">The shortest password anyone may set — at first-run setup, when a manager creates an account or sets a password, on the emailed-code reset, and when someone changes their own password in My Account. Longer minimums are stronger; existing passwords are not forced to change.</p>
    <label>Minimum password length <select id="set-pwmin">${Array.from({ length: 13 }, (_, i) => i + 8).map((n) => `<option value="${n}" ${n === (s.password_min_length || 8) ? 'selected' : ''}>${n} characters</option>`).join('')}</select></label>
    <h3>Password reset email</h3>
    ${s.mail_configured
      ? '<p class="muted">Email sending is configured. Staff who forget a password can reset it from the sign-in screen with a code sent to the email on their account.</p>'
      : '<p class="error">Email sending is not configured — password-reset codes cannot be sent. Until the mail settings (SMTP_USER and SMTP_PASS) are added to the site environment in Netlify, the "Forgot password?" flow records the request but no email goes out, and a manager must reset passwords here under Staff &amp; roster instead.</p>'}
    <button class="btn primary" id="set-save">Save</button> <span id="set-msg" class="muted"></span>`;
  $('set-save').addEventListener('click', async () => {
    try {
      state.settings = await api('/settings', { method: 'PATCH', body: { alcohol_enabled: $('set-alcohol').checked, login_attempts: Number($('set-attempts').value), password_min_length: Number($('set-pwmin').value) } });
      $('set-msg').textContent = 'Saved.';
    } catch (e) { $('set-msg').textContent = e.message; }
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
        const nut = data.nutrition_enabled === false ? 'Nutrition display is turned off'
          : Object.keys(n).length ? `${n.calories != null ? `${n.calories} cal` : ''}${n.sodium_mg != null ? ` · sodium ${n.sodium_mg} mg` : ''}${n.sugar_g != null ? ` · sugar ${n.sugar_g} g` : ''}${n.protein_g != null ? ` · protein ${n.protein_g} g` : ''}` : 'Nutrition: not entered';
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
    await ensureMenuAll();
    $('po-results').innerHTML = rows.map((r) =>
      residentCard(r, `<button class="btn small primary" data-po-pick="${r.id}" data-name="${esc(r.first_name)} ${esc(r.last_name)}">Plan for this resident</button>`)).join('');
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
  $('po-menu').innerHTML = state.poMenu.map((i) => menuItemCard(i, `data-po-item="${i.id}"`)).join('');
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
    await ensureMenuAll();
    $('self-results').innerHTML = rows.map((r) =>
      residentCard(r, `<button class="btn small primary" data-self-pick="${r.id}" data-name="${esc(r.first_name)} ${esc(r.last_name)}">This is me</button>`)).join('');
    document.querySelectorAll('[data-self-pick]').forEach((b) => b.addEventListener('click', async () => {
      state.selfResident = { id: b.dataset.selfPick, name: b.dataset.name };
      state.selfCart = [];
      $('self-for').textContent = `Ordering for ${b.dataset.name}`;
      $('self-builder').hidden = false;
      await loadSelfMenu();
      renderSelfReview();
      checkSelfFeedback();
    }));
  }, 200);
});
async function loadSelfMenu() {
  const items = await api(`/menu?meal_period=${encodeURIComponent($('self-period').value)}`).catch(() => []);
  $('self-menu').innerHTML = items.map((i) => menuItemCard(i, `data-self-item="${i.id}" data-name="${esc(i.name)}"`)).join('');
  document.querySelectorAll('[data-self-item]').forEach((b) => b.addEventListener('click', () => {
    state.selfCart.push({ menu_item_id: b.dataset.selfItem, item_name: b.dataset.name, quantity: 1 });
    renderSelfReview();
  }));
}
$('self-period').addEventListener('change', () => { if (state.selfResident) loadSelfMenu(); });
// Wave 9: the only feedback prompt on the resident surfaces. After a
// resident's order has been served (kiosk) or delivered (in-room),
// this offers one tap to rate it, with an optional comment. It never
// appears for open orders — the API decides what is due.
async function checkSelfFeedback() {
  const box = $('self-feedback');
  if (!box || !state.selfResident || !feat('resident_feedback')) { if (box) box.innerHTML = ''; return; }
  const due = await api(`/residents/${state.selfResident.id}/feedback-due`).catch(() => null);
  if (!due || !due.order_id) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="fb-card"><h3>How was your ${esc(due.meal_period || 'meal')}?</h3>
    <p class="muted">Tap a face to rate the meal that was ${due.status === 'delivered' ? 'brought to your room' : 'served to you'}.</p>
    <div class="fb-faces">${RATING_FACES.map((f, i) => `<button class="fb-face big" data-self-rate="${i + 1}" title="${i + 1} of 5" aria-label="Rate ${i + 1} of 5">${f}</button>`).join('')}</div>
    <label>Anything to tell the kitchen? (optional)<input id="self-fb-comment" placeholder="Optional comment"></label>
    <p id="self-fb-msg" class="muted" role="status"></p></div>`;
  box.querySelectorAll('[data-self-rate]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await api(`/orders/${due.order_id}/feedback`, { method: 'POST', body: { rating: Number(b.dataset.selfRate), comment: $('self-fb-comment').value } });
      box.innerHTML = '<div class="fb-card"><h3>Thank you! 💚</h3><p class="muted">Your rating helps the kitchen team. It has been shared with the dining manager.</p></div>';
    } catch (e) { $('self-fb-msg').textContent = e.message; }
  }));
}
function renderSelfReview() {
  $('self-review').innerHTML = state.selfCart.length ? state.selfCart.map((c, i) =>
    `<div class="seat-chip"><span>${esc(c.item_name)} ×${c.quantity}</span><button class="btn small" data-self-del="${i}">Remove</button></div>`).join('')
    : '<p class="muted">Nothing added yet. Tap dishes to add them.</p>';
  document.querySelectorAll('[data-self-del]').forEach((b) => b.addEventListener('click', () => { state.selfCart.splice(Number(b.dataset.selfDel), 1); renderSelfReview(); }));
}
$('self-send').addEventListener('click', async () => {
  const btn = $('self-send');
  $('self-error').textContent = ''; $('self-msg').textContent = '';
  if (!state.selfCart.length) { $('self-error').textContent = 'Add at least one dish first.'; return; }
  setBusy(btn, true, 'Sending…');
  try {
    await api('/self-orders', { method: 'POST', body: { resident_id: state.selfResident.id, meal_period: $('self-period').value, mode: $('self-mode').value, items: state.selfCart.map((c) => ({ menu_item_id: c.menu_item_id, quantity: c.quantity })) } });
    state.selfCart = [];
    renderSelfReview();
    $('self-msg').textContent = $('self-mode').value === 'in_room'
      ? 'Thank you — your order is with the kitchen and will be brought to your room.'
      : 'Thank you — your order is with the kitchen.';
    checkSelfFeedback();
  } catch (e) {
    // No override exists on this channel by design: the resident is told
    // in plain words and a staff member helps (server-side hard stop).
    $('self-error').textContent = e.message;
  } finally { setBusy(btn, false); }
});

// Wave 12 hotfix: these three run last, after every handler —
// sign-in, setup, and password reset included — has attached above.
// Each is guarded on its own, so a failure in one (a preference the
// browser refused, a translation hiccup) can never stop the others
// or leave a rendered page with dead buttons: the failure this
// hotfix closes.
try { applyLang(); } catch { /* screen chrome stays in the default language */ }
try { applyLargeText(); } catch { /* the stored preference applies on the next load */ }
try { boot(); } catch { /* the handlers above are attached; sign-in still works */ }
