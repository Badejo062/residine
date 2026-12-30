'use strict';
/* ResiDine dining-room menu board (Wave 7). A read-only wall display:
   it polls the public menu-board route (menu data only — the API never
   sends resident, order, or staff data to this page) and re-renders.
   If the manager turns the menu board module off, the route answers
   404 and this page says so plainly instead of showing a stale menu. */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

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
    const order = ['breakfast', 'lunch', 'dinner'].filter((p) => data.periods[p]);
    wrap.innerHTML = order.length ? order.map((p) => `
      <section class="board-period ${p === now ? 'now' : ''}">
        <h2>${p === now ? '▶ ' : ''}${esc(p)}${p === now ? ' — now serving' : ''}</h2>
        ${data.periods[p].map((i) => `<div class="board-item ${i.is_86d ? 'soldout' : ''}">
          <span class="b-name">${esc(i.name)}</span>
          ${i.description ? `<span class="b-desc">${esc(i.description)}</span>` : ''}
          ${i.is_86d ? '<span class="b-tags">Sold out today</span>' : (i.allergen_tags && i.allergen_tags.length ? `<span class="b-tags">Contains: ${esc(i.allergen_tags.join(', '))}</span>` : '')}
        </div>`).join('')}
      </section>`).join('') : '<p style="font-size:1.5rem">No menu is published for today yet.</p>';
    document.getElementById('board-foot').textContent =
      `Updated ${new Date(data.generated_at).toLocaleTimeString()}. Allergen tags are shown as entered by the dining team. Ask any staff member about a dish — they are glad to help.`;
  } catch {
    wrap.innerHTML = '<p style="font-size:1.5rem">The menu could not be loaded. Please ask a staff member about today\'s menu.</p>';
  }
}

loadBoard();
setInterval(loadBoard, 60000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
