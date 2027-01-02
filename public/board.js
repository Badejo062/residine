'use strict';
/* ResiDine dining-room menu board (Wave 7; presentation upgraded in
   Wave 8). A read-only wall display: it polls the public menu-board
   route (menu data only — the API never sends resident, order, or
   staff data to this page) and re-renders. The period being served
   now is spotlighted — larger, gold-ruled, with its own original
   ResiDine food illustration in the hero band — and the board cross-
   fades when the serving period changes. If the manager turns the
   menu board module off, the route answers 404 and this page says so
   plainly instead of showing a stale menu. */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Original illustrations generated for ResiDine and bundled locally.
const PERIOD_IMG = { breakfast: '/img/period-breakfast.webp', lunch: '/img/period-lunch.webp', dinner: '/img/period-dinner.webp' };
// [safe-storage:start]
// Wave 12 hotfix — safe device storage (the same helper as the main
// app): some browsers and webviews refuse localStorage outright, and
// a bare read here would kill the board the way it killed the
// sign-in page. When the real store throws, an in-memory map holds
// the preference for the session. Keys and values are unchanged.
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
let shownPeriod = null;

function currentPeriod(now = new Date()) {
  const mins = now.getHours() * 60 + now.getMinutes();
  if (mins < 10 * 60 + 30) return 'breakfast';
  if (mins < 15 * 60) return 'lunch';
  return 'dinner';
}

async function loadBoard() {
  const wrap = document.getElementById('board-periods');
  try {
    const res = await fetch('/api/public/menu-board');
    if (res.status === 404) {
      wrap.innerHTML = '<p style="font-size:1.5rem">The menu board is turned off right now. Please ask a staff member about today\'s menu.</p>';
      return;
    }
    if (!res.ok) throw new Error(`board ${res.status}`);
    const data = await res.json();
    document.getElementById('board-facility').textContent = `${data.facility_name} — Today's Menu`;
    document.getElementById('board-date').textContent = new Date(`${data.date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
    document.getElementById('board-demo').hidden = !data.demo_data;
    const now = currentPeriod();
    document.getElementById('board-now').textContent = `Now serving · ${now}${data.menu_source === 'cycle' && data.cycle_name ? ` · From the ${data.cycle_name} menu cycle` : ''}`;
    if (shownPeriod !== now) {
      shownPeriod = now;
      const hero = document.getElementById('board-hero-img');
      if (hero && PERIOD_IMG[now]) hero.src = PERIOD_IMG[now];
      wrap.classList.remove('board-fade');
      void wrap.offsetWidth; // restart the fade on a period change
      wrap.classList.add('board-fade');
    }
    const order = ['breakfast', 'lunch', 'dinner'].filter((p) => data.periods[p]);
    wrap.innerHTML = order.length ? order.map((p) => `
      <section class="board-period ${p === now ? 'now' : ''}">
        <img class="bp-img" src="${PERIOD_IMG[p]}" alt="" aria-hidden="true">
        <h2>${esc(p)}${p === now ? ' — now serving' : ''}</h2>
        ${data.periods[p].map((i) => `<div class="board-item ${i.is_86d ? 'soldout' : ''}">
          <span class="b-name">${esc(i.name)}</span>
          ${i.description ? `<span class="b-desc">${esc(i.description)}</span>` : ''}
          ${i.is_86d ? '<span class="b-tags">Sold out today</span>' : (i.allergen_tags && i.allergen_tags.length ? `<span class="b-tags">Contains: ${esc(i.allergen_tags.join(', '))}</span>` : '')}
        </div>`).join('')}
      </section>`).join('') : '<p style="font-size:1.5rem">No menu is published for today yet.</p>';
    // Phase 4 (RD-176): today's facility events, when there are
    // any. Event rows carry no resident data — the board's privacy
    // rule is unchanged.
    const evBox = document.getElementById('board-events');
    if (evBox) {
      const events = Array.isArray(data.events) ? data.events : [];
      evBox.hidden = events.length === 0;
      evBox.innerHTML = events.map((e) => `<div class="board-event"><strong>🎉 ${esc(e.title)}</strong>${e.meal_period ? ` · ${esc(e.meal_period)}` : ''}${e.venue ? ` · ${esc(e.venue)}` : ''}${e.note ? `<span> — ${esc(e.note)}</span>` : ''}</div>`).join('');
    }
    document.getElementById('board-foot').textContent =
      `Updated ${new Date(data.generated_at).toLocaleTimeString()}. Allergen tags are shown as entered by the dining team. Ask any staff member about a dish — they are glad to help.`;
  } catch {
    wrap.innerHTML = '<p style="font-size:1.5rem">The menu could not be loaded. Please ask a staff member about today\'s menu.</p>';
  }
}

// Wave 9: large-text mode, shared with the app through the same
// per-device preference (localStorage 'rd-large-text'). A display
// preference only — it changes nothing about the menu data.
function applyBoardText() {
  const large = storeGet('rd-large-text') === '1';
  document.body.classList.toggle('large-text', large);
  const btn = document.getElementById('board-text-toggle');
  if (btn) btn.textContent = large ? 'A− Regular text' : 'A+ Large text';
}
const boardTextBtn = document.getElementById('board-text-toggle');
if (boardTextBtn) boardTextBtn.addEventListener('click', () => {
  const large = storeGet('rd-large-text') === '1';
  storeSet('rd-large-text', large ? '0' : '1');
  applyBoardText();
});
applyBoardText();

loadBoard();
setInterval(loadBoard, 60000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
