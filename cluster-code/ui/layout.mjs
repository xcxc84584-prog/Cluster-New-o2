import { $, UI } from './components.mjs';
export function createLayout({
  store,
  layoutText,
  compact
}) {
  let toolbarCollapsed = store.get('toolbarCollapsed', false) === true,
    sidebarBeforeCollapse = !compact.matches;
  let sideHidden = compact.matches;
  function updateSideVisibility() {
    const show = !sideHidden && !toolbarCollapsed;
    document.body.classList.toggle('sidebar-open', show);
    $('#sidebar').classList.toggle('hidden', !show);
    $('#sidebar').inert = !show;
    $('#resize').inert = !show;
    $('#sideToggle').setAttribute('aria-expanded', String(show));
    $('#sideToggle').title = layoutText(show ? 3 : 4);
    $('#sideToggle').setAttribute('aria-label', layoutText(show ? 3 : 4));
    $('#backdrop').classList.toggle('show', show && compact.matches);
  }
  let sidePrefs = store.get('sideWidthRatios', {});
  if (!sidePrefs || typeof sidePrefs !== 'object') sidePrefs = {};
  let sideWidth = 288,
    sideGesture = null;
  const divider = $('#resize');
  const widthMode = () => compact.matches ? 'mobile' : 'desktop';
  function sideBounds() {
    const w = document.documentElement.clientWidth;
    const max = compact.matches ? Math.min(w * .85, w - 54) : Math.min(w * .60, w - 420);
    return {
      min: Math.min(compact.matches ? 170 : 210, Math.floor(max)),
      max: Math.floor(max)
    };
  }
  function setSideWidth(v, save = false) {
    const b = sideBounds();
    sideWidth = Math.round(Math.max(b.min, Math.min(b.max, v)));
    document.documentElement.style.setProperty('--side', sideWidth + 'px');
    divider.setAttribute('aria-valuemin', String(b.min));
    divider.setAttribute('aria-valuemax', String(b.max));
    divider.setAttribute('aria-valuenow', String(sideWidth));
    if (save) {
      sidePrefs[widthMode()] = sideWidth / document.documentElement.clientWidth;
      store.set('sideWidthRatios', sidePrefs);
    }
  }
  function fitSidebar() {
    const w = document.documentElement.clientWidth,
      ratio = sidePrefs[widthMode()];
    const initial = compact.matches ? Math.min(310, w * .78) : 288;
    setSideWidth(Number.isFinite(ratio) && ratio > 0 && ratio < 1 ? w * ratio : initial);
  }
  function finishResize(cancel = false) {
    if (!sideGesture) return;
    const g = sideGesture;
    sideGesture = null;
    if (divider.hasPointerCapture(g.id)) divider.releasePointerCapture(g.id);
    if (cancel) setSideWidth(g.width);else if (g.moved) setSideWidth(sideWidth, true);
    document.body.classList.remove('side-dragging');
  }
  divider.addEventListener('pointerdown', e => {
    if (sideHidden || toolbarCollapsed || sideGesture || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    divider.setPointerCapture(e.pointerId);
    sideGesture = {
      id: e.pointerId,
      start: e.clientX,
      width: sideWidth,
      moved: false
    };
    document.body.classList.add('side-dragging');
  });
  divider.addEventListener('pointermove', e => {
    const g = sideGesture;
    if (!g || g.id !== e.pointerId) return;
    const delta = e.clientX - g.start;
    if (Math.abs(delta) > 3) g.moved = true;
    if (g.moved) setSideWidth(g.width + delta);
  });
  divider.addEventListener('pointerup', e => {
    if (sideGesture?.id === e.pointerId) finishResize();
  });
  for (const event of ['pointercancel', 'lostpointercapture']) divider.addEventListener(event, e => {
    if (sideGesture?.id === e.pointerId) finishResize(true);
  });
  divider.addEventListener('dblclick', () => {
    if (!sideHidden && !toolbarCollapsed) setSideWidth(compact.matches ? Math.min(310, innerWidth * .78) : 288, true);
  });
  divider.addEventListener('keydown', e => {
    if (sideHidden || toolbarCollapsed || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const b = sideBounds();
    setSideWidth(e.key === 'Home' ? b.min : e.key === 'End' ? b.max : sideWidth + (e.key === 'ArrowRight' ? 16 : -16), true);
  });
  window.addEventListener('resize', () => {
    finishResize(true);
    fitSidebar();
    updateSideVisibility();
  });
  window.addEventListener('blur', () => finishResize(true));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) finishResize(true);
  });
  function applyToolbar() {
    document.body.classList.toggle('toolbar-collapsed', toolbarCollapsed);
    $('#toolbarClip').inert = toolbarCollapsed;
    $('#toolbarToggle').setAttribute('aria-expanded', String(!toolbarCollapsed));
    $('#toolbarToggle').title = layoutText(toolbarCollapsed ? 1 : 0);
    $('#toolbarToggle').setAttribute('aria-label', layoutText(toolbarCollapsed ? 1 : 0));
    updateSideVisibility();
  }
  function toggleToolbar() {
    finishResize(true);
    if (!toolbarCollapsed) {
      sidebarBeforeCollapse = !sideHidden;
      sideHidden = true;
      toolbarCollapsed = true;
      UI.close();
    } else {
      toolbarCollapsed = false;
      sideHidden = !sidebarBeforeCollapse;
    }
    store.set('toolbarCollapsed', toolbarCollapsed);
    store.set('sidebarBeforeCollapse', sidebarBeforeCollapse);
    applyToolbar();
  }
  $('#toolbarToggle').onclick = toggleToolbar;
  sidebarBeforeCollapse = store.get('sidebarBeforeCollapse', sidebarBeforeCollapse) === true;
  if (toolbarCollapsed) sideHidden = true;
  $('#sideToggle').onclick = () => {
    finishResize(true);
    sideHidden = !sideHidden;
    updateSideVisibility();
  };
  function hide() {
    finishResize(true);
    sideHidden = true;
    updateSideVisibility();
  }
  $('#backdrop').onclick = hide;
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !$('#overlay').classList.contains('show') && !$('#tools')?.classList.contains('open') && compact.matches && !sideHidden) {
      hide();
      $('#sideToggle').focus();
    }
  });
  fitSidebar();
  applyToolbar();
  return {
    hide,
    updateSideVisibility,
    localize: applyToolbar
  };
}
