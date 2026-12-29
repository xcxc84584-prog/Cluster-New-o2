import { $, UI, icon, esc } from './components.mjs';

// Layout and control presentation only. All chat data and actions remain in app state.
export function composerMarkup({ t, L }) {
  return '<div class="composerwrap"><div class="composer-dock">' +
    '<div class="composer"><div id="chips"></div><div class="compose-row">' + UI.btn('+', t('attach'), 'tools', 'square') +
    '<textarea rows="1" id="draft" placeholder="' + esc(L(20)) + '" aria-label="' + esc(L(20)) + '"></textarea>' +
    UI.btn('send', t('send'), 'submit', 'square') +
    '</div></div><div id="tools" role="group" inert aria-hidden="true"></div><input hidden type="file" multiple id="files"></div></div>';
}
export function fitInput(input) {
  // Reset to intrinsic height before reading scrollHeight, including when text is deleted.
  input.style.height = 'auto';
  input.style.height = input.scrollHeight + 'px';
}
let inputObserver;
export function observeInput(input) {
  inputObserver?.disconnect();
  inputObserver = null;
  if (!input || typeof ResizeObserver === 'undefined') return;
  let width = input.clientWidth;
  inputObserver = new ResizeObserver(() => {
    if (input.clientWidth !== width) {
      width = input.clientWidth;
      fitInput(input);
    }
  });
  inputObserver.observe(input);
}
const lastMarkup = new WeakMap();
function setMarkup(node, html) {
  if (lastMarkup.get(node) === html) return false;
  node.innerHTML = html;
  lastMarkup.set(node, html);
  return true;
}
export function updateComposer({ attachments, busy, toolsOpen, enterSend, workMode=false, toolMenu='main', chatView='chat', t, L }) {
  const draft = $('#draft');
  const stop = busy && !draft.value.trim() && !attachments.length;
  const chips = $('#chips');
  $('.composer').hidden = chatView!=='chat';
  setMarkup(chips, attachments.map((f, i) => {const x=typeof f==='string'?f:f.name;return '<button data-act="drop:' + i + '" title="' + esc(x) + '" aria-label="' + esc(t('removeAttachment') + ': ' + x) + '"><span class="chip-name">' + esc(x) + '</span>' + icon('close') + '</button>'}).join(''));
  chips.hidden = !attachments.length;
  $('.composer').classList.toggle('busy', busy);
  $('.composer').classList.toggle('open', toolsOpen);
  const submit = $('[data-act=submit]');
  setMarkup(submit, icon(stop ? 'stop' : 'send'));
  const hasDraft=!!draft.value.trim() || attachments.length>0;
  submit.disabled = !busy && !hasDraft;
  submit.classList.toggle('ready', hasDraft);
  submit.classList.toggle('live-inject', busy && hasDraft);
  submit.classList.toggle('stopping', stop);
  submit.title = stop ? L(22) : t('send');
  submit.setAttribute('aria-label', submit.title);
  // Preserve the same plus icon and rotate it via CSS on expansion.
  const toggle = $('[data-act=tools]');
  toggle.setAttribute('aria-controls', 'tools');
  toggle.setAttribute('aria-expanded', String(toolsOpen));
  const tools = $('#tools');
  tools.inert = !toolsOpen;
  tools.setAttribute('aria-hidden', String(!toolsOpen));
  tools.classList.toggle('open', toolsOpen);
  const options = toolMenu==='chat'
    ? [['back',t('toolBack'),'chatBack'],['◫',L(2),'chatView:chat',chatView==='chat'],
       ['image',t('imageLibrary'),'chatView:images',chatView==='images'],['document',t('documentLibrary'),'chatView:documents',chatView==='documents'],
       ['bookmark',t('favoritesLibrary'),'chatView:favorites',chatView==='favorites']]
    : [['clip',t('attach'),'file'],['◫',L(2),'chatMenu'],['link',t('referenceChat'),'reference'],
       [workMode?'work':'general',t(workMode?'workMode':'generalMode'),'workMode',workMode],
       [enterSend?'arrow-right':'enter',L(enterSend?4:3),'enter',enterSend]];
  tools.style.setProperty('--tool-count', String(options.length));
  // Replace only if labels or mode change. No control nodes are replaced on keystrokes.
  const active = document.activeElement;
  const focusedAction = tools.contains?.(active) ? active?.dataset?.act : null;
  const changed = setMarkup(tools, options.map(([i, v, k, flag]) =>
    '<button data-act="' + k + '" title="' + esc(v) + '" aria-label="' + esc(v) + '"' +
    (flag!==undefined ? ' aria-pressed="' + flag + '"' : '') + '>' +
    icon(i) + '<span>' + esc(v) + '</span></button>').join(''));
  if (changed && focusedAction && toolsOpen) {
    [...tools.querySelectorAll('button')].find(b => b.dataset.act === focusedAction)?.focus({preventScroll:true});
  }
}
