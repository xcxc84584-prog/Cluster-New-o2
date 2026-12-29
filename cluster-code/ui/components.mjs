const $ = s => document.querySelector(s),
  esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[c]);
const paths = {
  '⚙': '<circle cx="12" cy="12" r="3"/><path d="m10 2-1 3-3 1-3-1-2 4 3 2v2l-3 2 2 4 3-1 3 1 1 3h4l1-3 3-1 3 1 2-4-3-2v-2l3-2-2-4-3 1-3-1-1-3z"/>',
  '◎': '<rect x="4" y="7" width="16" height="13" rx="3"/><path d="M12 3v4M8 12h.01M16 12h.01M9 16h6"/>',
  '◇': '<rect x="5" y="5" width="14" height="14" rx="3"/><path d="M9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3"/>',
  '◫': '<path d="M21 4H3v14h5l4 4v-4h9z"/>',
  '‹›': '<path d="m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"/>',
  '▦': '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  '▱': '<path d="M3 5h7l2 3h9v12H3z"/>',
  '▥': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  '+': '<path d="M12 5v14M5 12h14"/>',
  'link': '<path d="M10 13.5 14 9.5M8.8 15.2l-1.4 1.4a3.5 3.5 0 0 1-5-5l4.3-4.3a3.5 3.5 0 0 1 5 0M15.2 8.8l1.4-1.4a3.5 3.5 0 0 1 5 5l-4.3 4.3a3.5 3.5 0 0 1-5 0"/>',
  'key': '<circle cx="8" cy="8" r="5"/><path d="m12 12 9 9m-4-4 3-3"/>',
  'terminal': '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m6 8 4 4-4 4m7 0h5"/>',
  'palette': '<path d="M12 3a9 9 0 1 0 0 18h2a2 2 0 0 0 1-4c-1-1 0-3 2-3h2a3 3 0 0 0 3-3c0-5-5-8-10-8zM7 9h.01M12 7h.01M17 9h.01"/>',
  'language': '<path d="M3 5h12M9 2v3M5 5c0 6 4 9 10 12M13 5c0 6-4 9-10 12m12 4 4-10 4 10m-7-3h6"/>'
};
const icon = s => '<span class="icon" aria-hidden="true">' + (paths[s] ? '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">' + paths[s] + '</svg>' : s) + '</span>';
Object.entries({
  past: 'M3 4v6h6 M3 10a9 9 0 1 1 1 7 M12 7v5l4 2',
  fresh: 'M3 4h18v14H9l-5 4v-4H3z M12 7v8m-4-4h8',
  send: 'M3 3l18 9-18 9 4-9z M7 12h14',
  'arrow-right': 'M4 12h16m-7-7 7 7-7 7',
  stop: 'M6 6h12v12H6z',
  close: 'M6 6l12 12M6 18 18 6',
  clip: 'M20 10 10 20a6 6 0 0 1-8-8L12 2a4 4 0 0 1 6 6L8 18a2 2 0 0 1-3-3l9-9',
  enter: 'M20 5v10H4m5-5-5 5 5 5',
  shield: 'M12 2 3 6q0 12 9 16 9-4 9-16z M8 12l3 3 5-6',
  exit: 'M10 3H3v18h7m-2-9h13m-5-5 5 5-5 5',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 14h12l1-14M10 10v6m4-6v6',
  reset: 'M3 3v7h7 M3 10a9 9 0 1 1 1 7'
}).forEach(([k, v]) => paths[k] = '<path d="' + v + '"/>');
let modalOrigin = null;
const UI = {
  btn: (i, label, action, cls = 'iconbtn') => '<button class="' + cls + '" data-act="' + action + '" aria-label="' + esc(label) + '" title="' + esc(label) + '">' + icon(i) + '</button>',
  choice: (v, k, on = false) => '<button class="choice" data-act="' + k + '" aria-pressed="' + on + '">' + esc(v) + '</button>',
  title: (v, more = '', closeAction = 'close') => '<div class="row"><strong class="grow">' + v + '</strong>' + more + UI.btn('close', '×', closeAction) + '</div>',
  modal(html, menu = false) {
    const overlay = $('#overlay'), dialog = $('#settingsDialog'), active = document.activeElement;
    const replacing = overlay.classList.contains('show');
    if (!replacing) modalOrigin = active;
    const identity = replacing && dialog.contains?.(active) ? active?.dataset?.act : null;
    dialog.className = 'dialog' + (menu ? ' menu' : '');
    dialog.innerHTML = html;
    overlay.inert = false;
    overlay.setAttribute('aria-hidden', 'false');
    overlay.classList.add('show');
    // On a submenu refresh keep the activated control focused when it still exists.
    const next = identity && [...dialog.querySelectorAll('[data-act]')].find(b => b.dataset.act === identity);
    if (next) next.focus({preventScroll:true});
    else dialog.focus({preventScroll:true});
  },
  close() {
    const overlay = $('#overlay');
    if (!overlay.classList.contains('show')) return;
    overlay.classList.remove('show');
    overlay.inert = true;
    overlay.setAttribute('aria-hidden', 'true');
    if (modalOrigin?.isConnected && !modalOrigin.closest('[inert]')) modalOrigin.focus({preventScroll:true});
    modalOrigin = null;
    // Keep content until the next opening so CSS can animate the exit.
  },
  item: (i, v, k, extra = '') => '<button class="item" data-act="' + k + '">' + icon(i) + '<span class="grow ellipsis">' + esc(v) + '</span>' + extra + '</button>'
};
export { $, esc, icon, UI };
