import { buildHistoryZip } from './history-zip.mjs';

const SIZE = 6;
const $ = id => document.getElementById(id);
const rows = () => $('historyList');
const pause = () => new Promise(resolve => setTimeout(resolve, 0));
const locale = lang => lang === 'zh' ? 'zh-TW' : lang;
const words = {
 zh:['聊天管理','刪除','下載','取消選取','全選','取消全選','已選取 {n} 項','確認刪除','確認下載','確定刪除 {n} 個聊天室？此操作無法復原。','將 {n} 個聊天室及附件打包為一份 ZIP。','載入更多','處理中…','無法完成操作。','已刪除聊天室','已準備 ZIP 下載'],
 en:['Manage chats','Delete','Download','Cancel selection','Select all','Deselect all','{n} selected','Confirm deletion','Confirm download','Delete {n} chats? This cannot be undone.','Download {n} chats and their attachments as a ZIP.','Load more','Working…','Unable to complete the operation.','Chats deleted','ZIP download prepared'],
 fr:['Gérer les chats','Supprimer','Télécharger','Annuler la sélection','Tout sélectionner','Tout désélectionner','{n} sélectionnés','Confirmer la suppression','Confirmer le téléchargement','Supprimer {n} chats ? Cette action est irréversible.','Télécharger {n} chats et leurs pièces jointes en ZIP.','Afficher plus','Traitement…','L’opération a échoué.','Chats supprimés','ZIP prêt au téléchargement'],
 ja:['チャット管理','削除','ダウンロード','選択を解除','すべて選択','全選択解除','{n} 件選択中','削除の確認','ダウンロード確認','{n} 件を削除しますか？復元できません。','添付を含む {n} 件を ZIP で保存します。','さらに表示','処理中…','操作を完了できませんでした。','チャットを削除しました','ZIP の準備ができました'],
 es:['Gestionar chats','Eliminar','Descargar','Cancelar selección','Seleccionar todo','Deseleccionar todo','{n} seleccionados','Confirmar eliminación','Confirmar descarga','¿Eliminar {n} chats? No se puede deshacer.','Descargar {n} chats y sus adjuntos en un ZIP.','Cargar más','Procesando…','No se pudo completar la operación.','Chats eliminados','ZIP listo para descargar'],
 hi:['चैट प्रबंधन','हटाएँ','डाउनलोड','चयन रद्द करें','सभी चुनें','सभी का चयन हटाएँ','{n} चयनित','हटाने की पुष्टि','डाउनलोड की पुष्टि','{n} चैट हटाएँ? यह वापस नहीं लिया जा सकता।','{n} चैट और उनके अटैचमेंट ZIP में डाउनलोड करें।','और लोड करें','प्रक्रिया चल रही है…','कार्रवाई पूरी नहीं हो सकी।','चैट हटाई गईं','ZIP डाउनलोड के लिए तैयार है'],
};
const layoutWords = {
 zh:['短按開啟 · 長按管理','重新命名','聊天室名稱','儲存'],
 en:['Tap to open · Hold to manage','Rename','Chat title','Save'],
 fr:['Appuyer pour ouvrir · Appui long pour gérer','Renommer','Titre du chat','Enregistrer'],
 ja:['タップで開く · 長押しで管理','名前を変更','チャット名','保存'],
 es:['Toca para abrir · Mantén pulsado para gestionar','Renombrar','Nombre del chat','Guardar'],
 hi:['खोलने के लिए टैप करें · प्रबंधन के लिए दबाए रखें','नाम बदलें','चैट का नाम','सहेजें'],
};
const zipLimit = {
 zh:'ZIP 已超過 100 MiB 或 10,000 個檔案，請分批下載。',
 en:'ZIP exceeds 100 MiB or 10,000 entries. Download a smaller batch.',
 fr:'Le ZIP dépasse 100 Mio ou 10 000 entrées. Réduisez la sélection.',
 ja:'ZIP が 100 MiB または 10,000 項目を超えました。選択を減らしてください。',
 es:'El ZIP supera 100 MiB o 10 000 entradas. Selecciona menos chats.',
 hi:'ZIP में 100 MiB या 10,000 प्रविष्टियों की सीमा पार हुई। कम चैट चुनें।',
};
const taskWords={
 zh:['上次保存：執行中','已保存檢查點','已完成','已停止'],
 en:['Last saved: running','Checkpoint saved','Completed','Stopped'],
 fr:['Dernier état : en cours','Point de reprise sauvegardé','Terminé','Arrêté'],
 ja:['保存時：実行中','チェックポイント保存済み','完了','停止'],
 es:['Último estado: en curso','Punto de control guardado','Completado','Detenido'],
 hi:['अंतिम स्थिति: चल रहा है','चेकपॉइंट सहेजा गया','पूर्ण','रुका'],
};
const taskStates=['RUNNING','CHECKPOINTED','COMPLETED','STOPPED'];
const keys = ['manage','delete','download','cancelSelection','all','none','count','confirmDelete','confirmDownload','deleteText','downloadText','more','working','failed','deleted','downloaded'];

export function createChatHistory({ state, language, t, icon, flush, openRoom, renameRoom, deleteRooms, busy, download, notice, audit, guard }) {
 const history = $('chatHistory'), menu = $('historyManage'), confirmation = $('historyConfirm');
 const rename = $('historyRenameDialog'), renameInput = $('historyRenameInput');
 const tags = [], selected = new Set();
 let filters = [], searchTimer = 0, renameError = '';
 let target, cursor, loading = false, complete = false, acting = false, mode = '', allCount = null, epoch = 0;
 const tabBusy={zh:'聊天室正由另一個分頁使用。',en:'The chat is open in another tab.',fr:'Le chat est ouvert dans un autre onglet.',ja:'チャットは別のタブで使用中です。',es:'El chat está abierto en otra pestaña.',hi:'चैट दूसरे टैब में खुली है।'};
 const w = (key, n) => key === 'tabBusy' ? tabBusy[language()] : key === 'zipLimit' ? zipLimit[language()] : (words[language()] || words.en)[keys.indexOf(key)].replace('{n}', String(n ?? ''));
 const say = key => { $('historyStatus').dataset.key = key || ''; $('historyStatus').textContent = key ? w(key) : ''; };
 const actionLabel = () => mode === 'delete' ? w('delete') : mode === 'download' ? w('download') + ' ZIP' : '';
 const visibleRows = () => Array.from(rows().querySelectorAll('.history-row'));
 const refreshes=new Map();
 function taskStatus(row,status){
  const badge=row.querySelector('.history-task-status'),n=taskStates.indexOf(status);
  badge.hidden=n<0;badge.textContent=n<0?'':(taskWords[language()]||taskWords.en)[n];
  row.dataset.taskStatus=n<0?'':status;
 }
 function refreshRoom(id){
  if(!history.open||!visibleRows().some(row=>row.dataset.room===id)||!state())return;
  const pending=refreshes.get(id);
  if(pending){pending.again=true;return;}
  const db=state(),token=epoch,slot={again:false};refreshes.set(id,slot);
  void (async()=>{
   try{
    do{
     slot.again=false;
     const summary=await db.summary(id);
     if(!history.open||token!==epoch||state()!==db)break;
     const row=visibleRows().find(row=>row.dataset.room===id);
     if(row&&summary)taskStatus(row,summary.taskStatus);
    }while(slot.again);
   }catch{}finally{if(refreshes.get(id)===slot)refreshes.delete(id);}
  })();
 }
 function controls() {
  const lock = acting || Boolean(mode);
  const type = $('historyType'), q = $('historyQuery'), start = $('historyStart'), end = $('historyEnd');
  const time = type.value === 'time';
  q.hidden = time; $('historyDates').hidden = !time;
  for (const input of [type, q, start, end]) input.disabled = lock;
  $('historyAdd').disabled = lock || (time ? (!start.value && !end.value) || Boolean(start.value && end.value && start.value > end.value) : !q.value.trim());
  const allShown = allCount !== null ? allCount > 0 && selected.size === allCount
   : complete && visibleRows().length > 0 && visibleRows().every(row => selected.has(row.dataset.room));
  $('historyBatch').hidden = !mode;
  $('historyHint').hidden = Boolean(mode);
  $('historyCount').textContent = w('count', selected.size);
  $('historyAll').textContent = w(allShown ? 'none' : 'all');
  $('historyAll').disabled = acting || (!visibleRows().length && complete);
  $('historyCancel').disabled = acting;
  $('historyCommit').disabled = acting || !selected.size;
  $('historyCommit').textContent = actionLabel();
  $('historyCommit').classList.toggle('history-danger', mode === 'delete');
  $('historyYes').disabled = $('historyNo').disabled = acting;
  $('historyClose').disabled = acting;
  for (const chip of $('historyTags').querySelectorAll('button')) chip.disabled = lock;
  for (const row of visibleRows()) {
   const on = selected.has(row.dataset.room);
   row.classList.toggle('history-selected', on);
   row.classList.toggle('history-target', !mode && (menu.open || rename.open) && target === row.dataset.room);
   row.disabled = acting;
   row.querySelector('.history-circle').hidden = !mode;
   row.querySelector('.history-circle').textContent = on ? '✓' : '';
   if (mode) row.setAttribute('aria-pressed', String(on)); else row.removeAttribute('aria-pressed');
  }
 }
 function renderTags() {
  $('historyTags').replaceChildren(...tags.map((tag, i) => {
   const chip = document.createElement('span'), x = document.createElement('button');
   chip.className = 'history-tag';
   chip.textContent = tag.type === 'keyword' ? tag.q : (tag.a || '…') + ' – ' + (tag.b || '…');
   x.type = 'button'; x.textContent = '×'; x.setAttribute('aria-label', t('close') + ': ' + chip.textContent);
   x.onclick = () => { if (!mode && !acting) { tags.splice(i, 1); reset(); } };
   chip.append(x); return chip;
  }));
 }
 function localize() {
  const l = language(), options = $('historyType').options;
  const labels = ({zh:['關鍵字','時間','新增搜尋標籤'],en:['Keyword','Date','Add filter'],fr:['Mot-clé','Date','Ajouter un filtre'],ja:['キーワード','日付','条件追加'],es:['Palabra','Fecha','Añadir filtro'],hi:['शब्द','तिथि','फ़िल्टर जोड़ें']})[l];
  options[0].textContent = labels[0]; options[1].textContent = labels[1];
  $('historyType').setAttribute('aria-label', labels[0] + ' / ' + labels[1]);
  $('historyAdd').title = labels[2]; $('historyAdd').setAttribute('aria-label', labels[2]);
  $('historyQuery').placeholder = t('searchChat'); $('historyQuery').setAttribute('aria-label', t('searchChat'));
  $('historyStart').setAttribute('aria-label', t('fromDate')); $('historyEnd').setAttribute('aria-label', t('toDate'));
  const [hint, renameLabel, titleLabel, saveLabel] = layoutWords[l] || layoutWords.en;
  $('historyHint').textContent = hint;
  $('historyManageTitle').textContent = w('manage');
  $('historyRename').innerHTML = icon('rename');
  $('historyRename').append(document.createTextNode(renameLabel));
  $('historyRenameTitle').textContent = renameLabel;
  $('historyRenameLabel').textContent = titleLabel;
  $('historyRenameSave').textContent = saveLabel;
  $('historyRenameCancel').textContent = t('cancel');
  $('historyRenameError').textContent = renameError ? w(renameError) : '';
  $('historyClose').setAttribute('aria-label', t('close'));
  $('historyClose').innerHTML = icon('close');
  $('historyDelete').innerHTML = icon('trash'); $('historyDelete').append(document.createTextNode(w('delete')));
  $('historyDownload').innerHTML = icon('download'); $('historyDownload').append(document.createTextNode(w('download')));
  $('historyCancel').textContent = w('cancelSelection'); $('historyNo').textContent = t('cancel');
  say($('historyStatus').dataset.key);
  for (const row of visibleRows()) {
   const time = row.querySelector('time');
   time.textContent = time.dateTime ? new Date(time.dateTime).toLocaleString(locale(l), {timeZone:'Asia/Taipei'}) : '—';
   if (row.dataset.untitled) row.querySelector('strong').textContent = t('chat');
   taskStatus(row,row.dataset.taskStatus);
  }
  const empty = rows().querySelector('.history-empty'); if (empty) empty.textContent = t('noChats');
  const more = rows().querySelector('.history-more'); if (more) more.textContent = w(loading ? 'working' : 'more');
  if (confirmation.open) updateConfirmation();
  renderTags(); controls();
 }
 function menuFor(id) {
  if (acting || mode || !history.open || menu.open) return false;
  if (busy()) { notice('runningChat'); return false; }
  target = id; guard.open(menu); controls(); return true;
 }
 function append(room) {
  const button = document.createElement('button'), circle = document.createElement('span'), content = document.createElement('span');
  const title = document.createElement('strong'), time = document.createElement('time');
  button.type = 'button'; button.className = 'history-row'; button.dataset.room = room.id;
  if (!room.title) button.dataset.untitled = 'true';
  circle.className = 'history-circle'; circle.hidden = !mode; circle.setAttribute('aria-hidden', 'true');
  content.className = 'history-content'; title.textContent = room.title || t('chat');
  time.dateTime = Number.isFinite(Date.parse(room.time)) ? room.time : '';
  time.textContent = time.dateTime ? new Date(time.dateTime).toLocaleString(locale(language()), {timeZone:'Asia/Taipei'}) : '—';
  if (room.title) title.title = room.title;
  const status=document.createElement('small');status.className='history-task-status';
  content.append(title,status); button.append(circle, content, time);taskStatus(button,room.taskStatus);
  guard.bind(button,{hold:()=>menuFor(room.id),canHold:()=>!mode&&!acting});
  button.onkeydown = e => {
   if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); menuFor(room.id); }
  };
  button.onclick = async e => {
   if (acting || menu.open) return;
   if (mode) { selected.has(room.id) ? selected.delete(room.id) : selected.add(room.id); controls(); return; }
   if (busy()) { notice('runningChat'); return; }
   acting = true; controls();
   try { if (!await openRoom(room.id)) throw Error('CHAT_OPEN_FAILED'); record('open', 'SUCCESS', 1); close(); }
   catch(e) { record('open', 'ERROR', 1); say(e.code==='CHAT_ROOM_BUSY'?'tabBusy':'failed'); }
   finally { acting = false; controls(); }
  };
  rows().append(button);
 }
 // Date filtering uses Taipei, as in the approved prototype. Text lookups use
 // encrypted search records, never room bodies or attachment bytes.
 async function* matching(after, filters, token) {
  const db = state(), query = filters.filter(x => x.type === 'keyword').map(x => x.q.toLowerCase());
  const dates = filters.filter(x => x.type === 'time');
  while (token === epoch) {
   const batch = await db.summaries(after, SIZE);
   if (token !== epoch || !batch.length) return;
   for (const row of batch) {
    after = row.cursor;
    if (dates.length) {
     const tm = Date.parse(row.time);
     if (!Number.isFinite(tm)) continue;
     const day = new Date(tm + 28800000).toISOString().slice(0, 10);
     if (!dates.every(x => (!x.a || day >= x.a) && (!x.b || day <= x.b))) continue;
    }
    if (query.length) {
     const terms = await db.terms(row.id) || [];
     if (!query.every(q => terms.some(s => s.includes(q)))) continue;
    }
    if (token !== epoch) return;
    yield row;
   }
   if (batch.length < SIZE) return;
   await pause();
  }
 }
 function pager() {
  rows().querySelector('.history-more')?.remove();
  if (complete) return;
  const more = document.createElement('button');
  more.type = 'button'; more.className = 'history-more'; more.textContent = w(loading ? 'working' : 'more');
  more.disabled = loading; more.onclick = () => loadNext(true); rows().append(more);
 }
 async function loadNext(focus = false) {
  if (loading || complete || acting || !history.open || !state()) return;
  const token = epoch; loading = true; pager();
  let first;
  try {
   const list = [];
   for await (const room of matching(cursor, filters, token)) {
    list.push(room);
    if (list.length === SIZE) break;
   }
   if (token !== epoch) return;
   if (list.length < SIZE) complete = true;
   const y = rows().scrollTop;
   rows().querySelector('.history-more')?.remove();
   const shown=new Set(visibleRows().map(row=>row.dataset.room));
   for (const room of list) {
    cursor=room.cursor;
    if(shown.has(room.id))continue;
    shown.add(room.id);append(room);first ||= rows().lastElementChild;
   }
   if (!visibleRows().length) {
    const empty = document.createElement('div'); empty.className = 'history-empty'; empty.textContent = t('noChats'); rows().append(empty);
   }
   rows().scrollTop = y;
  } catch { if (token === epoch) { record('load', 'ERROR', 0); say('failed'); } }
  finally {
   if (token === epoch) { loading = false; pager(); controls(); if (focus) (first || $('historyClose')).focus({preventScroll:true}); }
  }
 }
 function reset({ keepStatus = false } = {}) {
  clearTimeout(searchTimer); searchTimer = 0;
  const draft = draftFilter();
  filters = draft ? [...tags, draft] : tags.slice();
  epoch++; cursor = undefined; complete = false; loading = false; allCount = null;
  if (!keepStatus) say('');
  rows().replaceChildren(); rows().scrollTop = 0; renderTags(); controls(); void loadNext();
 }
 function draftFilter() {
  if ($('historyType').value === 'keyword') {
   const q = $('historyQuery').value.trim();
   return q ? {type:'keyword', q} : null;
  }
  const a = $('historyStart').value, b = $('historyEnd').value;
  return (a || b) && !(a && b && a>b) ? {type:'time', a, b} : null;
 }
 function add() {
  controls();
  const draft = draftFilter();
  if ($('historyAdd').disabled || !draft) return;
  tags.push(draft);
  for (const id of ['historyQuery','historyStart','historyEnd']) $(id).value = '';
  reset();
 }
 function queueSearch() {
  controls(); clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
   if (history.open && !mode && !acting && !menu.open && !rename.open) reset();
  }, 260);
 }
 function record(op, status, count, run) {
  try { audit({
   plugin_id:'chat',task_id:'chat.history.'+op,category:'EC',
   event_type:status === 'STARTED' ? 'TASK_START' : 'TASK_END', status,
   ...(run ? {chain_id:'CHAT_HISTORY_V15',chain_run_id:run.id,operation_id:run.id,
    duration_ms:Math.round(performance.now()-run.start)} : {}),
   message:status === 'ERROR' ? 'Chat history operation failed'
    : status === 'STARTED' ? 'Chat history operation started' : 'Chat history operation completed',
   ...(status === 'ERROR' ? {error_code:'CHAT_HISTORY_' + op.toUpperCase() + '_FAILED'} : {}),
   attributes:{source:'modules/chat/history.mjs',count}
  }); } catch { /* audit cannot rewrite operation result */ }
 }
 function endSelection() { mode = ''; selected.clear(); allCount = null; controls(); }
 function begin(op) {
  mode = op; selected.clear(); selected.add(target); allCount = null;
  menu.close(); say(''); controls(); $('historyAll').focus({preventScroll:true});
 }
 function updateConfirmation() {
  const key = mode === 'delete' ? 'confirmDelete' : 'confirmDownload';
  $('historyConfirmTitle').textContent = w(key); $('historyYes').textContent = w(key);
  $('historyConfirmText').textContent = w(mode === 'delete' ? 'deleteText' : 'downloadText', selected.size);
  $('historyYes').classList.toggle('history-danger', mode === 'delete');
 }
 function close() { clearTimeout(searchTimer); history.close(); epoch++; loading = false; endSelection(); }
 rows().addEventListener('scroll', () => {
  const box = rows();
  if (box.scrollHeight - box.scrollTop - box.clientHeight < 48) void loadNext();
 }, {passive:true});
 for (const id of ['historyQuery','historyType','historyStart','historyEnd']) $(id).oninput = queueSearch;
 $('historyQuery').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); add(); } };
 $('historyAdd').onclick = add;
 history.addEventListener('cancel', e => { e.preventDefault(); if (!acting) { if (mode) endSelection(); else close(); } });
 $('historyClose').onclick = () => { if (!acting) close(); };
 menu.addEventListener('close', controls);
 rename.addEventListener('close', () => {
  controls();
  if (history.open && !menu.open)
   (visibleRows().find(row => row.dataset.room === target) || $('historyClose')).focus({preventScroll:true});
 });
 $('historyRename').onclick = () => {
  if (acting || busy()) return;
  const row = visibleRows().find(row => row.dataset.room === target);
  if (!row) return;
  renameInput.value = row.dataset.untitled ? '' : row.querySelector('strong').textContent;
  renameError = ''; $('historyRenameError').textContent = '';
  $('historyRenameSave').disabled = !renameInput.value.trim();
  menu.close(); guard.open(rename);
 };
 renameInput.oninput = () => { $('historyRenameSave').disabled = !renameInput.value.trim(); };
 $('historyRenameCancel').onclick = () => rename.close();
 $('historyRenameForm').onsubmit = e => {
  e.preventDefault();
  void guard.process(rename, async () => {
   const title = renameInput.value.trim(), id = target;
   if (!title || acting || !history.open) return;
   acting = true; controls();
   const run = {id:crypto.randomUUID(),start:performance.now()};
   record('rename','STARTED',1,run);
   try {
    await flush(); await renameRoom(id,title);
    const row = visibleRows().find(row => row.dataset.room === id);
    if (row) {
     delete row.dataset.untitled;
     const text = row.querySelector('strong'); text.textContent = title; text.title = title;
    }
    record('rename','SUCCESS',1,run);
    rename.close();

   } catch (error) {
    record('rename','ERROR',1,run);
    renameError = error.code==='CHAT_ROOM_BUSY'?'tabBusy':'failed';
    $('historyRenameError').textContent = w(renameError);
   } finally {
    acting = false; controls();
    if (!rename.open && filters.some(x => x.type === 'keyword')) reset();
   }
  });
 };
 $('historyDelete').onclick = () => begin('delete');
 $('historyDownload').onclick = () => begin('download');
 $('historyCancel').onclick = () => { endSelection(); (visibleRows().find(r => r.dataset.room === target) || $('historyClose')).focus({preventScroll:true}); };
 $('historyAll').onclick = async () => {
  if (acting || !mode) return;
  acting = true; say('working'); controls();
  try {
   if (allCount && selected.size === allCount) { selected.clear(); say(''); return; }
   const ids = [];
   for await (const room of matching(undefined, filters, epoch)) ids.push(room.id);
   const deselect = ids.length > 0 && ids.every(id => selected.has(id));
   selected.clear(); allCount = ids.length;
   if (!deselect) for (const id of ids) selected.add(id);
   say('');
  } catch { record('select', 'ERROR', 0); say('failed'); }
  finally { acting = false; controls(); }
 };
 $('historyCommit').onclick = () => { if (selected.size && !acting) { updateConfirmation(); guard.open(confirmation); } };
 confirmation.addEventListener('cancel', e => { if (acting) e.preventDefault(); });
 $('historyNo').onclick = () => confirmation.close();
 $('historyYes').onclick = () => guard.process(confirmation,async () => {
  if (!selected.size || acting) return;
  const ids = [...selected], op = mode, db = state();
  const run = {id:crypto.randomUUID(),start:performance.now()};
  record(op,'STARTED',ids.length,run);
  acting = true; say('working'); controls();
  try {
   await flush();
   if (op === 'delete') {
    if (busy()) throw Error('CHAT_BUSY');
    await deleteRooms(ids);
   } else {
    async function* chosen() {
     for (const id of ids) {
      const room = await db.read(id,{streamAttachments:true});
      if (!room) throw Error('CHAT_NOT_FOUND');
      yield room;
     }
    }
    const archive = await buildHistoryZip(chosen(),{attachmentChunks:(room,file)=>db.fileChunks(room.id,file)});
    if (state() !== db) throw Error('CHAT_CLOSED');
    download(archive, 'Cluster-Chat-History.zip');
   }
   record(op, 'SUCCESS', ids.length, run);
   confirmation.close(); endSelection(); say(op === 'delete' ? 'deleted' : 'downloaded');
  } catch (error) {
   record(op, 'ERROR', ids.length, run); confirmation.close();
   say(error.code === 'CHAT_HISTORY_ZIP_TOO_LARGE' ? 'zipLimit' : error.code === 'CHAT_ROOM_BUSY' ? 'tabBusy' : 'failed');
  } finally {
   acting = false; controls();
   if (op === 'delete' && !mode) { reset({keepStatus:true}); $('historyClose').focus({preventScroll:true}); }
  }
 });
 return {
  localize,refreshRoom,
  async open() {
   if (!state() || acting || history.open) return;
   if (busy()) { notice('runningChat'); return; }
   guard.open(history); acting = true; controls(); say('working');
   try { await flush(); acting = false; reset(); }
   catch { acting = false; say('failed'); controls(); }
  }
 };
}
