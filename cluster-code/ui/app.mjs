import { $, esc, icon, UI } from './components.mjs';
import { translations, locales } from './locale.mjs';
import { createLayout } from './layout.mjs';
import { createAppearance } from './theme.mjs';
import { createBindings } from './bindings.mjs';
import { createHistoryUI } from './history.mjs';
import { composerMarkup, fitInput, observeInput, updateComposer } from './composer.mjs';
import {beginTask,finishTask,setWorkMode,enterConversation,leaveConversation,visibleParent} from './work-mode.mjs';
import {createMessageUI,messageMarkup,messageText,downloadLocal,downloadMessages} from './message-ui.mjs';
import { createAgentNameUI, defaultAgentName } from './agent-name.mjs';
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
for(const a of agents)a.workMode=true;
let side = 'agent',
  work = 'chat',
  agentId = 'main',
  opened = false,
  expanded = new Set(['main', 'a1', 'a2']),
  sheetHeight = 190;
const drafts = {},
  history = {},
  scrolls = {},
  attachments = {},
  clearedHistory = new Set(),
  samples = {}, views = {}, libraryQueries = new Map();
let messageSequence=0,toolMenu='main';
const nextMessage=()=>String(++messageSequence);
const viewOf=id=>views[id]||'chat';
const libraryKey=(id,view)=>JSON.stringify([id,view]);
const queryOf=(id,view)=>libraryQueries.get(libraryKey(id,view))||'';
const normalizeQuery=s=>String(s??'').normalize('NFKC').trim().toLowerCase();
const matchesQuery=(candidate,query)=>normalizeQuery(candidate).includes(normalizeQuery(query));
let selection=null, selectionBusy=false;
const nodeDot = a => '<span class="dot ' + a.status + '" title="' + esc(t(a.status === 'running' ? 'active' : a.status)) + '"></span>';
let toolbarLanguage, toolbarWork, toolbarView, toolbarAgent;
function renderToolbar() {
  const languageChanged = toolbarLanguage !== lang, view=work==='chat'?viewOf(agentId):'chat', library=work==='chat'&&view!=='chat';
  if (languageChanged || toolbarWork !== work || toolbarView!==view) {
    for (const [k, i] of [['past', 0], ['fresh', 1]]) $('#' + k).innerHTML = work === 'chat'&&!library ? UI.btn(k, L(i), k) : '';
  }
  if (languageChanged) {
    $('#workSwitch').innerHTML = [['chat','◫'],['editor','‹›'],['module','▦']].map(([k,i]) =>
      '<button data-work="' + k + '" title="' + esc(t(k)) + '" aria-label="' + esc(t(k)) + '">' + icon(i) + '</button>').join('');
    $('#sideTabs').innerHTML = [['agent','agent'],['files','▱'],['extensions','▦']].map(([k,i]) =>
      '<button data-side="' + k + '" title="' + esc(t(k)) + '">' + icon(i) + '<span class="ellipsis">' + esc(t(k)) + '</span></button>').join('');
  }
  for (const [host, key, value] of [['#workSwitch','work',work],['#sideTabs','side',side]]) {
    $(host).querySelectorAll('button').forEach(btn => {
      const active = btn.dataset[key] === value;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }
  const search=$('#librarySearch');search.hidden=!library;$('#workSwitch').hidden=library;
  $('.toolbar').classList.toggle('library-toolbar',library);
  if(library){
    const label=t(view==='images'?'imageLibrary':view==='documents'?'documentLibrary':'favoritesLibrary');
    search.placeholder=t('searchKeyword');search.setAttribute('aria-label',label+' · '+t('searchKeyword'));
    if(toolbarView!==view||toolbarAgent!==agentId||toolbarWork!==work)search.value=queryOf(agentId,view);
  }
  toolbarLanguage=lang;toolbarWork=work;toolbarView=view;toolbarAgent=agentId;
  $('#settings').title = t('settings');
  layout.localize();
}
function tree(parent = null, depth = 0) {
  return agents.filter(a => a.workMode && visibleParent(a,agents) === parent).map(a => {
    let children = agents.some(n => n.workMode && visibleParent(n,agents) === a.id);
    return '<div class="branch">' + '<span class="indent"></span>'.repeat(depth) + (children ? '<button class="chev" data-expand="' + a.id + '" aria-expanded="' + expanded.has(a.id) + '">' + (expanded.has(a.id) ? '⌄' : '›') + '</button>' : '<span class="chev"></span>') + '<button class="node ' + (work === 'chat' && agentId === a.id ? 'active' : '') + '" data-agent="' + a.id + '" aria-pressed="' + (work === 'chat' && agentId === a.id) + '" title="' + esc(a.name) + '">' + icon(a.parent ? 'subagent' : 'agent') + '<span class="ellipsis grow">' + esc(a.name) + '</span>' + nodeDot(a) + '</button></div>' + (children && expanded.has(a.id) ? tree(a.id, depth + 1) : '');
  }).join('');
}
function renderSide() {
  let prev = $('.tree')?.scrollTop || 0;
  let a = agents.filter(a => a.workMode && ['waiting', 'error'].includes(a.status));
  if (side === 'agent') {
    $('#sideBody').innerHTML = '<div class="sidehead"><span class="ellipsis">' + t('agent') + '</span><button class="iconbtn" data-binding title="' + bt(0) + '" aria-label="' + bt(0) + '">' + icon('link') + '</button><span class="grow"></span></div><div class="pending"><div class="sectionhead"><span class="grow">' + t('pending') + '</span><span class="count">' + a.length + '</span></div>' + (!a.length ? '<div class="small" style="padding:6px">' + t('noPending') + '</div>' : a.map(n => '<button class="node ' + (work === 'chat' && agentId === n.id ? 'active' : '') + '" data-agent="' + n.id + '" aria-pressed="' + (work === 'chat' && agentId === n.id) + '" title="' + esc(n.name) + ' · ' + t(n.status === 'waiting' ? 'authorization' : 'connection') + '">' + icon(n.parent ? 'subagent' : 'agent') + '<span class="grow ellipsis">' + esc(n.name) + '</span><span class="reason ellipsis">' + t(n.status === 'waiting' ? 'authorization' : 'connection') + '</span>' + nodeDot(n) + '</button>').join('')) + '</div><section class="sheet' + (opened ? ' expanded' : '') + '" id="sheet" style="--sheet-height:' + sheetHeight + 'px"><button class="sheethead" id="sheetHead" aria-controls="agentTree" aria-expanded="' + opened + '"><span class="handle"></span><span class="dot running"></span><span class="grow ellipsis" style="text-align:left">' + t('working') + '</span><span class="count">' + agents.filter(x => x.workMode&&x.status === 'running').length + '/' + agents.filter(a => a.workMode).length + '</span><span class="sheet-arrow">⌃</span></button><div class="tree" id="agentTree" ' + (opened ? '' : 'inert') + '>' + tree() + '</div></section>';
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
    if ($('.messages')&&viewOf(agentId)==='chat') scrolls[agentId] = $('.messages').scrollTop;
  }
}
function navigate(w, id) {
  if (w === work && (!id || id === agentId)) { if (id && compact.matches) layout.hide(); return; }
  remember();
  selection=null;
  if(work==='chat')leaveConversation(current());
  if (w !== work || id) {toolsOpen = false;toolMenu='main';}
  work = w;
  if (w === 'chat') {
    if(id)agentId=id;
    enterConversation(current());
    if(viewOf(agentId)!=='chat'){toolMenu='chat';toolsOpen=true;}
  }
  render();
  if (id && compact.matches) {
    layout.hide();
  }
}
function render() {
  renderToolbar();
  renderSide();
  if (work === 'chat') chat();
  else { releasePreviews();observeInput(null); $('#workspace').innerHTML = ''; sky(); }
  layout.updateSideVisibility();
}
function bindSheet() {
  const h = $('#sheetHead'), sheet = $('#sheet'), tree = $('#agentTree');
  let gesture = null, suppressClick = false;
  function apply() {
    sheet.style.setProperty('--sheet-height', sheetHeight + 'px');
    sheet.classList.toggle('expanded', opened);
    tree.inert = !opened;
    h.setAttribute('aria-expanded', String(opened));
  }
  h.onpointerdown = e => {
    if (e.button !== 0) return;
    suppressClick = false;
    gesture = { y:e.clientY, from:opened ? tree.clientHeight : 0, height:sheetHeight, open:opened, moved:false };
    h.setPointerCapture(e.pointerId);
  };
  h.onpointermove = e => {
    if (!gesture) return;
    const delta = gesture.y - e.clientY;
    if (!gesture.moved && Math.abs(delta) < 8) return;
    gesture.moved = true;
    sheet.classList.add('dragging', 'expanded');
    tree.inert = false;
    const max = Math.max(90, $('#sideBody').clientHeight * .65);
    sheet.style.setProperty('--sheet-height', Math.max(0, Math.min(max, gesture.from + delta)) + 'px');
  };
  function end(e, cancel = false) {
    if (!gesture) return;
    const g = gesture; gesture = null;
    if (g.moved || cancel) {
      suppressClick = true;
      if (cancel) { opened = g.open; sheetHeight = g.height; }
      else {
        const height = g.from + g.y - e.clientY;
        opened = height >= 60;
        if (opened) sheetHeight = Math.max(90, Math.min($('#sideBody').clientHeight * .65, height));
      }
      sheet.classList.remove('dragging');
      apply();
    }
  }
  h.onpointerup = e => end(e);
  h.onpointercancel = e => end(e, true);
  h.onlostpointercapture = e => end(e, true);
  h.onclick = () => {
    if (suppressClick) { suppressClick = false; return; }
    opened = !opened;
    apply();
  };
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
  } else if ('binding' in d) binding();
});
let enterSend = store.get('enter4', false),
  toolsOpen = false,
  full = false;

// UI fixtures and drafts live only for this page session.
const jobs = new Map();
const current = () => agents.find(a => a.id === agentId);
let roomSequence = 0;
function newRoom() {
  remember();
  let a = agents.find(a => a.id.startsWith('room') && !history[a.id]?.length && !drafts[a.id] && !attachments[a.id]?.length && !a.manualName && !a.workMode);
  if (!a) {
    a = {
      id: 'room' + (++roomSequence),
      name: defaultAgentName(),
      parent: null,
      status: 'idle',
      workMode:false,
      model: current().model
    };
    agents.push(a);
  }
  toolsOpen = false;
  navigate('chat', a.id);
  $('#draft')?.focus();
}
function historyRooms(ref) {
  return agents.filter(a => (!a.parent || history[a.id]?.length || !a.workMode || a.manualName) &&
    (!ref || a.id !== agentId) && (!a.id.startsWith('room') || history[a.id]?.length || a.manualName || a.workMode) &&
    (!clearedHistory.has(a.id) || history[a.id]?.length))
    .sort((a,b)=>(b.at||0)-(a.at||0)||(b.order||0)-(a.order||0));
}
function deleteHistory(ids) {
  const removed = new Set(ids);
  const activeRemoved = removed.has(agentId);
  for (const id of removed) {
    const a = agents.find(a => a.id === id);
    if (!a) continue;
    clearTimeout(jobs.get(id));
    jobs.delete(id);
    delete history[id];
    delete drafts[id];
    delete scrolls[id];
    delete attachments[id];delete samples[id];delete views[id];for(const view of ['images','documents','favorites'])libraryQueries.delete(libraryKey(id,view));
    // Demo chats may be removed; the configured Agent tree remains independent.
    if (id.startsWith('room')) agents.splice(agents.indexOf(a), 1);
    else { clearedHistory.add(id); delete a.at; }
  }
  if (activeRemoved) {
    selection=null;
    if (!current()) agentId = 'main';
    toolsOpen = false;toolMenu='main';
    render();
  } else renderSide();
  toast(t('historyDeleted'));
}
const roomHistory = createHistoryUI({ rooms:historyRooms, L, t, dot:nodeDot, remove:deleteHistory });
const roomList = ref => roomHistory.open(ref);
createAgentNameUI({t,getAgent:id=>work==='chat'&&agentId===id?current():null,rename:(id,name)=>{
  const a=agents.find(item=>item.id===id);if(!a)return;
  remember();a.name=name;a.manualName=true;render();
}});
function records(a){
  if(!samples[a.id]&&!a.id.startsWith('room')&&!clearedHistory.has(a.id)){
    samples[a.id]=[];
    if(a.id==='main')samples[a.id].push({id:nextMessage(),role:'user',label:'userTask'});
    samples[a.id].push({id:nextMessage(),role:'assistant',label:a.status==='waiting'?'waitMsg':a.status==='error'?'errorMsg':a.parent?'runMsg':'mainMsg'});
  }
  return [...(samples[a.id]||[]),...(history[a.id]||[])];
}
const getMessage=id=>work==='chat'?records(current()).find(m=>m.id===id):null;
const messageChanged=()=>{remember();chat()};
function selectable(){const all=records(current());return selection?.view==='favorites'?all.filter(m=>m.favorite&&matchesQuery([messageText(m,t,L),...(m.files||[]).map(f=>f.name)].join(' '),queryOf(agentId,'favorites'))):all}
function refreshSelection(){const top=$('.messages')?.scrollTop||0;remember();chat();$('.messages').scrollTop=top}
function beginSelection(mode,id){
  selection={room:agentId,view:viewOf(agentId),mode,ids:new Set([id])};
  refreshSelection();
}
function endSelection(){selection=null;refreshSelection()}
function selectionLabel(){return t(selection.mode==='delete'?'historyDelete':'downloadMessage')+' ('+selection.ids.size+')'}
function selectionBar(){
  if(!selection)return '';
  return '<div class="message-selection-bar" '+(selectionBusy?'inert':'')+'>'+UI.choice(t('cancel'),'cancelMessages')+UI.choice(t('historySelectAll'),'allMessages')+
    '<button class="choice '+(selection.mode==='delete'?'history-danger':'')+'" data-act="confirmMessages" '+(!selection.ids.size||selectionBusy?'disabled':'')+'>'+esc(selectionLabel())+'</button></div>';
}
async function commitSelection(snapshot){
  if(selection!==snapshot||selectionBusy||snapshot.room!==agentId)return;
  const items=selectable().filter(m=>snapshot.ids.has(m.id));
  if(!items.length)return;
  selectionBusy=true;UI.close();refreshSelection();
  try{
    if(snapshot.mode==='download')await downloadMessages(items,t,L);
    else if(snapshot.view==='favorites')for(const m of items)m.favorite=false;
    else {
      const ids=new Set(items.map(m=>m.id)),room=snapshot.room;
      for(const list of [samples[room],history[room]])if(list)for(let i=list.length-1;i>=0;i--)if(ids.has(list[i].id))list.splice(i,1);
    }
    if(selection===snapshot)endSelection();
  }catch{toast(t('batchFailed'))}
  finally{selectionBusy=false;if(selection)refreshSelection()}
}
createMessageUI({t,L,getMessage,changed:messageChanged,beginSelection,isSelecting:()=>!!selection,pick:id=>actions.pickMessage(id),toast});
let previews=[];
function releasePreviews(){for(const url of previews)URL.revokeObjectURL(url);previews=[]}
const isImage=f=>f.file?.type.startsWith('image/');
function libraryFiles(a,view){
  const q=queryOf(a.id,view);
  return records(a).flatMap(m=>m.files||[]).filter(f=>f.file&&(view==='images'?isImage(f):!isImage(f))&&matchesQuery(f.name,q));
}
function libraryMarkup(a,view){
  const all=records(a),q=queryOf(a.id,view);
  if(view==='favorites'){
    const favorites=all.filter(m=>m.favorite&&matchesQuery([messageText(m,t,L),...(m.files||[]).map(f=>f.name)].join(' '),q));
    return favorites.map(m=>messageMarkup(m,a,t,L,selection?.ids)).join('')||'<p class="small">'+esc(t(q?'noSearchResults':'empty'))+'</p>';
  }
  const files=libraryFiles(a,view);
  return '<div class="chat-library '+view+'">'+files.map((f,i)=>{
    let preview=icon(isImage(f)?'image':'document');
    if(isImage(f)){const url=URL.createObjectURL(f.file);previews.push(url);preview='<img src="'+esc(url)+'" loading="lazy" alt="">'}
    return '<button type="button" data-act="downloadFile:'+i+'" title="'+esc(f.name)+'" aria-label="'+esc(t('downloadMessage')+': '+f.name)+'">'+preview+'<span class="ellipsis">'+esc(f.name)+'</span></button>';
  }).join('')+'</div>'+(files.length?'':'<p class="small">'+esc(t(q?'noSearchResults':'empty'))+'</p>');
}
function refreshLibrary(){
  if(work!=='chat'||viewOf(agentId)==='chat')return;
  releasePreviews();
  const host=$('#libraryResults');if(host){host.innerHTML=libraryMarkup(current(),viewOf(agentId));$('.messages').scrollTop=0;}
}
function chat() {
  const a=current(),id=a.id,view=viewOf(id);
  renderToolbar();
  const pending=['waiting','error'].includes(a.status);
  releasePreviews();
  const content=view==='chat'?records(a).map(m=>messageMarkup(m,a,t,L,selection?.ids)).join('')+
    (pending&&!selection?UI.choice(t(a.status==='waiting'?'authorize':'retry'),'resolve'):''):libraryMarkup(a,view);
  $('#workspace').innerHTML='<div class="chat"><canvas id="sky" aria-hidden="true"></canvas><div class="messages"><div class="chatinner">'+
    (view==='chat'?content:'<div id="libraryResults">'+content+'</div>')+'</div></div>'+composerMarkup({t,L})+selectionBar()+'</div>';
  $('.composerwrap').hidden=!!selection;
  const input = $('#draft');
  input.value = drafts[id] || '';
  input.oninput = () => {
    drafts[id] = input.value;
    fitInput(input);
    composer();
  };
  input.onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing && !e.shiftKey && (enterSend || e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (input.value.trim() || attachments[id]?.length) post();
    }
  };
  $('#files').onchange = e => {
    (attachments[id] ??= []).push(...Array.from(e.target.files, file => ({name:file.name,file})));
    e.target.value = '';
    toolsOpen = false;
    composer();
  };
  input.oninput();
  observeInput(input);
  $('.messages').scrollTop = view==='chat'?(scrolls[id] ?? $('.messages').scrollHeight):0;
  sky();
}
function composer() {
  updateComposer({ attachments:attachments[agentId] || [], busy:jobs.has(agentId), toolsOpen, enterSend, workMode:current().workMode, toolMenu, chatView:viewOf(agentId), t, L });
}
function finish(a, stopped = false) {
  if (!jobs.has(a.id) || !history[a.id]) return;
  clearTimeout(jobs.get(a.id));
  jobs.delete(a.id);
  finishTask(a,stopped);
  history[a.id].push({id:nextMessage(),role:'assistant',stopped});
  renderSide();
  if (work === 'chat' && agentId === a.id) {
    remember();
    delete scrolls[a.id];
    chat();
  }
}
function post() {
  if(viewOf(agentId)!=='chat')return;
  const a=current(),id=a.id,text=$('#draft').value.trim(),files=attachments[id]||[],
    v=[text,...files.map(f=>'＋ '+f.name)].filter(Boolean).join('\n');
  if (!v) {
    if (jobs.has(id)) finish(a, true);
    return;
  }
  if (id.startsWith('room') && !history[id]?.length && !a.manualName) a.name = defaultAgentName(text||files[0]?.name||v);
  (history[id] ??= []).push({id:nextMessage(),role:'user',text,files:[...files]});
  a.at=Date.now();a.order=messageSequence;beginTask(a);
  drafts[id] = '';
  attachments[id] = [];
  delete scrolls[id];
  toolsOpen = false;toolMenu='main';
  if(a.workMode)opened = true;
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
  pickMessage:id=>{if(!selection||selectionBusy||!selectable().some(m=>m.id===id))return;selection.ids.has(id)?selection.ids.delete(id):selection.ids.add(id);refreshSelection()},
  cancelMessages:()=>{if(selection&&!selectionBusy)endSelection()},
  allMessages:()=>{if(!selection||selectionBusy)return;const ids=selectable().map(m=>m.id);selection.ids=ids.every(id=>selection.ids.has(id))?new Set():new Set(ids);refreshSelection()},
  confirmMessages:()=>{if(!selection||selectionBusy||!selection.ids.size)return;
    const snapshot=selection;
    const names=selectable().filter(m=>snapshot.ids.has(m.id)).slice(0,5).map(m=>(messageText(m,t,L)||m.files?.[0]?.name||'').split('\n')[0].slice(0,65));
    UI.modal(UI.title(esc(t(snapshot.mode==='delete'?'historyConfirm':'downloadMessage')))+'<p>'+esc(selectionLabel())+'</p><p class="selection-summary">'+names.map(esc).join('<br>')+'</p><div class="history-actions">'+UI.choice(t('cancel'),'close')+UI.choice(t(snapshot.mode==='delete'?'historyDelete':'downloadMessage'),'commitMessages')+'</div>');
    actions.commitMessages=()=>void commitSelection(snapshot);
  },
  past: () => roomList(),
  fresh: newRoom,
  tools: () => {
    if(!toolsOpen)toolMenu='main';
    toolsOpen = !toolsOpen;
    composer();
  },
  chatMenu:()=>{toolMenu='chat';toolsOpen=true;composer()},
  chatBack:()=>{selection=null;remember();views[agentId]='chat';toolMenu='main';toolsOpen=true;chat()},
  chatView:value=>{if(!['chat','images','documents','favorites'].includes(value))return;selection=null;remember();views[agentId]=value;toolMenu='chat';toolsOpen=true;chat()},
  workMode:()=>{const a=current();setWorkMode(a,!a.workMode);if(a.workMode)opened=true;renderSide();composer()},
  downloadFile:index=>{const view=viewOf(agentId);if(!['images','documents'].includes(view))return;
    const files=libraryFiles(current(),view);
    const f=files[Number(index)];if(f)downloadLocal(f.file,f.name);
  },
  file: () => $('#files').click(),
  enter: () => {
    enterSend = !enterSend;
    store.set('enter4', enterSend);
    composer();
  },
  submit: post,
  resolve: () => {
    const a=current();beginTask(a);records(a);(samples[a.id]??=[]).push({id:nextMessage(),role:'assistant',label:'runMsg'});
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
  ...roomHistory.actions,
  logout: () => {
    full = false;
    UI.modal(UI.title(L(23)) + UI.choice(L(24), 'close'));
  }
};
document.addEventListener('click', e => {
  let b = e.target.closest('[data-act]');
  const row=e.target.closest('[data-message-id]');
  if(selection&&row?.dataset.messageId&&!b){actions.pickMessage(row.dataset.messageId);return}
  if (b) {
    let [key, v] = b.dataset.act.split(':');
    actions[key]?.(v);
  }
});
document.addEventListener('pointerdown', e => {
  if (work === 'chat' && viewOf(agentId)==='chat' && toolsOpen && !e.target.closest('.composer-dock')) {
    toolsOpen = false;
    composer();
  }
});
$('#librarySearch').oninput=e=>{
  const view=viewOf(agentId);if(work!=='chat'||view==='chat')return;
  if(selection){selection=null;chat()}
  libraryQueries.set(libraryKey(agentId,view),e.target.value.slice(0,160));refreshLibrary();
};
$('#settings').onclick = ()=>{
  const setting=$('#settings');setting.classList.remove('gear-rotating');
  void setting.offsetWidth;setting.classList.add('gear-rotating');
  menu();
};
$('#overlay').onclick = e => {
  if (e.target === $('#overlay')) UI.close();
};
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if ($('#overlay').classList.contains('show')) UI.close();
    else if(selection){if(!selectionBusy)endSelection()}
    else if(work==='chat'&& viewOf(agentId)!=='chat'){actions.chatBack()}
    else if (toolsOpen && work === 'chat') { toolsOpen = false; composer(); $('[data-act=tools]').focus(); }
  }
});
document.querySelector('#settings .icon').outerHTML = icon('⚙');
document.querySelector('#sideToggle .icon').outerHTML = icon('▥');
apply();
render();
