import { $, esc, icon, UI } from './components.mjs';

// A standalone history panel: normal tap, hold to manage, select, confirm.
export function createHistoryUI({ rooms, L, t, dot, remove }) {
  let ref = false, query = '', managing = false, target = null, press = null, suppress = false;
  const selected = new Set();
  const text = key => t(key).replace('{n}', String(selected.size));
  const matches = () => rooms(ref).filter(a => a.name.toLowerCase().includes(query.toLowerCase()));
  const cancelPress = () => { clearTimeout(press?.timer); press = null; };

  // Keep a hold attached to its original pointer even when the dialog is
  // replaced. Never let the release activate a control in the new dialog.
  document.addEventListener('pointerdown', e => {
    if (press && !e.isPrimary) { clearTimeout(press.timer); press.invalid = true; return; }
    cancelPress();
    suppress = false;
    const row = e.target.closest('[data-history-room]');
    if (!row || ref || managing || e.button !== 0 || !e.isPrimary) return;
    const state = press = { id:e.pointerId, x:e.clientX, y:e.clientY, row, fired:false, invalid:false };
    state.timer = setTimeout(() => {
      if (press !== state || state.invalid || !row.isConnected || !$('#overlay').classList.contains('show')) return;
      state.fired = true;
      manage(row.dataset.historyRoom);
    }, 520);
  }, true);
  document.addEventListener('pointermove', e => {
    if (press?.id === e.pointerId && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 9) {
      clearTimeout(press.timer);
      press.invalid = true;
    }
  }, true);
  for (const event of ['pointerup','pointercancel']) document.addEventListener(event, e => {
    if (press?.id !== e.pointerId) return;
    suppress = press.fired || press.invalid || event === 'pointercancel';
    cancelPress();
  }, true);
  document.addEventListener('click', e => {
    if (e.detail !== 0 && (press?.fired || suppress)) {
      suppress = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
  document.addEventListener('contextmenu', e => {
    if (press?.fired) { e.preventDefault(); return; }
    const row = e.target.closest('[data-history-room]');
    if (!row || ref || managing) return;
    e.preventDefault();
    if (press?.invalid || press?.fired) return;
    if (press) { clearTimeout(press.timer); press.fired = true; }
    manage(row.dataset.historyRoom);
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancelPress(); });
  window.addEventListener('blur', cancelPress);
  document.addEventListener('keydown', e => {
    const row = e.target.closest('[data-history-room]');
    if (!row || ref || managing) return;
    if (e.key === 'ContextMenu' || e.key === 'Delete' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      manage(row.dataset.historyRoom);
    }
  });

  function update() {
    const arr = matches();
    $('#results').innerHTML = arr.map(a => {
      const active = selected.has(a.id);
      return '<button type="button" class="item history-row' + (managing && active ? ' selected' : '') +
        '" data-act="' + (ref ? 'ref:' : managing ? 'historySelect:' : 'go:') + esc(a.id) + '"' +
        (!ref && !managing ? ' data-history-room="' + esc(a.id) + '" aria-keyshortcuts="Shift+F10 Delete"' : '') +
        (managing ? ' aria-pressed="' + active + '"' : '') + ' title="' + esc(a.name) + '">' +
        (managing ? '<span class="history-circle" aria-hidden="true">' + (active ? '✓' : '') + '</span>' : icon('◫')) +
        '<span class="grow ellipsis">' + esc(a.name) + '</span>' + dot(a) + '</button>';
    }).join('') || '<p class="small">' + esc(t('empty')) + '</p>';
    if (managing) {
      $('#historyCount').textContent = text('historyCount');
      $('#historyAll').textContent = t(arr.length && arr.every(a => selected.has(a.id)) ? 'historyDeselectAll' : 'historySelectAll');
      $('#historyAll').disabled = !arr.length;
      $('#historyCommit').disabled = !selected.size;
    }
  }
  function list() {
    UI.modal(UI.title(L(ref ? 2 : 0)) +
      '<input type="search" id="filter" aria-label="' + esc(L(19)) + '" placeholder="' + esc(L(19)) + '">' +
      '<div id="results"></div>' + (managing ?
        '<div class="history-batch"><div class="row"><span id="historyCount" class="grow small" aria-live="polite"></span>' +
        '<button id="historyAll" data-act="historyAll" class="history-control"></button></div>' +
        '<div class="history-actions">' + UI.choice(t('historyCancelSelection'), 'historyCancel') +
        '<button class="choice history-danger" id="historyCommit" data-act="historyConfirm">' + esc(t('historyDelete')) + '</button></div></div>' :
        ref ? '' : '<p class="history-hint">' + esc(t('historyHint')) + '</p>'));
    $('#filter').value = query;
    $('#filter').oninput = e => { query = e.target.value; update(); };
    update();
  }
  function open(reference = false) {
    ref = reference; query = ''; managing = false; target = null; selected.clear();
    list();
  }
  function manage(id) {
    if (!matches().some(a => a.id === id)) return;
    target = id;
    UI.modal(UI.title(t('historyManage'), '', 'historyBack') +
      UI.item('trash', t('historyDelete'), 'historyBegin') +
      UI.choice(t('cancel'), 'historyBack'));
  }
  function begin() {
    if (!target) return;
    managing = true; selected.clear(); selected.add(target);
    list();
  }
  function confirm() {
    if (!managing || !selected.size) return;
    UI.modal(UI.title(t('historyConfirm'), '', 'historyBack') +
      '<p class="history-confirm-text">' + esc(text('historyDeleteText')) + '</p><div class="history-actions">' +
      UI.choice(t('cancel'), 'historyBack') + '<button class="choice history-danger" data-act="historyDelete">' +
      esc(t('historyConfirm')) + '</button></div>');
    $('[data-act=historyBack]')?.focus({preventScroll:true});
  }
  const actions = {
    historyBegin: begin,
    historyBack: list,
    historySelect(id) {
      if (!managing || !matches().some(a => a.id === id)) return;
      selected.has(id) ? selected.delete(id) : selected.add(id);
      update();
      $('[data-act="historySelect:' + id + '"]')?.focus({preventScroll:true});
    },
    historyAll() {
      if (!managing) return;
      const arr = matches(), all = arr.every(a => selected.has(a.id));
      arr.forEach(a => all ? selected.delete(a.id) : selected.add(a.id));
      update();
    },
    historyCancel() { managing = false; selected.clear(); list(); },
    historyConfirm: confirm,
    historyDelete() {
      if (!managing || !selected.size) return;
      remove([...selected]);
      managing = false; selected.clear(); target = null;
      list();
    }
  };
  return { open, actions };
}
