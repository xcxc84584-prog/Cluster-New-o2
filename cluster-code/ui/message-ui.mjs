import { $, esc, icon, UI } from './components.mjs';
import { agentNameButton } from './agent-name.mjs';
import { buildNativeFilesZip } from './native-zip.mjs';

export function balancedRows(items, max=5) {
  const count=Math.ceil(items.length/max);
  if(!count)return [];
  const base=Math.floor(items.length/count), extra=items.length%count;
  let at=0;
  return Array.from({length:count},(_,i)=>{
    const size=base+(i<extra?1:0);
    const row=items.slice(at,at+size);at+=size;return row;
  });
}
export function messageText(message,t,L) {
  return message.text ?? (message.label ? t(message.label) : L(25)+' · '+L(message.stopped?22:21));
}
const attachmentNames=m=>m.files?.map(f=>f.name)||[];
const exportText=(m,t,L)=>[messageText(m,t,L),...attachmentNames(m).map(name=>'＋ '+name)].filter(Boolean).join('\n');
export function messageMarkup(m,agent,t,L,selection) {
  const text=messageText(m,t,L), files=attachmentNames(m);
  const head=m.role==='assistant'?'<div class="ai-message-head" title="'+esc(agent.name)+'">'+icon(agent.parent?'subagent':'agent')+
    agentNameButton(agent,t)+'<span>'+esc(t('agentId')+' '+agent.id)+'</span></div>':'';
  const checked=selection?.has(m.id);
  const select=selection?'<button type="button" class="message-select" data-act="pickMessage:'+esc(m.id)+'" aria-pressed="'+checked+'" aria-label="'+esc(t('historyCount').replace('{n}',checked?'1':'0'))+'">'+(checked?'✓':'')+'</button>':'';
  return '<div class="message-entry '+m.role+(selection?' selecting':'')+'">'+select+'<div class="message-content">'+head+'<div role="button" tabindex="0" aria-haspopup="dialog" aria-label="'+esc(t('messageActions'))+
    '" class="msg '+m.role+'" data-message-id="'+esc(m.id)+'">'+esc(text)+files.map(name=>'<div class="message-file">'+icon('clip')+'<span>'+esc(name)+'</span></div>').join('')+
    (m.favorite?'<span class="message-favorite" title="'+esc(t('favorite'))+'">'+icon('bookmark')+'</span>':'')+'</div></div></div>';
}
// Downloads use only browser-owned data and never upload. Object URLs are
// dropped after the native download has time to acquire its reference.
export function downloadLocal(blob,name) {
  const url=URL.createObjectURL(blob), a=document.createElement('a');
  a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export function createMessageUI({t,L,getMessage,changed,beginSelection,isSelecting,pick,toast}) {
  let press=null, releaseUntil=0;
  const cancel=()=>{press=null};
  const item=(glyph,label,action,disabled=false,pressed=null)=>'<button type="button" data-message-action="'+action+'" title="'+esc(label)+'"'+
    (disabled?' disabled':'')+(pressed!==null?' aria-pressed="'+pressed+'"':'')+'>'+icon(glyph)+'<span>'+esc(label)+'</span></button>';
  let target=null;
  function edit(m){
    const id=m.id;
    UI.modal(UI.title(esc(t('editMessage')))+'<form id="messageEditForm" class="agent-rename-form"><textarea id="messageEditText" rows="5" aria-label="'+esc(t('editMessage'))+
      '"></textarea><div class="history-actions"><button type="button" class="choice" data-act="close">'+esc(t('cancel'))+'</button><button class="choice" type="submit">'+esc(t('save'))+'</button></div></form>');
    const input=$('#messageEditText');input.value=messageText(m,t,L);input.focus();
    $('#messageEditForm').onsubmit=e=>{e.preventDefault();const latest=getMessage(id);if(!latest||(!input.value.trim()&&!latest.files?.length))return;latest.text=input.value;UI.close();changed()};
  }
  function open(id){
    const m=getMessage(id);if(!m||isSelecting())return;
    target={id,record:m};
    const options=[item('edit',t('editMessage'),'edit'),item('trash',t('historyDelete'),'delete'),item('download',t('downloadMessage'),'download'),
      item('bookmark',t('favorite'),'favorite',false,!!m.favorite),item('copy',t('copyMessage'),'copy')];
    UI.modal('<div class="message-ops">'+UI.title(esc(t('messageActions')))+'<div class="message-op-rows">'+balancedRows(options).map(row=>'<div class="message-op-row" style="--op-count:'+row.length+'">'+row.join('')+'</div>').join('')+'</div></div>');
  }
  document.addEventListener('pointerdown',e=>{
    releaseUntil=0;
    if(press&&!e.isPrimary){cancel();return}cancel();
    const node=e.target.closest('[data-message-id]');if(!node||isSelecting()||!e.isPrimary||e.button!==0)return;
    press={id:e.pointerId,node,x:e.clientX,y:e.clientY,at:performance.now(),type:e.pointerType};
  },true);
  document.addEventListener('pointermove',e=>{if(press?.id===e.pointerId&&Math.hypot(e.clientX-press.x,e.clientY-press.y)>9)cancel()},true);
  document.addEventListener('pointerup',e=>{
    if(press?.id!==e.pointerId)return;const state=press;cancel();
    if(!state.node.isConnected||!state.node.contains(e.target)||(state.type!=='mouse'&&performance.now()-state.at<520))return;
    e.preventDefault();releaseUntil=performance.now()+800;
    setTimeout(()=>{if(state.node.isConnected)open(state.node.dataset.messageId)},0);
  },true);
  document.addEventListener('click',e=>{
    if(releaseUntil>performance.now()&&(e.detail!==0||e.pointerType==='touch')){releaseUntil=0;e.preventDefault();e.stopImmediatePropagation()}
  },true);
  document.addEventListener('pointercancel',cancel,true);
  window.addEventListener('blur',cancel);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)cancel()});
  document.addEventListener('contextmenu',e=>{
    const node=e.target.closest('[data-message-id]');if(!node)return;e.preventDefault();
    if(press?.type==='touch'||e.pointerType==='touch')return;
    if(e.button===2||e.pointerType==='mouse'){cancel();open(node.dataset.messageId)}
  });
  document.addEventListener('keydown',e=>{
    const node=e.target.closest('[data-message-id]');if(!node?.dataset.messageId)return;
    if(['Enter',' ','ContextMenu'].includes(e.key)||(e.shiftKey&&e.key==='F10')){e.preventDefault();if(isSelecting())pick(node.dataset.messageId);else open(node.dataset.messageId)}
  });
  document.addEventListener('click',async e=>{
    const button=e.target.closest('[data-message-action]');if(!button?.dataset.messageAction||!target)return;
    const {id,record}=target,m=getMessage(id);if(m!==record){UI.close();return;}
    switch(button.dataset.messageAction) {
      case 'edit':edit(m);break;
      case 'delete':
      case 'download':UI.close();beginSelection(button.dataset.messageAction,id);break;
      case 'favorite':m.favorite=!m.favorite;UI.close();changed();break;
      case 'copy':
        try{await navigator.clipboard.writeText(exportText(m,t,L));toast(t('copiedMessage'));UI.close()}catch{toast(t('copyFailed'))}break;

    }
  });
  return {open};
}

// Same native-file semantics as Chat: one file retains its original type;
// multiple files (including text-only messages) form one collision-safe ZIP.
export async function downloadMessages(messages,t,L) {
  const files=[];
  for(const m of messages){
    const native=(m.files||[]).filter(f=>f.file);
    if(native.length)for(const f of native)files.push({name:f.name,blob:f.file});
    else if(messageText(m,t,L))files.push({name:'message-'+m.id+'.md',blob:new Blob([messageText(m,t,L)],{type:'text/markdown;charset=utf-8'})});
  }
  if(!files.length)return;
  if(files.length===1){downloadLocal(files[0].blob,files[0].name);return;}
  const zip=await buildNativeFilesZip(files.map(f=>({...f,size:f.blob.size})), f=>f.blob.stream());
  downloadLocal(zip,'Cluster-Code-Files.zip');
}
