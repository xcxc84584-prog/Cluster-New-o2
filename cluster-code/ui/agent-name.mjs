import { $, esc, icon, UI } from './components.mjs';

const suffix = ' : New Agent';
const maxName = 120;
export function defaultAgentName(message) {
  const first = String(message ?? '').trim().replace(/\s+/gu, ' ');
  return first ? Array.from(first).slice(0,maxName-suffix.length).join('') + suffix : 'New Agent';
}
export function agentHeading(agent, t, dot) {
  return '<div class="tasktop"><span class="agentavatar">' + icon(agent.parent ? 'subagent' : 'agent') +
    '</span><button type="button" class="agent-name" data-agent-name="' + esc(agent.id) +
    '" aria-label="' + esc(t('renameAgent') + ': ' + agent.name) + '" title="' + esc(agent.name) +
    '" aria-keyshortcuts="Enter Space Shift+F10" aria-haspopup="dialog">' + esc(agent.name) +
    '</button>' + dot(agent) + '<span class="badge">' + esc(t('sim')) + '</span></div>';
}

// Long-press is measured on the original pointer and only opens on release;
// movement, multi-touch, cancellation, blur and navigation discard the press.
export function createAgentNameUI({t, getAgent, rename}) {
  let press = null, releaseClickUntil = 0;
  const cancel = () => { press = null; };
  function open(id) {
    const agent = getAgent(id);if (!agent) return;
    UI.modal(UI.title(esc(t('renameAgent'))) +
      '<form id="agentRenameForm" class="agent-rename-form"><label for="agentRenameInput">' +
      esc(t('agentName')) + '</label><input id="agentRenameInput" type="text" required maxlength="' +
      maxName + '" autocomplete="off"><div class="history-actions"><button type="button" class="choice" data-act="close">' +
      esc(t('cancel')) + '</button><button type="submit" class="choice">' + esc(t('save')) +
      '</button></div></form>');
    const form = $('#agentRenameForm'), input = $('#agentRenameInput');
    input.value = agent.name;
    form.onsubmit = e => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name || !getAgent(id)) return;
      UI.close();
      rename(id, Array.from(name).slice(0, maxName).join(''));
    };
    input.focus({preventScroll:true});input.select?.();
  }
  document.addEventListener('pointerdown', e => {
    releaseClickUntil=0;
    if(press && !e.isPrimary){cancel();return}
    cancel();
    const button = e.target.closest('[data-agent-name]');
    if (!button || !e.isPrimary || e.button !== 0) return;
    press={id:e.pointerId,x:e.clientX,y:e.clientY,at:performance.now(),pointerType:e.pointerType,button};
  },true);
  document.addEventListener('pointermove', e => {
    if (press?.id===e.pointerId && Math.hypot(e.clientX-press.x,e.clientY-press.y)>9) cancel();
  },true);
  document.addEventListener('pointerup', e => {
    if (press?.id!==e.pointerId) return;
    const state=press;cancel();
    if (performance.now()-state.at<520 || !state.button.isConnected || !state.button.contains(e.target)) return;
    e.preventDefault();
    // Touch browsers may deliver a delayed compatibility click after the
    // release, now targeting the modal backdrop. Consume only that gesture;
    // a new pointerdown immediately restores ordinary interaction.
    releaseClickUntil=performance.now()+800;
    setTimeout(()=>{if(state.button.isConnected)open(state.button.dataset.agentName)},0);
  },true);
  document.addEventListener('click',e=>{
    if(releaseClickUntil>performance.now() && e.detail!==0){
      releaseClickUntil=0;e.preventDefault();e.stopImmediatePropagation();
    }
  },true);
  document.addEventListener('pointercancel',cancel,true);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)cancel()});
  window.addEventListener('blur',cancel);
  document.addEventListener('contextmenu',e=>{
    const button=e.target.closest('[data-agent-name]');if(!button)return;
    e.preventDefault();
    if(press?.pointerType==='touch'||e.pointerType==='touch')return;
    if(e.button===2||e.pointerType==='mouse'){cancel();open(button.dataset.agentName)}
  });
  document.addEventListener('keydown',e=>{
    const button=e.target.closest('[data-agent-name]');if(!button?.dataset.agentName)return;
    if(['Enter',' ','ContextMenu'].includes(e.key)||e.shiftKey&&e.key==='F10'){
      e.preventDefault();cancel();open(button.dataset.agentName);
    }
  });
  return {open};
}
