// Mind Map Note V2: account-scoped local projects; editor remains intentionally blank.
import {showPermissionEditor,permissionSlidersIcon} from '../permission-registry/panel.mjs';
import {createPermissionRegistry,encodeHex} from '../permission-registry/index.mjs';
import {openPermissionStorage} from '../permission-registry/storage.mjs';
import {listNoteIds,noteResource} from './cli.mjs';
import {openRecycleManager} from './recycle-ui.mjs';
import {attachMapCanvas} from './canvas.mjs';
import {createBackupUI,backupText} from './backup-ui.mjs';
import {observeActionGrid} from '../chat/modal-interaction.mjs';
import {NOTE_LOADING as policy,openDb,readIndexState,readProject,createProject,manageProject,migrateLegacy,migrateIndexBatch,makeSearchPlan,normalizeNoteQuery,loadPage,orderKey,waitTurn} from './loading.mjs';
const instances=new WeakMap();
const labels={
 recycle:['回收站','Recycle bin','Corbeille','ごみ箱','Papelera','रीसायकल बिन'],
 permission:['權限','Permissions','Droits','権限','Permisos','अनुमतियाँ'],
 unify:['權限統一','Unify permissions','Unifier les droits','権限統一','Unificar permisos','अनुमतियाँ एक करें'],
 intro:['選擇專案以進入心智圖編輯區','Select a project to open the mind map editor','Sélectionnez un projet pour ouvrir l’éditeur','プロジェクトを選択してマインドマップを開く','Selecciona un proyecto para abrir el editor','संपादक खोलने के लिए प्रोजेक्ट चुनें'],
 search:['搜尋筆記專案…','Search note projects…','Rechercher des projets…','ノートを検索…','Buscar proyectos…','नोट प्रोजेक्ट खोजें…'],
 loading:['載入中…','Loading…','Chargement…','読み込み中…','Cargando…','लोड हो रहा है…'],
 initFailed:['本機筆記暫時無法讀取，資料不會被清除。請重試。','Local notes are temporarily unavailable. Nothing was erased. Retry.','Notes locales temporairement indisponibles. Rien n’a été effacé. Réessayez.','ローカルノートを読み込めません。データは消去されていません。再試行してください。','Notas locales temporalmente no disponibles. No se borró nada. Reintenta.','स्थानीय नोट अभी उपलब्ध नहीं हैं। कुछ मिटाया नहीं गया। फिर प्रयास करें।'],
 retry:['重新載入筆記','Retry loading notes','Recharger les notes','ノートを再読み込み','Recargar notas','नोट फिर लोड करें'],
 indexing:['正在建立搜尋索引…','Building search index…','Indexation en cours…','検索インデックスを作成中…','Creando índice de búsqueda…','खोज सूचकांक बन रहा है…'],
 noMatch:['沒有符合的筆記','No matching notes','Aucun résultat','該当するノートなし','No hay resultados','कोई मेल नहीं'],
 local:['本機筆記','Local note','Note locale','ローカルノート','Nota local','स्थानीय नोट'],
 manage:['筆記管理','Note management','Gestion des notes','ノート管理','Gestionar notas','नोट प्रबंधन'],
 rename:['重新命名','Rename','Renommer','名前を変更','Renombrar','नाम बदलें'],
 delete:['刪除','Delete','Supprimer','削除','Eliminar','हटाएँ'],
 confirmDelete:['確認刪除此筆記？','Delete this note?','Supprimer cette note ?','このノートを削除しますか？','¿Eliminar esta nota?','यह नोट हटाएँ?'],
 close:['關閉','Close','Fermer','閉じる','Cerrar','बंद करें'],
 stale:['筆記已在其他分頁變更，請重新選取。','This note changed in another tab. Select it again.','Cette note a changé dans un autre onglet. Sélectionnez-la à nouveau.','別のタブで変更されました。選び直してください。','La nota cambió en otra pestaña. Selecciónala de nuevo.','नोट दूसरे टैब में बदला है। फिर से चुनें।'],
 title:['我的筆記','My notes','Mes notes','マイノート','Mis notas','मेरे नोट्स'],
 create:['建立筆記','Create note','Créer une note','ノートを作成','Crear nota','नोट बनाएँ'],
 name:['筆記名稱','Note name','Nom de la note','ノート名','Nombre de la nota','नोट का नाम'],
 cancel:['取消','Cancel','Annuler','キャンセル','Cancelar','रद्द करें'],
 empty:['尚未建立筆記','No notes yet','Aucune note','ノートはまだありません','Aún no hay notas','अभी कोई नोट नहीं'],
 error:['無法儲存筆記，請檢查瀏覽器儲存空間。','Unable to save note. Check browser storage.','Enregistrement impossible.','保存できません。','No se pudo guardar.','नोट सहेजा नहीं जा सका।'],
 warningTitle:['資料遺失風險','Data loss risk','Risque de perte de données','データ消失のリスク','Riesgo de pérdida de datos','डेटा खोने का जोखिम'],
 warning:['資料僅儲存於此裝置的瀏覽器，可能存在資料遺失風險。若需要確保資料的完整性與可用性，請使用內建相關功能儲存至所需空間。','Notes are stored only in this device’s browser and may be lost. To ensure integrity and availability, use the built-in features to save them to your chosen location.','Les notes sont stockées uniquement dans le navigateur de cet appareil et peuvent être perdues. Pour garantir leur intégrité et leur disponibilité, utilisez les fonctions intégrées pour les enregistrer à l’emplacement souhaité.','ノートはこの端末のブラウザーにのみ保存され、失われる可能性があります。完全性と可用性を確保するには、内蔵機能を使用して希望する場所に保存してください。','Las notas solo se guardan en el navegador de este dispositivo y podrían perderse. Para garantizar su integridad y disponibilidad, utilice las funciones integradas para guardarlas donde desee.','नोट केवल इस डिवाइस के ब्राउज़र में सहेजे जाते हैं और खो सकते हैं। डेटा की अखंडता और उपलब्धता के लिए अंतर्निहित सुविधाओं का उपयोग करके अपनी पसंद के स्थान पर सहेजें।']
};
const tr=(key,lang)=>labels[key]?.[Math.max(0,Math.min(5,Number(lang)||0))]||key;
const icon=(path)=>'<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+path+'</svg>';
const plus=icon('<path d="M12 5v14M5 12h14"/>');
const trash=icon('<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14"/>');
const rename=icon('<path d="M3 5h13l5 7-5 7H3z M8 9h4m-2 0v6m-2 0h4"/>');
const next=icon('<path d="m9 18 6-6-6-6"/>');
const cross=icon('<path d="m6 6 12 12M18 6 6 18"/>');
const book=icon('<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 3v18M12 9h5M12 13h5"/>');
function installStyle(host){
 const style=document.createElement('style');style.textContent=`
 #notesWorkspace{width:auto!important;max-width:none!important;min-height:calc(100dvh - var(--workspace-header-end,66px));padding:clamp(14px,3vw,32px)!important;background:var(--bg);color:var(--fg)}
 #notesWorkspace .note-shell{max-width:1100px;margin:0 auto}
 #notesWorkspace[data-map-active]{padding:0!important;min-height:0;overflow:hidden}
 #notesWorkspace[data-map-active] .note-shell{width:100%;height:100%;max-width:none;min-height:0;margin:0}
 #notesWorkspace[data-map-active] .note-editor,#notesWorkspace[data-map-active] .note-editor-blank{width:100%;height:100%;min-height:0}

 #notesWorkspace .note-head{display:grid;grid-template-columns:minmax(0,1fr);align-items:start;gap:10px;margin:0 0 14px}
 #notesWorkspace .note-head>div{min-width:0}
 #notesWorkspace .note-title-row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
 #notesWorkspace .note-title-row h2{min-width:0;overflow-wrap:anywhere}
 #notesWorkspace .note-title-row .note-local-storage{width:auto;min-height:40px;min-width:0;max-width:50%;flex:none;padding:5px 8px;border:0;background:transparent}
 #notesWorkspace .note-storage-copy{display:grid;gap:2px;text-align:center}
 #notesWorkspace .note-storage-copy small{font-size:10px;color:var(--muted);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 #notesWorkspace .note-repository-footer{display:grid;gap:4px;text-align:center;margin-top:8px}
 #notesWorkspace .note-repository-footer[hidden],#notesWorkspace .note-repository-footer [hidden]{display:none}
 #notesWorkspace .note-repository-hint{font-size:12px;color:var(--muted);margin:0;overflow-wrap:anywhere}
 #notesWorkspace .note-repository-footer button{justify-self:center;min-height:36px;font-size:12px}
 #notesWorkspace .note-backup-dialog{width:min(420px,calc(100vw - 28px));max-height:85dvh;overflow:auto;box-sizing:border-box;border:1px solid var(--border);border-radius:16px;background:var(--panel);color:var(--fg);padding:20px}
 #notesWorkspace .note-backup-dialog::backdrop{background:transparent;backdrop-filter:blur(4px)}
 #notesWorkspace .note-backup-body{display:grid;gap:8px}
 #notesWorkspace .note-backup-body p,#notesWorkspace .note-backup-status{font-size:13px;line-height:1.45;overflow-wrap:anywhere;margin:8px 0}
 #notesWorkspace .note-backup-body .note-btn{width:100%;font:inherit;min-height:42px;min-width:0;padding:8px 4px;overflow-wrap:anywhere}
 #notesWorkspace .note-backup-actions{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);align-items:stretch;gap:6px}
 #notesWorkspace .note-backup-status{color:var(--muted)}
 #notesWorkspace[data-map-active]:not([hidden]){display:flex;flex-direction:column}
 #notesWorkspace[data-map-active] .note-shell{flex:1 1 0;min-height:0;height:auto;overflow:hidden}
 #notesWorkspace .note-backup-task{position:relative;flex:0 0 auto;align-self:center;margin:6px auto;width:min(100%,1100px);box-sizing:border-box;padding:8px 12px;border:1px solid var(--border);border-radius:12px;background:var(--panel);color:var(--fg);font-size:12px;overflow-wrap:anywhere}
 #notesWorkspace .note-backup-task[hidden]{display:none}
 #notesWorkspace .note-backup-task-status{margin:4px 0;color:var(--muted)}
 #notesWorkspace .note-backup-task-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center;max-height:12dvh;overflow:auto}
 #notesWorkspace .note-backup-task-actions p{width:100%;margin:0}
 #notesWorkspace .note-backup-task-actions .note-btn{min-height:30px;padding:4px 10px;font-size:inherit}


 #notesWorkspace .note-intro{margin:8px 0 0;font-size:clamp(12px,2.7vw,14px);color:var(--muted);line-height:1.5}
 #notesWorkspace .note-head .note-btn{min-width:0;width:100%;padding:7px 5px;gap:5px;white-space:normal;line-height:1.25;font-size:clamp(11px,3.2vw,14px)}
 @media(max-width:480px){#notesWorkspace .note-head-actions .note-btn{flex-direction:column;gap:3px;padding:6px 3px;font-size:clamp(10px,2.9vw,13px)}}
 #notesWorkspace .note-head .note-btn span{min-width:0;overflow-wrap:anywhere;text-align:center}
 #notesWorkspace .note-head .note-btn svg{width:18px;height:18px;flex:none}
 #notesWorkspace .note-head h2{margin:0;font-size:clamp(19px,2.4vw,25px);font-weight:650}
 #notesWorkspace .note-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:42px;padding:9px 15px;border:1px solid var(--border);border-radius:10px;background:var(--panel);color:var(--fg);cursor:pointer}
 #notesWorkspace .note-btn:hover,#notesWorkspace .note-card:hover{background:var(--hover)}
 #notesWorkspace .note-search{width:100%;min-height:46px;padding:10px 15px;border:1px solid var(--border);border-radius:12px;background:var(--bg);color:var(--fg);font:inherit;margin:0 0 16px}
 #notesWorkspace .note-grid{display:flex;flex-direction:column;border:1px solid var(--border);border-radius:15px;overflow:auto;overscroll-behavior:contain;overflow-anchor:none;max-height:max(180px,calc(100dvh - var(--workspace-header-end,66px) - 152px));background:var(--bg)}
 #notesWorkspace .note-card{width:100%;height:${policy.rowHeight}px;min-height:${policy.rowHeight}px;flex:0 0 ${policy.rowHeight}px;display:grid;grid-template-columns:42px minmax(0,1fr) 18px;align-items:center;gap:14px;text-align:left;border:0;border-radius:0;background:transparent;color:var(--fg);padding:14px 12px;cursor:pointer;user-select:none;touch-action:pan-y}
 #notesWorkspace .note-item{position:relative;flex:0 0 ${policy.rowHeight}px;min-height:${policy.rowHeight}px}
 #notesWorkspace .note-item .note-card{padding-right:60px}
 #notesWorkspace .note-permission{position:absolute;right:8px;top:17px;width:42px;height:42px;border:0;background:transparent;color:var(--fg);display:grid;place-items:center;padding:0}
 #notesWorkspace .note-permission[data-policy]::after{content:attr(data-policy);font-size:9px;color:var(--muted);line-height:1}
 #notesWorkspace .note-permission svg{width:22px;height:22px;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linecap:round}
 #notesWorkspace .note-recycle{--recycle-pad:clamp(12px,4vw,20px);width:min(540px,94vw);max-width:calc(100vw - 16px);height:min(85dvh,calc(310px + 2 * var(--recycle-pad) + 148px));max-height:85dvh;padding:var(--recycle-pad);border:1px solid var(--border);border-radius:22px;background:var(--bg);color:var(--fg);overflow:hidden;box-sizing:border-box}
 #notesWorkspace .note-recycle[open]{display:flex;flex-direction:column}
 #notesWorkspace .note-recycle::backdrop{background:transparent;backdrop-filter:blur(4px)}
 #notesWorkspace .note-recycle>header{display:flex;flex:none;align-items:center;justify-content:space-between;flex-wrap:nowrap;position:relative;inset:auto;z-index:auto;gap:8px;width:100%!important;max-width:none;margin:0 0 12px!important;padding:0 0 10px;border:0;font-size:18px;line-height:1.2}
 #notesWorkspace .note-recycle>header::after{content:"";position:absolute;bottom:0;inset-inline:calc(-1 * var(--recycle-pad));height:1px;background:var(--border);pointer-events:none}
 #notesWorkspace .note-recycle>header strong{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:start;font-weight:550}
 #notesWorkspace .note-recycle>header button{flex:none;width:42px;height:42px;padding:0;border:none;background:transparent;font-size:24px}
 #notesWorkspace .note-recycle-search{flex:none;display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1.85fr);gap:7px;margin-bottom:8px}
 #notesWorkspace .note-recycle-search :is(select,input){height:44px;min-width:0;width:100%;margin:0;border:1px solid var(--control-border);border-radius:10px;background:var(--hover);color:var(--fg);font:inherit;font-size:clamp(11px,3.5vw,14px);padding:4px 6px;box-sizing:border-box}
 #notesWorkspace .note-recycle-search select{text-overflow:ellipsis}
 #notesWorkspace .note-recycle-search input::placeholder{color:var(--muted)}
 #notesWorkspace .note-recycle-list{height:auto;min-height:0;flex:1 1 0;scrollbar-gutter:stable;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;overflow-anchor:none;touch-action:pan-y;scrollbar-width:thin;scrollbar-color:var(--control-border) transparent;padding:0}
 #notesWorkspace .note-recycle-row{display:block;margin:0;padding:0;border:0;border-bottom:1px solid var(--border);border-radius:0;background:transparent;min-width:0}
 #notesWorkspace .note-recycle-entry{display:flex;align-items:center;gap:8px;width:100%;height:54px;min-height:54px;text-align:start;background:transparent;color:var(--fg);border:0;border-radius:0;box-shadow:none;padding:10px 5px;font:inherit;line-height:1.25;user-select:none;touch-action:pan-y}
 #notesWorkspace .note-recycle-entry:is(:hover,:active,[aria-expanded=true]){transform:none;background:var(--hover)}
 #notesWorkspace .note-recycle-entry:focus-visible{outline-offset:-2px}
 #notesWorkspace .note-recycle-content{flex:1;min-width:0}
 #notesWorkspace .note-recycle-content strong,#notesWorkspace .note-recycle-content small,#notesWorkspace .note-recycle-entry time{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
 #notesWorkspace .note-recycle-content strong{font-size:14px;font-weight:550}
 #notesWorkspace .note-recycle-content small,#notesWorkspace .note-recycle-entry time{font-size:11px;color:var(--muted)}
 #notesWorkspace .note-recycle-entry time{max-inline-size:54%;text-align:end}
 #notesWorkspace .note-recycle-circle{display:grid;place-items:center;flex:none;width:22px;height:22px;border:1px solid var(--muted);border-radius:50%;font-size:14px}
 #notesWorkspace .note-recycle-circle[hidden]{display:none}
 #notesWorkspace .note-recycle-selected{outline:1px solid var(--fg);outline-offset:-2px}
 #notesWorkspace .note-recycle-selected .note-recycle-circle{background:var(--fg);color:var(--bg)}
 #notesWorkspace .note-recycle-batch{flex:none;border-top:1px solid var(--border);padding:10px 0 0;margin:8px 0 0}
 #notesWorkspace .note-recycle-batch>div:first-child{display:flex;justify-content:space-between;align-items:center;gap:8px;min-width:0;margin-bottom:8px;font-size:13px}
 #notesWorkspace .note-recycle-batch>div:first-child button{min-height:32px;padding:2px 4px;background:transparent;border:0;text-decoration:underline;color:var(--fg);font:inherit}
 #notesWorkspace .note-recycle-batch>div:last-child,#notesWorkspace .note-recycle-confirm-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
 #notesWorkspace :is(.note-recycle-batch>div:last-child,.note-recycle-confirm-actions) button{min-height:44px;min-width:0;padding:6px;overflow-wrap:anywhere;line-height:1.25;font:inherit;background:var(--panel);color:var(--fg);border:1px solid var(--control-border);border-radius:10px}
 #notesWorkspace :is(.note-recycle-batch,.note-recycle-popup) .note-recycle-danger{background:color-mix(in srgb,var(--bg) 88%,#f14658)}
 #notesWorkspace .note-recycle-popup{width:min(340px,calc(100vw - 38px));box-sizing:border-box;padding:16px;border-radius:18px;background:var(--bg);color:var(--fg);border:1px solid var(--border);max-height:85dvh;overflow:auto}
 #notesWorkspace .note-recycle-popup::backdrop{background:transparent;backdrop-filter:blur(4px)}
 #notesWorkspace .note-recycle-popup>header{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%!important;margin:0 0 10px!important;padding:0 0 10px;border-bottom:1px solid var(--border);position:static;font-size:18px}
 #notesWorkspace .note-recycle-popup>header button{flex:none;width:42px;height:42px;border:0;background:transparent;font-size:24px;color:var(--fg);padding:0}
 #notesWorkspace .note-recycle-ops{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:4px}
 #notesWorkspace .note-recycle-ops button{display:flex;flex-direction:column;align-items:center;justify-content:flex-start;gap:7px;min-height:70px;min-width:0;padding:12px 4px;text-align:center;overflow-wrap:anywhere;color:var(--fg);background:transparent;border:0;box-shadow:none;font:inherit;border-radius:10px}
 #notesWorkspace .note-recycle-ops button:hover{background:var(--hover)}
 #notesWorkspace .note-recycle-ops svg{width:24px;height:24px;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linejoin:round;stroke-linecap:round}
 #notesWorkspace .note-recycle-popup>p{color:var(--muted);font-size:13px;overflow-wrap:anywhere}
 #notesWorkspace .note-recycle-more{width:100%;min-height:36px;border:0;background:transparent;color:var(--muted);font:inherit;font-size:12px}
 #notesWorkspace :is(.note-recycle,.note-recycle-popup) button:disabled{opacity:.5}
 #notesWorkspace .note-recycle-status{flex:0 0 32px;height:32px;min-height:32px;margin:8px 0 0;color:var(--muted);font-size:12px;line-height:16px;overflow-wrap:anywhere;overflow:auto;scrollbar-gutter:stable}
 @media(max-height:465px){#notesWorkspace .note-recycle{--recycle-pad:12px;padding:9px var(--recycle-pad)}#notesWorkspace .note-recycle>header{margin-bottom:6px!important;padding-bottom:3px}#notesWorkspace .note-recycle-search{margin-bottom:4px}}
 #notesWorkspace .note-head-actions{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;width:min(100%,620px);justify-self:end;align-items:stretch}
 @media(min-width:950px){#notesWorkspace .note-head{align-items:start}}
 #notesWorkspace .note-card{border-bottom:1px solid var(--border)}
 #notesWorkspace .note-spacer{flex:none;pointer-events:none;border:0}
 #notesWorkspace .note-status{font-size:12px;text-align:center;color:var(--muted);margin:8px 0}
 #notesWorkspace .note-card:focus-visible{outline-offset:-3px}
 #notesWorkspace .note-card-icon{display:grid;place-items:center;width:42px;height:42px;border:1px solid var(--border);border-radius:11px}
 #notesWorkspace .note-card-icon svg{width:24px;height:24px}
 #notesWorkspace .note-card-copy{display:grid;gap:5px;min-width:0}
 #notesWorkspace .note-name{font-size:clamp(14px,3.6vw,17px);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 #notesWorkspace .note-meta{font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 #notesWorkspace .note-card-next{display:grid;place-items:center;color:var(--muted)}
 #notesWorkspace .note-card-next svg{width:18px;height:18px}
 #notesWorkspace .note-empty{color:var(--muted);padding:36px 0;text-align:center}

 #notesWorkspace :is(.note-dialog,.note-manage,.note-delete){border:1px solid var(--border);border-radius:16px;background:var(--panel);color:var(--fg);width:min(420px,calc(100vw - 28px));padding:20px}
 #notesWorkspace :is(.note-dialog,.note-delete)::backdrop{background:#0007}
 #notesWorkspace .note-dialog form{display:grid;gap:14px;min-width:0}
 #notesWorkspace :is(.note-dialog,.note-delete) menu .note-btn{flex:1;min-width:0;overflow-wrap:anywhere}
 #notesWorkspace .note-btn:disabled{cursor:default;opacity:.65}
 #notesWorkspace .note-dialog input{box-sizing:border-box;min-width:0;width:100%;min-height:44px;border:1px solid var(--border);border-radius:9px;background:var(--bg);color:var(--fg);padding:10px}
 #notesWorkspace .note-warning{border:0;border-radius:0;padding:0;margin:-6px 0 0;color:var(--muted);background:transparent}
 #notesWorkspace .note-warning summary{padding:2px 0;margin:0}
 #notesWorkspace .note-warning summary{display:flex;align-items:center;gap:8px;cursor:pointer;list-style:none;font-size:13px;font-weight:600}
 #notesWorkspace .note-warning summary::-webkit-details-marker{display:none}
 #notesWorkspace .note-warning summary::after{content:none}
 #notesWorkspace .note-warning p{font-size:13px;line-height:1.6;color:var(--muted);margin:10px 0 0}
 #notesWorkspace .note-warning-error{color:var(--fg);border-left:3px solid var(--accent);padding:8px 10px;margin:0;font-size:13px}
 #notesWorkspace .note-warning svg{flex:none;width:17px;height:17px}
 #notesWorkspace .note-warning summary:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
 #notesWorkspace :is(.note-dialog,.note-delete) menu{display:flex;justify-content:flex-end;gap:8px;margin:0;padding:0}
 #notesWorkspace :is(button,input):focus-visible{outline:2px solid var(--fg);outline-offset:2px}
#notesWorkspace .note-manage{padding:16px;border-radius:20px}
 #notesWorkspace .note-manage::backdrop{background:transparent;backdrop-filter:blur(4px)}
 #notesWorkspace .note-manage-head{display:flex;align-items:center;justify-content:space-between;gap:10px;border-bottom:1px solid var(--border);padding-bottom:10px;margin:0 0 12px;font-size:15px;font-weight:650}
 #notesWorkspace .note-manage-close{display:grid;place-items:center;width:36px;height:36px;padding:0;flex:none;border:0;border-radius:10px;background:transparent;color:var(--fg)}
 #notesWorkspace .note-ops{display:grid;grid-template-columns:repeat(var(--op-tracks,4),minmax(0,1fr));grid-auto-rows:1fr;align-items:stretch;gap:2px}
 #notesWorkspace .note-op{min-width:0;min-height:64px;border:0;border-radius:8px;background:transparent;color:var(--fg);display:grid;grid-template-rows:20px 1fr;justify-items:center;align-items:start;gap:5px;padding:8px 4px;font-size:clamp(11px,3.2vw,14px);line-height:1.6;text-align:center;overflow-wrap:anywhere;white-space:normal}
 #notesWorkspace .note-op:hover,#notesWorkspace .note-manage-close:hover{background:var(--hover)}
 #notesWorkspace .note-op svg{width:20px;height:20px}
 #notesWorkspace .note-delete-name{overflow-wrap:anywhere}
 @media(max-width:480px){#notesWorkspace .note-btn{min-height:44px}}
 `;host.append(style);return style;
}
export function attachMindMapNote(host,{accountId,language=0,interaction,onEditorChange=()=>{},mapHost={}}={}){
 if(!host||host.localName!=='main')throw new TypeError('Invalid note workspace host');
 if(typeof accountId!=='string'||!accountId)throw new TypeError('Missing account scope');
 const existing=instances.get(host);if(existing?.accountId===accountId)return existing.instance;
 existing?.instance.dispose();
 const legacyKey='cluster-o2:mind-map-notes:v1:'+accountId;
 let recycleManager=null,mapCanvas=null,mapCanvasId=null,permissionStore=null,permissionRegistry=null,permissionOpening=null;
 async function notePermissions(){
  if(permissionRegistry)return permissionRegistry;
  if(!permissionOpening)permissionOpening=openPermissionStorage().then(s=>{if(disposed){s.close();throw Error('SESSION_CLOSED')}permissionStore=s;return permissionRegistry=createPermissionRegistry({store:s,actorId:accountId})}).catch(e=>{permissionOpening=null;throw e});
  return permissionOpening;
 }
 async function editNotePermissions(note=null){
  try{
   const registry=await notePermissions();if(disposed||!db)return;
   const ids=note?[note.id]:await listNoteIds(db,accountId);if(!ids.length||disposed)return;
   const roots=ids.map(noteResource),policy=note?await registry.get(roots[0]):await registry.minimum(roots);
   const initial=await readIndexState(db,accountId);
   await showPermissionEditor({title:note?note.name:tr('unify',lang),policy,language:lang,guard:interaction,confirmCount:note?null:ids.length,save:p=>navigator.locks.request('cluster-o2:mindmap-policy:'+accountId,async()=>{
    if(disposed||!db)throw Error('SESSION_CLOSED');
    if(note){if(!await readProject(db,accountId,note.id))throw Error('NOTE_NOT_FOUND');await registry.set(roots[0],p)}
    else{if((await readIndexState(db,accountId)).revision!==initial.revision)throw Error('VERSION_CONFLICT');const current=await listNoteIds(db,accountId);if(current.length!==ids.length||current.some((id,i)=>id!==ids[i]))throw Error('VERSION_CONFLICT');await registry.setAll(roots,p)}
   })});if(!disposed){paintKey='';renderRows(true)}
  }catch{if(!disposed)showError()}
 }
 let lang=Number(language)||0,active=null,disposed=false,db=null,channel=null,ready=false,initialized=false,writing=false,refreshSeq=0,refreshPending=false,query='',managementTarget=null,renameTarget=null,deleteTarget=null,errorKey='error';
 const notifyKey='cluster-o2:mind-map-note:changed:'+accountId,positionKey='cluster-o2:note-position:'+accountId;
 let opening=null,recovering=false,indexReady=false,building=false,revision=-1,pendingChange=null,indexProcessed=0,queryTimer=0,scrollFrame=0,paintKey='',saved={};
 try{saved=JSON.parse(sessionStorage.getItem(positionKey)||'{}')||{}}catch{}
 let resumeId=typeof saved.activeId==='string'?saved.activeId:null;
 function createView(key,restore=null){return {key,rows:[],scroll:0,before:false,after:false,loaded:false,busy:false,dirty:true,serial:0,plan:null,restore,failed:false}}
 const listView=createView('',saved.list),initialQuery=typeof saved.query==='string'?saved.query:'';
 query=initialQuery.slice(0,120);let searchView=createView(normalizeNoteQuery(query),saved.search);
 let current=searchView.key?searchView:listView;
 function capture(view){
  const i=Math.min(view.rows.length-1,Math.floor(view.scroll/policy.rowHeight)),row=view.rows[i];
  return row?{key:orderKey(row),offset:view.scroll-i*policy.rowHeight}:view.restore||null;
 }
 function savePosition(){
  try{sessionStorage.setItem(positionKey,JSON.stringify({query,list:capture(listView),search:capture(searchView),activeId:active?.id??resumeId}))}catch{}
 }
 function invalidate(view){view.dirty=true;view.serial++;view.busy=false}
 // The common path applies only a committed ID when the revision is contiguous.
 // A gap, an in-flight request, or a missed notification triggers bounded reload.
 function patchView(view,id,row){
  if(!view.loaded||view.dirty||view.busy){invalidate(view);return}
  const anchor=capture(view),offset=view.scroll;
  const before=view.rows.findIndex(item=>item.id===id),matches=row&&(!view.key||normalizeNoteQuery(row.name).includes(view.key));
  if(before>=0)view.rows.splice(before,1);
  if(matches){
   const first=view.rows[0],last=view.rows.at(-1),cmp=(a,b)=>indexedDB.cmp(orderKey(b),orderKey(a));
   if(first&&cmp(row,first)<0&&view.before&&before<0){/* outside cached newer boundary */}
   else if(last&&cmp(row,last)>0&&view.after&&before<0){/* outside cached older boundary */}
   else{view.rows.push(row);view.rows.sort(cmp);if(view.rows.length>policy.cache){view.rows.pop();view.after=true}}
  }
  if(!view.rows.length&&(view.before||view.after)){view.restore=anchor;invalidate(view);return}
  const at=anchor?view.rows.findIndex(item=>item.id===anchor.key[1]):-1;
  view.scroll=!view.before&&offset<policy.rowHeight?0:at>=0?at*policy.rowHeight+anchor.offset:Math.max(0,Math.min(offset,Math.max(0,(view.rows.length-1)*policy.rowHeight)));
 }
 async function refresh(force=false,change=null){
  if(disposed||!db||!initialized)return;
  const seq=++refreshSeq;
  try{
   const state=await readIndexState(db,accountId);if(disposed||seq!==refreshSeq)return;
   if(state.done)indexReady=true;indexProcessed=state.processed||0;
   if(!force&&revision===state.revision&&ready){if(!active&&current.dirty)void ensureView();return}
   if(!force&&ready&&change?.id&&change.revision===state.revision&&state.revision===revision+1){
    const row=await readProject(db,accountId,change.id);if(disposed||seq!==refreshSeq)return;
    revision=state.revision;patchView(listView,change.id,row);patchView(searchView,change.id,row);
    if(active?.id===change.id){active=row;savePosition();render()}
    if(!active){paintKey='';renderRows(true);if(current.dirty)void ensureView();else maybeLoad()}
    return;
   }
   revision=state.revision;invalidate(listView);invalidate(searchView);
   if(active){const activeId=active.id,row=await readProject(db,accountId,activeId);if(disposed||seq!==refreshSeq)return;if(active?.id===activeId){active=row;savePosition();render()}}
   ready=true;if((errorKey==='error'||errorKey==='initFailed')&&dialogError.hidden&&deleteError.hidden)error.hidden=true;
   if(!active){render();await ensureView()}else render();
  }catch{if(!disposed&&seq===refreshSeq){if(!ready)showError('initFailed');else{invalidate(current);current.failed=true;showError('initFailed')}render()}}
 }
 function broadcast(id=null,revision=null){
  // Only an ID and revision invalidation are sent; no list or document contents.
  let sender=channel;const message={type:'changed',id,revision,nonce:crypto.randomUUID()};
  try{if(!sender)sender=new BroadcastChannel('cluster-o2:mind-map-note:'+accountId);sender.postMessage(message)}catch{}finally{if(sender&&sender!==channel)sender.close()}
  try{localStorage.setItem(notifyKey,JSON.stringify(message))}catch{}
 }
 function scheduleRefresh(event){
  if(disposed)return;if(!initialized){if(!opening)void initialize();return}if(opening)return;
  const change=event?.type==='changed'&&typeof event.id==='string'&&Number.isSafeInteger(event.revision)?event:null;
  if(refreshPending){if(change&&pendingChange?.revision!==change.revision)pendingChange=null;return}
  pendingChange=change;refreshPending=true;queueMicrotask(()=>{refreshPending=false;const next=pendingChange;pendingChange=null;void refresh(false,next)});
 }
 function onStorage(e){if(e.key===notifyKey){try{scheduleRefresh(JSON.parse(e.newValue))}catch{scheduleRefresh()}}}
 function onVisibility(){if(!document.hidden){scheduleRefresh();void buildIndex()}}
 function showError(key='error'){if(disposed)return;errorKey=key;error.textContent=tr(key,lang);error.hidden=false}
 async function buildIndex(){
  if(building||disposed||!db||!initialized||indexReady)return;
  building=true;
  try{
   while(!disposed&&db&&(!document.hidden||current.key)){
    if(current.key&&current.busy){await waitTurn(25);continue}
    const state=await migrateIndexBatch(db,accountId);if(disposed)return;
    indexProcessed=state.processed||0;if(state.done){indexReady=true;if(current.key&&!active)renderRows();return}
    if(current.key&&!active)renderRows();await waitTurn();
   }
  }catch{if(!disposed){showError();renderRows()}}finally{building=false}
 }
 async function ensureView(){
  const view=current;if(disposed||active||!ready||!db||view.busy||!view.dirty)return;
  view.busy=true;view.failed=false;const seq=++view.serial,anchor=capture(view);
  const cancelled=()=>disposed||view.serial!==seq||view!==current||!!active||!db;
  renderRows();
  try{
   const plan=view.key?await makeSearchPlan(db,accountId,view.key):null;if(cancelled())return;
   view.plan=plan;let rows,moreBefore=false,moreAfter=false,scroll=0;
   // Restore a visible anchor with bounded pages on each side. At the top
   // always query newest first so newly created notes are immediately visible.
   if(anchor&&(view.before||view.restore||view.scroll>=policy.rowHeight*2)){
    const newer=await loadPage(db,accountId,{plan,anchor:anchor.key,direction:'next',cancelled});if(cancelled())return;
    const row=await readProject(db,accountId,anchor.key[1]);if(cancelled())return;
    const included=row&&(!view.key||normalizeNoteQuery(row.name).includes(view.key))?[row]:[];
    const older=await loadPage(db,accountId,{plan,anchor:anchor.key,cancelled});if(cancelled())return;
    rows=[...newer.rows.reverse(),...included,...older.rows];moreBefore=newer.more;moreAfter=older.more;
    scroll=newer.rows.length*policy.rowHeight+(included.length?anchor.offset:0);
   }else{
    const page=await loadPage(db,accountId,{plan,cancelled});if(cancelled())return;
    rows=page.rows;moreAfter=page.more;
   }
   view.rows=rows;view.before=moreBefore;view.after=moreAfter;view.scroll=scroll;view.loaded=true;view.dirty=false;view.restore=null;
   paintKey='';renderRows(true);
  }catch{if(!cancelled()){view.failed=true;showError()}}
  finally{if(view.serial===seq){view.busy=false;if(!cancelled()){renderRows();maybeLoad();if(view.key&&!indexReady)void buildIndex()}}}
 }
 async function extendView(direction){
  const view=current;if(disposed||active||!db||view.busy||view.dirty||!view.rows.length)return;
  const earlier=direction==='next';if(earlier?!view.before:!view.after)return;
  view.busy=true;const seq=++view.serial,anchor=orderKey(earlier?view.rows[0]:view.rows.at(-1));
  const cancelled=()=>disposed||view.serial!==seq||view!==current||!!active||!db;
  try{
   if(view.plan?.incomplete){view.plan=await makeSearchPlan(db,accountId,view.key);if(cancelled())return}
   const page=await loadPage(db,accountId,{plan:view.plan,anchor,direction,cancelled});if(cancelled())return;
   const known=new Set(view.rows.map(row=>row.id)),added=page.rows.filter(row=>!known.has(row.id));
   if(earlier){view.before=page.more;view.rows.unshift(...added.reverse());view.scroll+=added.length*policy.rowHeight;
    if(view.rows.length>policy.cache){view.rows.splice(policy.cache);view.after=true}}
   else{view.after=page.more;view.rows.push(...added);if(view.rows.length>policy.cache){const drop=view.rows.length-policy.cache;view.rows.splice(0,drop);view.scroll=Math.max(0,view.scroll-drop*policy.rowHeight);view.before=true}}
   paintKey='';renderRows(true);
  }catch{if(!cancelled()){view.failed=true;showError()}}
  finally{if(view.serial===seq){view.busy=false;if(!cancelled()){renderRows();maybeLoad();if(view.key&&!indexReady)void buildIndex()}}}
 }
 function maybeLoad(){
  if(disposed||active||!ready||!current.loaded||current.busy||current.dirty||current.failed||!grid.isConnected||grid.hidden)return;
  const near=policy.rowHeight*3,top=current.scroll,bottom=current.rows.length*policy.rowHeight-top-grid.clientHeight;
  if(current.before&&top<near)void extendView('next');else if(current.after&&bottom<near)void extendView('prev');
 }
 try{channel=new BroadcastChannel('cluster-o2:mind-map-note:'+accountId);channel.onmessage=e=>{if(e.data?.type==='changed')scheduleRefresh(e.data)}}catch{}
 addEventListener('storage',onStorage);addEventListener('focus',scheduleRefresh);addEventListener('pagehide',savePosition);
 document.addEventListener('visibilitychange',onVisibility);
 // Local DB readiness is independent of legacy migration and native
 // filesystem recovery. A slow/unavailable mounted folder must never block
 // opening or editing the committed IndexedDB notes.
 function initialize(){
  if(disposed||opening||ready)return opening;
  recovering=true;error.hidden=true;render();
  const attempt=(async()=>{
   try{
    if(!db){db=await openDb();if(disposed){db.close();db=null;return}
     db.onversionchange=()=>{db?.close();db=null;initialized=false;ready=false;refreshSeq++;invalidate(listView);invalidate(searchView);backupUI.resetConnection();if(!disposed){showError('initFailed');render()}};
    }
    const remembered=resumeId;
    if(remembered){const row=await readProject(db,accountId,remembered);if(disposed||!db)return;
     if(resumeId===remembered){active=row;resumeId=null;savePosition()}}
    initialized=true;await refresh(true);
    if(!ready&&!disposed)throw Error('NOTE_DB_UNAVAILABLE');
    if(disposed)return;
    // Start legacy migration only after local controls are available. Re-read
    // the index on publication, retaining the account-scoped migration contract.
    const currentDb=db;
    void (async()=>{try{if(await migrateLegacy(currentDb,accountId,legacyKey,()=>disposed||db!==currentDb)){broadcast();if(!disposed&&db===currentDb)await refresh(true)}}
     catch{if(!disposed&&db===currentDb)showError()}finally{if(!disposed&&db===currentDb)void buildIndex()}})();
    if(!active)void backupUI.autoSync();
   }catch{if(!disposed){initialized=false;ready=false;active=null;db?.close();db=null;backupUI.resetConnection();showError('initFailed')}}
  })();opening=attempt;
  void attempt.finally(()=>{if(opening===attempt){opening=null;recovering=false;if(!disposed&&!ready)render()}});
  return attempt;
 }
 const style=installStyle(host);
 const shell=document.createElement('div');shell.className='note-shell';host.append(shell);host.dataset.noteMounted='true';
 const make=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
 const btn=(label,svg,fn)=>{const b=make('button','note-btn');b.type='button';b.innerHTML=svg;const s=make('span','',label);b.append(s);b.addEventListener('click',fn);return b};
 const openModal=d=>interaction?interaction.open(d):d.showModal();
 let localStorageButton=null;
 const backupUI=createBackupUI(host,{actor:accountId,getDb:()=>db,getChats:mapHost.getChats,language:lang,interaction,audit:mapHost.auditBackup,
  onImport:(id,rev)=>{broadcast(id,rev);scheduleRefresh()},
  onChange:()=>{if(localStorageButton?.isConnected)backupUI.decorate(localStorageButton);mapCanvas?.refreshBackup?.()}});

 const dialog=make('dialog','note-dialog');dialog.setAttribute('aria-modal','true');const form=make('form');form.method='dialog';
 const heading=make('h2');heading.id='note-create-heading';dialog.setAttribute('aria-labelledby',heading.id);const input=make('input');input.type='text';input.required=true;input.maxLength=120;
 const warning=make('details','note-warning');const warningSummary=make('summary');
 const warningIcon=icon('<circle cx="12" cy="12" r="9"/><path d="M12 7v6"/><circle cx="12" cy="17" r=".6" fill="currentColor" stroke="none"/>');
 warningSummary.innerHTML=warningIcon;const warningLabel=make('span');warningSummary.append(warningLabel);
 const warningBody=make('p');warning.append(warningSummary,warningBody);
 const dialogError=make('p','note-warning-error');dialogError.setAttribute('role','alert');dialogError.hidden=true;
 const menu=make('menu');const cancel=make('button','note-btn');cancel.type='button';cancel.addEventListener('click',()=>{if(!writing)dialog.close()});
 dialog.addEventListener('cancel',e=>{if(writing)e.preventDefault()});
 const submit=make('button','note-btn');submit.type='submit';menu.append(cancel,submit);form.append(heading,input,warning,dialogError,menu);dialog.append(form);host.append(dialog);
 const manage=make('dialog','note-manage');manage.setAttribute('aria-labelledby','note-manage-title');
 const manageHead=make('div','note-manage-head'),manageTitle=make('span');manageTitle.id='note-manage-title';
 const manageClose=make('button','note-manage-close');manageClose.type='button';manageClose.innerHTML=cross;manageClose.onclick=()=>manage.close();
 manageHead.append(manageTitle,manageClose);
 const ops=make('div','note-ops');
 const delOp=btn('',trash,()=>{const target=managementTarget;if(!target||writing)return;manage.close();deleteTarget=target;deleteName.textContent=target.name;deleteError.hidden=true;openModal(confirm)});
 const renameOp=btn('',rename,()=>{const target=managementTarget;if(!target||writing)return;manage.close();openEditorDialog(target)});
 for(const op of [delOp,renameOp])op.className='note-op';
 ops.append(delOp,renameOp);manage.append(manageHead,ops);host.append(manage);const stopGrid=observeActionGrid(ops);
 const confirm=make('dialog','note-delete');confirm.setAttribute('aria-labelledby','note-delete-title');
 const deleteTitle=make('h2');deleteTitle.id='note-delete-title';
 const deleteName=make('p','note-delete-name'),deleteError=make('p','note-warning-error');deleteError.setAttribute('role','alert');deleteError.hidden=true;
 const deleteMenu=make('menu'),deleteCancel=btn('','',()=>{if(!writing)confirm.close()}),deleteSubmit=btn('','',()=>void deleteNote());
 confirm.addEventListener('cancel',e=>{if(writing)e.preventDefault()});deleteMenu.append(deleteCancel,deleteSubmit);confirm.append(deleteTitle,deleteName,deleteError,deleteMenu);host.append(confirm);
 const error=make('p');error.setAttribute('role','alert');error.hidden=true;host.append(error);
 const search=make('input','note-search');search.type='search';search.autocomplete='off';search.maxLength=120;
 const grid=make('div','note-grid'),empty=make('p','note-empty'),status=make('p','note-status');
 status.setAttribute('role','status');
 const retry=btn(tr('retry',lang),'',()=>{if(!ready){void initialize();return}invalidate(current);current.failed=false;error.hidden=true;void refresh(true)});retry.classList.add('note-retry');retry.hidden=true;
 search.addEventListener('input',()=>{
  query=search.value;clearTimeout(queryTimer);current.scroll=grid.scrollTop;invalidate(current);
  const key=normalizeNoteQuery(query);
  if(key!==searchView.key){invalidate(searchView);searchView=createView(key)}
  current=key?searchView:listView;paintKey='';renderRows(true);
  queryTimer=setTimeout(()=>void ensureView(),key?policy.debounce:0);
 });
 grid.addEventListener('scroll',()=>{
  if(active||disposed||grid.hidden)return;
  current.scroll=grid.scrollTop;
  if(!scrollFrame)scrollFrame=requestAnimationFrame(()=>{scrollFrame=0;renderRows();maybeLoad()});
 },{passive:true});
 // Bounded repository pages only on actual browsing, not on render/resize.
 let repoGestureUntil=0,lastRepoScroll=0;
 function browseRepository(){if(active||disposed||current.after||current.busy||current.dirty||!current.loaded)return;
  if(grid.scrollHeight-grid.scrollTop-grid.clientHeight>policy.rowHeight*3)return;
  const now=performance.now();if(now>repoGestureUntil||now-lastRepoScroll<700)return;lastRepoScroll=now;repoGestureUntil=0;backupUI.loadMore()
 }
 grid.addEventListener('wheel',()=>{repoGestureUntil=performance.now()+750;browseRepository()},{passive:true});
 grid.addEventListener('touchend',()=>{repoGestureUntil=performance.now()+1800;browseRepository()},{passive:true});
 grid.addEventListener('scroll',browseRepository,{passive:true});
 const resize=new ResizeObserver(()=>{if(!active){paintKey='';renderRows();maybeLoad()}});resize.observe(grid);
 function openEditorDialog(target=null){
  if(!ready||writing||disposed)return;
  error.hidden=true;renameTarget=target;heading.textContent=tr(target?'rename':'create',lang);submit.textContent=heading.textContent;
  input.value=target?.name||'';warning.hidden=!!target;warning.open=false;dialogError.hidden=true;openModal(dialog);input.focus();
 }
 function openManage(target){
  if(!ready||writing||disposed||!current.rows.some(row=>row.id===target.id))return;
  error.hidden=true;managementTarget=target;openModal(manage);
 }
 function localize(){
  if(!error.hidden)error.textContent=tr(errorKey,lang);
  heading.textContent=tr(renameTarget?'rename':'create',lang);submit.textContent=heading.textContent;
  input.placeholder=tr('name',lang);input.setAttribute('aria-label',tr('name',lang));cancel.textContent=tr('cancel',lang);
  warningLabel.textContent=tr('warningTitle',lang);warningBody.textContent=tr('warning',lang);
  retry.querySelector('span').textContent=tr('retry',lang);search.placeholder=tr('search',lang);search.setAttribute('aria-label',tr('search',lang));
  manageTitle.textContent=tr('manage',lang);manageClose.setAttribute('aria-label',tr('close',lang));
  delOp.querySelector('span').textContent=tr('delete',lang);renameOp.querySelector('span').textContent=tr('rename',lang);
  deleteTitle.textContent=tr('confirmDelete',lang);deleteCancel.querySelector('span').textContent=tr('cancel',lang);deleteSubmit.querySelector('span').textContent=tr('delete',lang);
  if(!dialogError.hidden)dialogError.textContent=tr(errorKey,lang);if(!deleteError.hidden)deleteError.textContent=tr(errorKey,lang);
  render();
 }
 function renderRows(restoreScroll=false){
  if(active||disposed)return;
  const view=current,rows=view.rows;
  grid.hidden=!ready||!rows.length;empty.hidden=!ready||!view.loaded||view.dirty||!!rows.length||view.failed;
  empty.textContent=tr(view.key?'noMatch':'empty',lang);
  retry.hidden=ready?!view.failed:recovering||error.hidden;
  status.hidden=ready?(view.failed||(!view.busy&&!view.dirty&&(!view.key||indexReady))):!recovering&&!error.hidden;
  status.textContent=!ready||view.busy||view.dirty?tr('loading',lang):tr('indexing',lang)+(indexProcessed?' '+indexProcessed.toLocaleString():'');
  const scroll=restoreScroll?view.scroll:grid.scrollTop;
  const start=Math.max(0,Math.floor(scroll/policy.rowHeight)-policy.overscan),
   end=Math.min(rows.length,Math.max(start+1,Math.ceil((scroll+(grid.clientHeight||600))/policy.rowHeight)+policy.overscan));
  const key=JSON.stringify([lang,view.key,start,end,rows.length,rows.slice(start,end).map(r=>[r.id,r.name,r.revision])]);
  if(key!==paintKey){
   paintKey=key;grid.replaceChildren();
   const spacer=n=>{const el=make('div','note-spacer');el.style.height=n*policy.rowHeight+'px';el.setAttribute('aria-hidden','true');return el};
   if(start)grid.append(spacer(start));
   for(const note of rows.slice(start,end)){
    const card=make('button','note-card');card.type='button';card.setAttribute('aria-label',note.name);card.setAttribute('aria-haspopup','dialog');card.title=note.name;
    const badge=make('span','note-card-icon');badge.innerHTML=book;
    const copy=make('span','note-card-copy'),name=make('span','note-name',note.name);
    const meta=make('span','note-meta',tr('local',lang));copy.append(name,meta);
    const chevron=make('span','note-card-next');chevron.innerHTML=next;card.append(badge,copy,chevron);
    card.addEventListener('click',()=>{if(writing||manage.open)return;current.scroll=grid.scrollTop;if(current.busy)invalidate(current);active=note;resumeId=null;savePosition();render()});
    interaction?.bind(card,{hold:()=>openManage(note),canHold:()=>ready&&!writing&&!manage.open});
    if(!interaction)card.addEventListener('contextmenu',e=>{e.preventDefault();openManage(note)});
    card.addEventListener('keydown',e=>{if(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10'){e.preventDefault();openManage(note)}});
    const item=make('div','note-item'),permission=make('button','note-permission');permission.type='button';permission.append(permissionSlidersIcon());permission.title=tr('permission',lang);permission.setAttribute('aria-label',tr('permission',lang)+' '+note.name);
    permission.onclick=()=>void editNotePermissions(note);item.append(card,permission);grid.append(item);
    void notePermissions().then(r=>r.get(noteResource(note.id))).then(p=>{if(permission.isConnected){const code=encodeHex(p);permission.title=tr('permission',lang)+' · '+code;permission.dataset.policy=code}}).catch(()=>{});
   }
   if(end<rows.length)grid.append(spacer(rows.length-end));
  }
  if(restoreScroll&&!grid.hidden){grid.scrollTop=view.scroll;view.scroll=grid.scrollTop}
  grid.dataset.loaded=String(rows.length);grid.dataset.more=String(view.after);grid.dataset.before=String(view.before);
 }
 function render(){
  if(disposed)return;
  shell.setAttribute('aria-busy',String(!ready&&error.hidden));
  const searchFocused=document.activeElement===search,start=search.selectionStart,end=search.selectionEnd;
  host.toggleAttribute('data-map-active',Boolean(active));
  onEditorChange(Boolean(active),{ready,restoring:!!resumeId,id:active?.id,name:active?.name});
  // Keep the mounted canvas/dialog and its live gesture state when metadata or language updates.
  if(active&&ready&&mapCanvasId===active.id&&mapCanvas?.root.isConnected){mapCanvas.setLanguage(lang);return}
  shell.replaceChildren();
  if(active&&ready){
   const editor=make('div','note-editor'),blank=make('div','note-editor-blank');editor.append(blank);shell.append(editor);
   if(mapCanvasId!==active.id){mapCanvas?.dispose();mapCanvas=attachMapCanvas(blank,{db,actor:accountId,note:active.id,language:lang,interaction,...mapHost,backupUI});mapCanvasId=active.id}
   else if(mapCanvas){blank.append(mapCanvas.root);mapCanvas.setLanguage(lang)}
   return;
  }
  mapCanvas?.dispose();mapCanvas=null;mapCanvasId=null;
  const head=make('div','note-head'),copy=make('div');
  const titleRow=make('div','note-title-row');localStorageButton=make('button','note-btn');localStorageButton.disabled=!ready;backupUI.decorate(localStorageButton);
  titleRow.append(make('h2','',tr('title',lang)),localStorageButton);copy.append(titleRow,make('p','note-intro',tr('intro',lang)));
  const create=btn(tr('create',lang),plus,()=>openEditorDialog());create.dataset.action='create-note';create.disabled=!ready;const tools=make('div','note-head-actions');tools.append(create);const unify=btn(tr('unify',lang),'',()=>void editNotePermissions());unify.disabled=!ready;unify.prepend(permissionSlidersIcon());tools.append(unify);const backup=btn(backupText('bulk',lang),icon('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 14h18m-4 3h1m-5 0h1M12 6v6m-3-3 3 3 3-3"/>'),()=>backupUI.bulkDialog());backup.dataset.action='local-backup';backup.disabled=!ready;tools.append(backup);const recycle=btn(tr('recycle',lang),trash,()=>openRecycle());recycle.dataset.action='recycle';recycle.disabled=!ready;tools.append(recycle);head.append(copy,tools);
  search.value=query;search.disabled=!ready;shell.append(head,search,grid,empty,status,retry,backupUI.footer);paintKey='';renderRows(true);
  if(searchFocused){search.focus({preventScroll:true});try{search.setSelectionRange(start,end)}catch{}}
 }
 async function applyManagement(target,name){
  const changed=await navigator.locks.request('cluster-o2:mindmap-policy:'+accountId,()=>manageProject(db,accountId,target,name));
  if(!changed){await refresh(true);return false}
  broadcast(target.id,changed);return changed;
 }
 function reportDialogError(el,key){if(disposed)return;showError(key);el.textContent=tr(key,lang);el.hidden=false}
 form.addEventListener('submit',async e=>{
  e.preventDefault();const name=input.value.trim();if(!name||!ready||writing||disposed)return;
  writing=true;submit.disabled=true;cancel.disabled=true;input.readOnly=true;dialog.setAttribute('aria-busy','true');
  const target=renameTarget,note={id:crypto.randomUUID(),name,createdAt:Date.now(),accountId,revision:0};
  note.key=accountId+'|'+note.id;
  try{
   if(target){if(!await applyManagement(target,name)){reportDialogError(dialogError,'stale');return}}
   else{const rev=await createProject(db,note);broadcast(note.id,rev)}
   if(disposed)return;
   if(!target){active=note;resumeId=null;savePosition()}
   dialog.close();dialogError.hidden=true;error.hidden=true;render();await refresh(true);
  }catch{reportDialogError(dialogError,'error')}finally{writing=false;submit.disabled=false;cancel.disabled=false;input.readOnly=false;dialog.removeAttribute('aria-busy')}
 });
 async function deleteNote(){
  const target=deleteTarget;if(!target||!ready||writing||disposed)return;
  writing=true;deleteSubmit.disabled=true;deleteCancel.disabled=true;confirm.setAttribute('aria-busy','true');
  try{
   if(!await applyManagement(target,null)){reportDialogError(deleteError,'stale');return}
   if(disposed)return;confirm.close();error.hidden=true;await refresh(true);
  }catch{reportDialogError(deleteError,'error')}finally{writing=false;deleteSubmit.disabled=false;deleteCancel.disabled=false;confirm.removeAttribute('aria-busy')}
 }
 function openRecycle(){
  if(disposed||!ready||!db||recycleManager||typeof mapHost.getChats!=='function')return;
  recycleManager=openRecycleManager(host,{db,actor:accountId,language:lang,interaction,getChats:mapHost.getChats,alive:()=>!disposed&&!!db,
   onNoteChanged:(id,revision)=>{broadcast(id,revision);void refresh(true)},audit:mapHost.auditRecycle,onClose:()=>{recycleManager=null}});
 }
 function returnToList(){if(disposed||(!active&&!resumeId))return;active=null;resumeId=null;savePosition();render();void ensureView();void backupUI.autoSync()}
 const instance={returnToList,hasBackground:()=>backupUI.hasBackground(),suspend(){savePosition();backupUI.suspend();for(const d of [dialog,manage,confirm])if(d.open&&!writing)d.close();recycleManager?.dispose()},refreshBackup(){if(!ready){if(!opening)void initialize();return}if(localStorageButton?.isConnected)backupUI.decorate(localStorageButton);if(!active)void backupUI.autoSync();mapCanvas?.refreshBackup?.()},toggleMapPanel(){mapCanvas?.togglePanel()},setLanguage(value){lang=Number(value)||0;backupUI.setLanguage(lang);localize();recycleManager?.setLanguage(lang)},dispose(){if(disposed)return;savePosition();backupUI.dispose();recycleManager?.dispose();mapCanvas?.dispose();mapCanvas=null;permissionRegistry?.dispose();permissionStore?.close();disposed=true;clearTimeout(queryTimer);cancelAnimationFrame(scrollFrame);resize.disconnect();invalidate(listView);invalidate(searchView);for(const d of [dialog,manage,confirm])if(d.open)d.close();stopGrid();removeEventListener('storage',onStorage);removeEventListener('focus',scheduleRefresh);removeEventListener('pagehide',savePosition);document.removeEventListener('visibilitychange',onVisibility);channel?.close();channel=null;db?.close();db=null;shell.remove();dialog.remove();manage.remove();confirm.remove();error.remove();style.remove();delete host.dataset.noteMounted;host.removeAttribute('data-map-active');instances.delete(host)}};
 instances.set(host,{accountId,instance});localize();void initialize();return instance;
}
