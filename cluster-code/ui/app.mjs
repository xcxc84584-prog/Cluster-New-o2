import { $, esc, icon, UI } from './components.mjs';
import { translations, locales } from './locale.mjs';
import { createLayout } from './layout.mjs';
import { createAppearance } from './theme.mjs';
import { createBindings } from './bindings.mjs';
const store = {
  get(k, d) {
    try {
      return JSON.parse(localStorage.getItem('cluster-code.ui.' + k)) ?? d;
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem('cluster-code.ui.' + k, JSON.stringify(v));
    } catch {}
  }
};
let lang = store.get('lang', 'zh-TW');
if (!locales.includes(lang)) lang = 'zh-TW';
let copy = translations(lang);
const t = k => copy.t(k),
  L = i => copy.label(i),
  bt = i => copy.binding(i),
  layoutText = i => copy.layout(i);
const compact = matchMedia('(max-width:899px)');
const layout = createLayout({
  store,
  compact,
  layoutText
});
const {
  apply,
  sky,
  appearance,
  tune,
  actions: styleActions
} = createAppearance({
  store,
  L,
  t,
  language: () => lang
});
const binding = createBindings({
  bt,
  t,
  toast
});
const agents = [{
  id: 'main',
  name: 'Main Agent',
  parent: null,
  status: 'running',
  model: 'GPT-6.2 Sol'
}, {
  id: 'a1',
  name: 'Sub Agent 01',
  parent: 'main',
  status: 'running',
  model: 'GPT-6.2 Sol'
}, {
  id: 'a11',
  name: 'Sub Agent 01.1',
  parent: 'a1',
  status: 'running',
  model: 'GPT-6 Luna'
}, {
  id: 'a12',
  name: 'Sub Agent 01.2',
  parent: 'a1',
  status: 'waiting',
  model: 'GPT-6 Luna'
}, {
  id: 'a2',
  name: 'Sub Agent 02',
  parent: 'main',
  status: 'running',
  model: 'GPT-6.2 Sol'
}, {
  id: 'a21',
  name: 'Sub Agent 02.1',
  parent: 'a2',
  status: 'error',
  model: 'GPT-6 Luna'
}, {
  id: 'a3',
  name: 'Sub Agent 03',
  parent: 'main',
  status: 'running',
  model: 'GPT-6 Luna'
}];
let side = 'agent',
  work = 'chat',
  agentId = 'main',
  opened = false,
  expanded = new Set(['main', 'a1', 'a2']),
  sheetHeight = 190;
const drafts = {},
  history = {},
  scrolls = {},
  attachments = {};
let level = 'L3';
const nodeDot = a => '<span class="dot ' + a.status + '" title="' + esc(t(a.status === 'running' ? 'active' : a.status)) + '"></span>';
function renderToolbar() {
  for (const [k, i] of [['past', 0], ['fresh', 1]]) $('#' + k).innerHTML = work === 'chat' ? UI.btn(k, L(i), k) : '';
  $('#workSwitch').innerHTML = [['chat', '◫'], ['editor', '‹›'], ['module', '▦']].map(([k, i]) => '<button data-work="' + k + '" title="' + esc(t(k)) + '" aria-label="' + esc(t(k)) + '" class="' + (work === k ? 'active' : '') + '">' + icon(i) + '</button>').join('');
  $('#settings').title = t('settings');
  layout.localize();
  $('#sideTabs').innerHTML = [['agent', '◎'], ['files', '▱'], ['extensions', '▦']].map(([k, i]) => '<button data-side="' + k + '" class="' + (side === k ? 'active' : '') + '" title="' + esc(t(k)) + '">' + icon(i) + '<span class="ellipsis">' + esc(t(k)) + '</span></button>').join('');
}
function tree(parent = null, depth = 0) {
  return agents.filter(a => a.parent === parent && a.status !== 'idle').map(a => {
    let children = agents.some(n => n.parent === a.id);
    return '<div class="branch">' + '<span class="indent"></span>'.repeat(depth) + (children ? '<button class="chev" data-expand="' + a.id + '">' + (expanded.has(a.id) ? '⌄' : '›') + '</button>' : '<span class="chev"></span>') + '<button class="node ' + (work === 'chat' && agentId === a.id ? 'active' : '') + '" data-agent="' + a.id + '" title="' + esc(a.name) + '">' + icon(!a.parent ? '◎' : '◇') + '<span class="ellipsis grow">' + esc(a.name) + '</span>' + nodeDot(a) + '</button></div>' + (children && expanded.has(a.id) ? tree(a.id, depth + 1) : '');
  }).join('');
}
function renderSide() {
  let prev = $('.tree')?.scrollTop || 0;
  let a = agents.filter(a => ['waiting', 'error'].includes(a.status));
  if (side === 'agent') {
    $('#sideBody').innerHTML = '<div class="sidehead"><span class="ellipsis">' + t('agent') + '</span><button class="iconbtn" data-binding title="' + bt(0) + '" aria-label="' + bt(0) + '">' + icon('link') + '</button><span class="grow"></span><button class="iconbtn" data-config title="' + t('config') + '">' + icon('⚙') + '</button></div><div class="pending"><div class="sectionhead"><span class="grow">' + t('pending') + '</span><span class="count">' + a.length + '</span></div>' + (!a.length ? '<div class="small" style="padding:6px">' + t('noPending') + '</div>' : a.map(n => '<button class="node ' + (work === 'chat' && agentId === n.id ? 'active' : '') + '" data-agent="' + n.id + '" title="' + esc(n.name) + ' · ' + t(n.status === 'waiting' ? 'authorization' : 'connection') + '">' + icon('◇') + '<span class="grow ellipsis">' + esc(n.name) + '</span><span class="reason ellipsis">' + t(n.status === 'waiting' ? 'authorization' : 'connection') + '</span>' + nodeDot(n) + '</button>').join('')) + '</div><section class="sheet" id="sheet"><button class="sheethead" id="sheetHead"><span class="handle"></span><span class="dot running"></span><span class="grow ellipsis" style="text-align:left">' + t('working') + '</span><span class="count">' + agents.filter(x => x.status === 'running').length + '/' + agents.filter(a => a.status !== 'idle').length + '</span><span>' + (opened ? '⌄' : '⌃') + '</span></button><div class="tree" style="height:' + sheetHeight + 'px" ' + (opened ? '' : 'hidden') + '>' + tree() + '</div></section>';
    if ($('.tree')) $('.tree').scrollTop = prev;
    bindSheet();
  } else {
    $('#sideBody').innerHTML = '';
  }
}
function remember() {
  if (work === 'chat') {
    let input = $('#draft');
    if (input) drafts[agentId] = input.value;
    if ($('.messages')) scrolls[agentId] = $('.messages').scrollTop;
  }
}
function navigate(w, id) {
  remember();
  work = w;
  if (w === 'chat' && id) agentId = id;
  render();
  if (id && compact.matches) {
    layout.hide();
  }
}
function render() {
  renderToolbar();
  renderSide();
  if (work === 'chat') chat();else $('#workspace').innerHTML = '';
  layout.updateSideVisibility();
}
function bindSheet() {
  let h = $('#sheetHead');
  let start = null,
    moved = false;
  h.onpointerdown = e => {
    start = e.clientY;
    moved = false;
    h.setPointerCapture(e.pointerId);
  };
  h.onpointermove = e => {
    if (start === null) return;
    let delta = start - e.clientY;
    if (Math.abs(delta) > 8) {
      moved = true;
      const tr = $('.tree');
      opened = true;
      tr.hidden = false;
      tr.style.height = Math.max(0, Math.min($('#sideBody').clientHeight * .65, sheetHeight + delta)) + 'px';
    }
  };
  h.onpointerup = e => {
    if (start === null) return;
    let d = start - e.clientY;
    if (moved) {
      sheetHeight = Math.max(90, Math.min($('#sideBody').clientHeight * .65, sheetHeight + d));
      opened = d > -65 || sheetHeight > 110;
      renderSide();
    }
    start = null;
  };
  h.onpointercancel = () => {
    start = null;
  };
  h.onclick = () => {
    if (moved) {
      moved = false;
      return;
    }
    opened = !opened;
    renderSide();
  };
}
function settings() {
  const a = current();
  UI.modal(UI.title(t('agentConfig')) + '<div class="setting"><label>' + esc(a.name) + ' · ' + t('model') + '</label><select id="model">' + ['GPT-6.2 Sol', 'GPT-6 Luna', 'Custom'].map(m => '<option>' + m + '</option>').join('') + '</select></div><div class="setting"><label>' + t('level') + '</label><select id="level">' + ['L0', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L∞'].map(m => '<option>' + m + '</option>').join('') + '</select></div>');
  $('#model').value = a.model;
  $('#model').onchange = e => {
    a.model = e.target.value;
  };
  $('#level').value = level;
  $('#level').onchange = e => level = e.target.value;
}
let timer;
function toast(v) {
  $('#toast').textContent = v;
  $('#toast').classList.add('show');
  clearTimeout(timer);
  timer = setTimeout(() => $('#toast').classList.remove('show'), 1800);
}
document.addEventListener('click', e => {
  let b = e.target.closest('button');
  if (!b) return;
  let d = b.dataset;
  if (d.work) navigate(d.work);else if (d.side) {
    side = d.side;
    renderToolbar();
    renderSide();
  } else if (d.agent) navigate('chat', d.agent);else if (d.expand) {
    expanded.has(d.expand) ? expanded.delete(d.expand) : expanded.add(d.expand);
    renderSide();
  } else if ('binding' in d) binding();else if ('config' in d) settings(true);
});
let enterSend = store.get('enter4', false),
  toolsOpen = false,
  full = false;

// UI fixtures and drafts live only for this page session.
const jobs = new Map();
const current = () => agents.find(a => a.id === agentId);
function newRoom() {
  remember();
  let a = agents.find(a => a.id.startsWith('room') && !history[a.id]?.length && !drafts[a.id] && !attachments[a.id]?.length);
  if (!a) {
    a = {
      id: 'room' + Date.now(),
      name: L(1),
      parent: null,
      status: 'idle',
      model: current().model
    };
    agents.push(a);
  }
  toolsOpen = false;
  navigate('chat', a.id);
  $('#draft')?.focus();
}
function roomList(ref = false) {
  UI.modal(UI.title(L(ref ? 2 : 0)) + '<input type="text" id="filter" placeholder="' + L(19) + '"><div id="results"></div>');
  const list = () => {
    let arr = agents.filter(a => (!a.parent || history[a.id]?.length) && (!ref || a.id !== agentId) && (!a.id.startsWith('room') || history[a.id]?.length) && a.name.toLowerCase().includes($('#filter').value.toLowerCase())).sort((a, b) => (b.at || 0) - (a.at || 0));
    $('#results').innerHTML = arr.map(a => UI.item('◫', a.name, (ref ? 'ref:' : 'go:') + a.id, nodeDot(a))).join('') || '<p>' + t('empty') + '</p>';
  };
  $('#filter').oninput = list;
  list();
}
function chat() {
  const a = current(),
    id = a.id,
    isNew = id.startsWith('room'),
    pending = ['waiting', 'error'].includes(a.status);
  const msgs = (history[id] || []).map(m => typeof m === 'string' ? '<div class="msg user">' + esc(m) + '</div>' : '<div class="msg assistant">' + L(25) + ' · ' + L(m.stopped ? 22 : 21) + '</div>').join('');
  const sample = isNew ? '' : '<div class="tasktop">' + icon(a.parent ? '◇' : '◎') + '<strong>' + esc(a.name) + '</strong>' + nodeDot(a) + '<span class="badge">' + t('sim') + '</span></div>' + (a.id === 'main' ? '<div class="msg user">' + t('userTask') + '</div>' : '') + '<div class="msg assistant">' + t(pending ? a.status === 'waiting' ? 'waitMsg' : 'errorMsg' : a.parent ? 'runMsg' : 'mainMsg') + '</div>' + (pending ? UI.choice(t(a.status === 'waiting' ? 'authorize' : 'retry'), 'resolve') : '');
  $('#workspace').innerHTML = '<div class="chat"><canvas id="sky"></canvas><div class="messages"><div class="chatinner">' + sample + msgs + '</div></div><div class="composerwrap"><div id="chips"></div><div class="composer">' + UI.btn('+', t('attach'), 'tools', 'square') + '<textarea rows="1" id="draft" placeholder="' + L(20) + '"></textarea>' + UI.btn('send', t('send'), 'submit', 'square') + '</div><input hidden type="file" multiple id="files"><div id="tools"></div></div></div>';
  const input = $('#draft');
  input.value = drafts[id] || '';
  input.oninput = () => {
    drafts[id] = input.value;
    input.style.height = '44px';
    input.style.height = input.scrollHeight + 'px';
    composer();
  };
  input.onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing && !e.shiftKey && (enterSend || e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (input.value.trim() || attachments[id]?.length) post();
    }
  };
  $('#files').onchange = e => {
    (attachments[id] ??= []).push(...Array.from(e.target.files, f => f.name));
    e.target.value = '';
    composer();
  };
  input.oninput();
  $('.messages').scrollTop = scrolls[id] ?? $('.messages').scrollHeight;
  sky();
}
function composer() {
  const att = attachments[agentId] || [],
    busy = jobs.has(agentId),
    stop = busy && !$('#draft').value.trim() && !att.length;
  $('#chips').innerHTML = att.map((x, i) => '<button data-act="drop:' + i + '">' + esc(x) + ' ×</button>').join('');
  $('#chips').hidden = !att.length;
  $('.composer').classList.toggle('busy', busy);
  $('.composer').classList.toggle('open', toolsOpen);
  const b = $('[data-act=submit]');
  b.innerHTML = icon(stop ? 'stop' : 'send');
  b.title = stop ? L(22) : t('send');
  b.setAttribute('aria-label', b.title);
  $('[data-act=tools]').innerHTML = icon(toolsOpen ? 'close' : '+');
  $('#tools').hidden = !toolsOpen;
  $('#tools').innerHTML = [['clip', t('attach'), 'file'], ['◫', L(2), 'reference'], [enterSend ? 'send' : 'enter', L(enterSend ? 4 : 3), 'enter']].map(([i, v, k]) => '<button data-act="' + k + '">' + icon(i) + esc(v) + '</button>').join('');
}
function finish(a, stopped = false) {
  clearTimeout(jobs.get(a.id));
  jobs.delete(a.id);
  a.status = a.id.startsWith('room') ? 'idle' : 'running';
  history[a.id].push({
    stopped
  });
  renderSide();
  if (work === 'chat' && agentId === a.id) {
    remember();
    delete scrolls[a.id];
    chat();
  }
}
function post() {
  const a = current(),
    id = a.id,
    v = [$('#draft').value.trim(), ...(attachments[id] || []).map(f => '＋ ' + f)].filter(Boolean).join('\n');
  if (!v) {
    if (jobs.has(id)) finish(a, true);
    return;
  }
  if (id.startsWith('room') && !history[id]?.length) a.name = Array.from(v).slice(0, 42).join('');
  (history[id] ??= []).push(v);
  a.at = Date.now();
  a.status = 'running';
  drafts[id] = '';
  attachments[id] = [];
  delete scrolls[id];
  toolsOpen = false;
  opened = true;
  clearTimeout(jobs.get(id));
  jobs.set(id, setTimeout(() => finish(a), 15000));
  render();
  $('#draft')?.focus();
}
function menu() {
  UI.modal(UI.item('language', t('language'), 'language') + UI.item('palette', L(7), 'palette') + '<label class="item">' + icon('shield') + L(5) + '<input type="checkbox" id="full" ' + (full ? 'checked' : '') + '></label><hr style="border:0;border-top:1px solid var(--line)">' + UI.item('exit', L(6), 'logout', '<small>' + t('sim') + '</small>'), true);
  $('#full').onchange = e => {
    full = e.target.checked;
    toast(t('demoOnly'));
  };
}
const actions = {
  close: UI.close,
  past: () => roomList(),
  fresh: newRoom,
  tools: () => {
    toolsOpen = !toolsOpen;
    composer();
  },
  file: () => $('#files').click(),
  reference: () => roomList(true),
  enter: () => {
    enterSend = !enterSend;
    store.set('enter4', enterSend);
    composer();
  },
  submit: post,
  resolve: () => {
    current().status = 'running';
    remember();
    render();
  },
  drop: i => {
    attachments[agentId].splice(+i, 1);
    composer();
  },
  go: id => {
    UI.close();
    navigate('chat', id);
  },
  ref: id => {
    (attachments[agentId] ??= []).push(L(2) + ' · ' + agents.find(a => a.id === id).name);
    UI.close();
    composer();
  },
  language: () => UI.modal(UI.title(t('language')) + '<div class="grid duo">' + ['繁體中文', 'English', 'Français', '日本語', 'Español', 'हिन्दी'].map((v, i) => UI.choice(v, 'lang:' + i, locales[i] === lang)).join('') + '</div>'),
  lang: i => {
    remember();
    lang = locales[i];
    copy = translations(lang);
    apply();
    render();
    UI.close();
  },
  palette: () => appearance(),
  styles: () => appearance(true),
  custom: () => appearance(false, true),
  tune: () => tune(),
  resetStyle: () => tune(true),
  ...styleActions,
  logout: () => {
    full = false;
    UI.modal(UI.title(L(23)) + UI.choice(L(24), 'close'));
  }
};
document.addEventListener('click', e => {
  let b = e.target.closest('[data-act]');
  if (b) {
    let [key, v] = b.dataset.act.split(':');
    actions[key]?.(v);
  }
});
$('#settings').onclick = menu;
$('#overlay').onclick = e => {
  if (e.target === $('#overlay')) UI.close();
};
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') UI.close();
});
document.querySelector('#settings .icon').outerHTML = icon('⚙');
document.querySelector('#sideToggle .icon').outerHTML = icon('▥');
apply();
render();
