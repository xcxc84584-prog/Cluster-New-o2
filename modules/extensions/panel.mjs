import {validatePureModelRequest} from '../chat/pure-model-contract.mjs';
import {OPERATIONS,encodeHex} from '../permission-registry/index.mjs';
import {openExtensionStorage} from './storage.mjs';
import {createApiRegistry,registerCoreExtensionApis} from './api-registry.mjs';
import {createExtensionManager} from './runtime.mjs';
import {developerGuideFiles,exportExtensionContracts} from './developer-guide.mjs';
import {createAttachmentCards} from '../chat/attachment-cards.mjs';

const I18N={
 apiTitle:['可用 API 清單','Available APIs','API disponibles','利用可能な API','APIs disponibles','उपलब्ध APIs'],
 modTitle:['已掛載模組','Installed modules','Modules installés','インストール済みモジュール','Módulos instalados','इंस्टॉल मॉड्यूल'],
 apiSearch:['搜尋 API','Search APIs','Rechercher des API','API を検索','Buscar APIs','API खोजें'],
 modSearch:['搜尋模組','Search modules','Rechercher des modules','モジュールを検索','Buscar módulos','मॉड्यूल खोजें'],
 batchPerm:['權限統一設定','Batch permissions','Permissions groupées','権限一括設定','Permisos por lotes','बैच अनुमतियाँ'],
 download:['下載','Export','Exporter','出力','Exportar','निर्यात'],
 guide:['開發者指南','Developer guide','Guide développeur','開発者ガイド','Guía de desarrollo','डेवलपर गाइड'],
 guideUnavailable:['開發者指南無法載入','Developer guide unavailable','Guide développeur indisponible','開発者ガイドを読み込めません','Guía no disponible','डेवलपर गाइड उपलब्ध नहीं'],
 mount:['掛載模組','Install module','Installer','モジュールを追加','Instalar','मॉड्यूल जोड़ें'],
 backup:['備份','Backup','Sauvegarde','バックアップ','Respaldo','बैकअप'],
 restore:['還原','Restore','Restaurer','復元','Restaurar','पुनर्स्थापित'],
 countItems:['項','items','éléments','件','elementos','आइटम'],
 countMods:['個','modules','modules','個','módulos','मॉड्यूल'],
 emptyApi:['沒有符合條件的 API','No matching APIs','Aucune API correspondante','該当する API がありません','Sin APIs coincidentes','कोई मेल खाने वाला API नहीं'],
 emptyMod:['尚無已掛載的擴充模組','No installed extensions','Aucune extension installée','インストール済みモジュールはありません','Sin extensiones instaladas','कोई एक्सटेंशन इंस्टॉल नहीं'],
 enable:['啟用','Enable','Activer','有効化','Activar','सक्षम करें'],
 disable:['停用','Disable','Désactiver','無効化','Desactivar','अक्षम करें'],
 pause:['暫停','Pause','Pause','一時停止','Pausar','रोकें'],
 resume:['恢復','Resume','Reprendre','再開','Reanudar','फिर शुरू करें'],
 details:['詳情','Details','Détails','詳細','Detalles','विवरण'],
 remove:['卸載','Uninstall','Désinstaller','アンインストール','Desinstalar','अनइंस्टॉल'],
 enabled:['已啟用','Enabled','Activé','有効','Activo','सक्षम'],
 disabled:['已停用','Disabled','Désactivé','無効','Inactivo','अक्षम'],
 paused:['已暫停','Paused','En pause','一時停止','En pausa','रुका हुआ'],
 reserved:['預留','Reserved','Réservé','予約','Reservado','आरक्षित'],
 pendingPerm:['待核准權限','Pending permissions','Permissions en attente','承認待ち権限','Permisos pendientes','लंबित अनुमतियाँ'],
 approvePerm:['核准新增權限','Approve permissions','Approuver les permissions','権限を承認','Aprobar permisos','अनुमतियाँ स्वीकृत करें'],
 rollback:['回滾至上一版','Rollback version','Revenir à la version précédente','前のバージョンに戻す','Revertir versión','पिछले संस्करण पर लौटें'],
 cancel:['取消','Cancel','Annuler','キャンセル','Cancelar','रद्द करें'],
 save:['儲存','Save','Enregistrer','保存','Guardar','सहेजें'],
 close:['關閉','Close','Fermer','閉じる','Cerrar','बंद करें'],
 allowOnce:['允許','Allow','Autoriser','許可','Permitir','अनुमति दें'],
 deny:['拒絕','Deny','Refuser','拒否','Denegar','अस्वीकार'],
 documentPickTitle:['選擇本機文件','Select local documents','Sélectionner des documents locaux','ローカル文書を選択','Seleccionar documentos locales','स्थानीय दस्तावेज़ चुनें'],
 documentPickDesc:['{mod} 要選擇本機文件。文件保留在本機。','{mod} requests local documents. Files stay on this device.','{mod} demande des documents locaux. Les fichiers restent sur cet appareil.','{mod} がローカル文書を要求しています。ファイルは端末に残ります。','{mod} solicita documentos locales. Los archivos permanecen en este dispositivo.','{mod} स्थानीय दस्तावेज़ माँग रहा है। फ़ाइलें इसी उपकरण पर रहेंगी।'],
 documentCloudTitle:['送出文件摘錄','Send document excerpts','Envoyer des extraits','文書の抜粋を送信','Enviar fragmentos','दस्तावेज़ के अंश भेजें'],
 documentCloudDesc:['{mod} 要將以下內容送給雲端模型。請先確認摘錄。','{mod} requests sending the excerpts below to the cloud model. Review them first.','{mod} demande l’envoi des extraits ci-dessous au modèle cloud. Vérifiez-les.','{mod} が以下の抜粋をクラウドモデルに送信します。内容を確認してください。','{mod} solicita enviar los fragmentos al modelo en la nube. Revísalos primero.','{mod} नीचे दिए गए अंश क्लाउड मॉडल को भेजना चाहता है। पहले उनकी समीक्षा करें।'],
 permLegend:['點擊各項依序切換：拒絕（-）→ 詢問（Q）→ 自動（A）。高 4 bits 為 Q 遮罩、低 4 bits 為 A 遮罩；RWXD 權重為 8 / 4 / 2 / 1。','Click to cycle: Deny (-) → Ask (Q) → Auto (A). High nibble is Q mask, low nibble is A mask; RWXD weights 8/4/2/1.','Cliquez pour alterner : Refuser (-) → Demander (Q) → Auto (A). Quartets Q / A ; RWXD = 8/4/2/1.','クリックで切替：拒否(-) → 確認(Q) → 自動(A)。上位 4bit=Q、下位 4bit=A、RWXD=8/4/2/1。','Clic para cambiar: Denegar (-) → Preguntar (Q) → Auto (A). Q/A en 4 bits; RWXD=8/4/2/1.','बदलने के लिए क्लिक करें: अस्वीकार (-) → पूछें (Q) → स्वतः (A)। उच्च=Q, निम्न=A, RWXD=8/4/2/1।'],
 batchDesc:['將同一組 RWXD 權限套用至全部 {n} 項非內部 API（不受搜尋篩選影響）。','Apply this RWXD policy to all {n} non-internal APIs (ignores search filter).','Appliquer cette règle RWXD aux {n} API non internes (hors filtre).','検索結果に関わらず非内部 API 全 {n} 件へ一括適用します。','Aplicar esta política RWXD a las {n} APIs no internas (ignora el filtro).','सभी {n} गैर-आंतरिक APIs पर लागू करें (फ़िल्टर अनदेखा)।'],
 batchWarn:['儲存後將覆寫各 API 的現有權限設定。','Saving overwrites existing per-API policies.','L’enregistrement remplace les règles existantes.','保存すると各 API の個別設定が上書きされます。','Guardar sobrescribe las políticas individuales.','सहेजने से मौजूदा नीतियाँ बदल जाएँगी।'],
 pickZip:['匯入 ZIP 套件','Import ZIP package','Importer un ZIP','ZIP パッケージを選択','Importar ZIP','ZIP पैकेज चुनें'],
 pickFolder:['匯入本地資料夾','Import local folder','Importer un dossier','ローカルフォルダを選択','Importar carpeta','स्थानीय फ़ोल्डर चुनें'],
 folderUnsupported:['此瀏覽器不支援資料夾匯入，請改用 ZIP。','Folder import is not supported in this browser; please use ZIP.','Import de dossier non pris en charge ; utilisez un ZIP.','このブラウザではフォルダ選択に非対応です。ZIP を使用してください。','Este navegador no admite carpetas; usa ZIP.','इस ब्राउज़र में फ़ोल्डर आयात समर्थित नहीं है; ZIP उपयोग करें।'],
 installHint:['ZIP 與資料夾會走相同的驗證與交易式安裝管線。純 CLI／Service 模組不需要 HTML 介面。','ZIP and Folder use the same validation and transactional pipeline. CLI/Service-only modules need no HTML UI.','ZIP et dossier suivent la même validation transactionnelle.','ZIP とフォルダは同一の検証・トランザクションで処理されます。','ZIP y carpeta usan la misma validación transaccional.','ZIP और फ़ोल्डर समान सत्यापन पाइपलाइन का उपयोग करते हैं।'],
 approveOnInstall:['安裝時核准 manifest 宣告的 API 權限','Approve manifest API permissions on install','Approuver les permissions déclarées','インストール時に宣言権限を承認','Aprobar permisos declarados al instalar','इंस्टॉल पर घोषित अनुमतियाँ स्वीकृत करें'],
 uninstallTitle:['卸載擴充模組','Uninstall extension','Désinstaller l’extension','モジュールをアンインストール','Desinstalar extensión','एक्सटेंशन अनइंस्टॉल करें'],
 uninstallDesc:['確定卸載「{name}」？預設會保留此模組的本地 IndexedDB 資料。','Uninstall "{name}"? Module local IndexedDB data is retained by default.','Désinstaller « {name} » ? Les données locales sont conservées par défaut.','「{name}」をアンインストールしますか？既定ではローカルデータは保持されます。','¿Desinstalar "{name}"? Los datos locales se conservan por defecto.','"{name}" अनइंस्टॉल करें? स्थानीय डेटा डिफ़ॉल्ट रूप से रखा जाएगा।'],
 deleteData:['同時刪除此模組的本地資料','Also delete this module’s local data','Supprimer aussi les données locales','このモジュールのローカルデータも削除','Eliminar también los datos locales','इस मॉड्यूल का स्थानीय डेटा भी हटाएँ'],
 consentTitle:['API 權限詢問','API Permission Prompt','Demande de permission API','API 権限の確認','Solicitud de permiso API','API अनुमति अनुरोध'],
 pureModelConsentDesc:['模組「{mod}」要求使用自己的 OpenAI API Key 將下列文字送至選定模型（可能產生費用）。不會啟動 Agent 或工具。','Module "{mod}" requests sending the text below to its selected OpenAI model using its own API key (charges may apply). No Agent or tools run.','Le module « {mod} » souhaite envoyer le texte ci-dessous au modèle OpenAI sélectionné avec sa propre clé API (des frais peuvent s’appliquer). Aucun agent ni outil.','モジュール「{mod}」が自身のOpenAI APIキーで以下のテキストを選択モデルへ送信します（有料の場合があります）。Agentやツールは実行しません。','El módulo "{mod}" solicita enviar el texto al modelo OpenAI seleccionado con su propia clave API (puede generar cargos). No se ejecutarán agentes ni herramientas.','मॉड्यूल "{mod}" अपनी OpenAI API कुंजी से चुने गए मॉडल को नीचे का पाठ भेजना चाहता है (शुल्क लग सकता है)। कोई एजेंट या उपकरण नहीं चलेगा।'],
 consentDesc:['模組「{mod}」請求執行 {api}（操作：{op}）。','Module "{mod}" requests {api} (operation: {op}).','Le module « {mod} » demande {api} ({op}).','モジュール「{mod}」が {api}（{op}）を要求しています。','El módulo "{mod}" solicita {api} ({op}).','मॉड्यूल "{mod}" {api} ({op}) का अनुरोध करता है।'],
 contractHeading:['API 契約詳情','API contract details','Détails du contrat API','API 契約詳細','Detalles del contrato API','API अनुबंध विवरण'],
 provider:['供應者','Provider','Fournisseur','プロバイダ','Proveedor','प्रदाता'],
 version:['版本','Version','Version','バージョン','Versión','संस्करण'],
 status:['狀態','Status','État','状態','Estado','स्थिति'],
 ops:['操作','Operations','Opérations','操作','Operaciones','क्रियाएँ'],
 currentPerm:['目前權限','Policy','Règle','現在の権限','Política','नीति'],
 errors:['可能錯誤','Errors','Erreurs','エラー','Errores','त्रुटियाँ'],
 backupDone:['已匯出擴充模組備份 ZIP。','Backup ZIP exported.','Sauvegarde ZIP exportée.','バックアップ ZIP を出力しました。','Respaldo ZIP exportado.','बैकअप ZIP निर्यात हुआ।'],
 restoreDone:['已還原 {n} 個擴充模組。','Restored {n} module(s).','{n} module(s) restauré(s).','{n} 個のモジュールを復元しました。','{n} módulo(s) restaurado(s).','{n} मॉड्यूल पुनर्स्थापित हुए।'],
 installOk:['已安裝 {name} v{ver}','Installed {name} v{ver}','Installé : {name} v{ver}','{name} v{ver} をインストールしました','Instalado {name} v{ver}','{name} v{ver} इंस्टॉल हुआ'],
 installPending:['已安裝 {name} v{ver}；新增權限待手動核准。','Installed {name} v{ver}; added permissions require approval.','Installé ; nouvelles permissions en attente.','{name} v{ver} をインストールしました。追加権限は承認待ちです。','Instalado; nuevos permisos pendientes.','इंस्टॉल हुआ; नई अनुमतियाँ स्वीकृति लंबित।'],
 revokePerm:['撤銷已核准權限','Revoke permissions','Révoquer les permissions','承認済み権限を取り消す','Revocar permisos','अनुमतियाँ रद्द करें'],
 restoreTitle:['還原擴充模組備份','Restore Extension Backup','Restaurer la sauvegarde','バックアップの復元','Restaurar respaldo','बैकअप पुनर्स्थापित करें'],
 restoreConfirm:['確認還原','Confirm restore','Confirmer la restauration','復元を実行','Confirmar restauración','पुनर्स्थापना पुष्टि'],
 restoreSummary:['共 {n} 個模組、{p} 項 API 策略、{c} 個版本衝突、{e} 個權限變更。','{n} module(s), {p} API policy(s), {c} conflict(s), {e} permission change(s).','{n} module(s), {p} règle(s) API, {c} conflit(s), {e} changement(s) de droits.','{n} モジュール、API ポリシー {p} 件、競合 {c} 件、権限変更 {e} 件。','{n} módulo(s), {p} política(s) API, {c} conflicto(s), {e} cambio(s) de permisos.','{n} मॉड्यूल, {p} API नीतियाँ, {c} विरोध, {e} अनुमति परिवर्तन।'],
 restoreApprovePerms:['同意套用備份中宣告的模組權限','Approve module permissions declared in backup','Approuver les permissions de la sauvegarde','バックアップ内のモジュール権限を承認','Aprobar permisos declarados en el respaldo','बैकअप में घोषित अनुमतियाँ स्वीकृत करें'],
 restoreApplyPolicies:['套用備份中的 API 策略（忽略內部與預留項目）','Apply API policies from backup (ignores internal/reserved)','Appliquer les règles API de la sauvegarde','バックアップの API ポリシーを適用（内部・予約除外）','Aplicar políticas API del respaldo','बैकअप की API नीतियाँ लागू करें'],
 restoreOverwriteSame:['覆寫同版本但內容不同的模組','Overwrite same-version modules with different content','Écraser les modules de même version modifiés','内容が異なる同一バージョンを上書き','Sobrescribir módulos con igual versión y distinto contenido','समान संस्करण के भिन्न मॉड्यूल बदलें'],
 restoreConflictWarn:['偵測到同版本內容衝突，勾選覆寫後才能還原。','Same-version content conflict detected; check overwrite to proceed.','Conflit de contenu détecté ; cochez l’écrasement pour continuer.','同一バージョンの内容競合があります。上書きを有効にしてください。','Conflicto de contenido en misma versión; marca sobrescribir.','समान संस्करण विरोध; आगे बढ़ने के लिए ओवरराइट चुनें।'],
 restorePermDetail:['待授權變更：','Elevated permissions: ','Droits élevés : ','追加権限：','Permisos elevados: ','बढ़ी हुई अनुमतियाँ: '],
 opNames:{
  R:['讀取','Read','Lire','読取','Leer','पढ़ें'],
  W:['寫入','Write','Écrire','書込','Escribir','लिखें'],
  X:['執行','Execute','Exécuter','実行','Ejecutar','चलाएँ'],
  D:['刪除','Delete','Supprimer','削除','Eliminar','हटाएँ'],
 },
 modeNames:{
  '-':['拒絕','Deny','Refuser','拒否','Denegar','अस्वीकार'],
  Q:['詢問','Ask','Demander','確認','Preguntar','पूछें'],
  A:['自動','Auto','Auto','自動','Auto','स्वतः'],
 },
};

const ICONS={
 api:'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 14l-2 2 2 2M16 14l2 2-2 2M13 13l-2 6"/></svg>',
 modules:'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M17.5 14v7m-3.5-3.5h7"/></svg>',
 guide:'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h6a2 2 0 0 1 2 2 2 2 0 0 1 2-2h6v14h-6a2 2 0 0 0-2 2 2 2 0 0 0-2-2H4zM12 7v14M6.5 9H9m6 0h2.5M6.5 13H9m6 0h2.5"/></svg>',
 back:'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6-6 6 6 6"/></svg>',
 plus:'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
 shield:'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/></svg>',
 download:'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"/></svg>',
 upload:'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3m-5 5 5-5 5 5M4 17v4h16v-4"/></svg>',
 close:'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5 5 19"/></svg>',
 chevron:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
 power:'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2v10M6.2 5.6a9 9 0 1 0 11.6 0"/></svg>',
 trash:'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2m3 0-1 15H6L5 6M10 10v7m4-7v7"/></svg>',
 folder:'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>',
 terminal:'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="3" width="20" height="18" rx="2"/><path d="m6 9 4 3-4 3M12 16h5"/></svg>',
 storage:'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5M3 12c0 1.7 4 3 9 3s9-1.3 9-3"/></svg>',
 layers:'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 17l9 5 9-5"/></svg>',
 info:'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/></svg>',
};

const el=(tag,cls,txt)=>{const x=document.createElement(tag);if(cls)x.className=cls;if(txt!==undefined)x.textContent=txt;return x;};
const svg=name=>{const wrap=document.createElement('span');wrap.innerHTML=ICONS[name]||ICONS.modules;return wrap.firstElementChild;};
const localized=(value,lang)=>{
 if(typeof value==='string')return value;
 if(!value||typeof value!=='object')return '';
 const keys=['zh','en','fr','ja','es','hi'];
 return value[keys[lang]]||value.zh||value.en||Object.values(value)[0]||'';
};
const MODES=['-','Q','A'];
const LOCALES=['zh','en','fr','ja','es','hi'];

/**
 * Mounts the native Cluster Extension Manager panel inside `#extensionWorkspace` (PRD-39..46).
 */
export async function mountExtensionPanel(host,{
 actorId,
 language=0,
 audit=null,
 getPaletteVars=()=>({}),
 getStyle=()=> 'none',
 commandCoreHooks=null,
 getPermissionMode=null,
 chatAiHooks=null,
 onSidebarChange=null,
 modalGuard=null,
 clusterVersion=null,
}){
 let lang=language;
 let activeView='api';
 let statusMsg='';
 let statusKind='';
 const expandedApis=new Set();
 const storage=await openExtensionStorage();

 // Build native DOM structure first so consent dialog is ready for API dispatch.
 host.replaceChildren();
 const root=el('div','ext-root');
 root.innerHTML=`
  <div class="ext-head">
   <div class="ext-title-wrap">
    <span id="extPageIcon"></span>
    <h2 id="extPageTitle"></h2>
    <span class="ext-count" id="extPageCount">0</span>
   </div>
   <div class="ext-head-actions" id="extModuleActions" hidden>
    <button type="button" class="ext-btn" id="extGuideBtn" hidden></button>
    <button type="button" class="ext-btn ext-btn-primary" id="extMountBtn" hidden></button>
   </div>
  </div>
  <div class="ext-status" id="extStatus" role="status" aria-live="polite"></div>
  <section class="ext-panel" id="extApiPanel">
   <div class="ext-toolbar">
    <input class="ext-search" id="extApiSearch" type="search">
    <button type="button" class="ext-btn" id="extApiBatch"></button>
    <button type="button" class="ext-btn ext-btn-primary" id="extApiDownload"></button>
   </div>
   <div class="ext-scroll" id="extApiList" tabindex="0"></div>
  </section>
  <section class="ext-panel" id="extModPanel" hidden>
   <div class="ext-toolbar">
    <input class="ext-search" id="extModSearch" type="search">
    <button type="button" class="ext-btn" id="extBackupBtn"></button>
    <button type="button" class="ext-btn" id="extRestoreBtn"></button>
   </div>
   <div class="ext-scroll" id="extModList" tabindex="0"></div>
  </section>
  <input type="file" id="extRestoreInput" accept=".zip,application/zip" hidden>
  <dialog class="ext-dialog" id="extPermDialog">
   <div class="ext-dialog-head"><h3 id="extPermTitle"></h3><span class="ext-dialog-hex" id="extPermHex">00</span><button type="button" class="ext-close" id="extPermClose"></button></div>
   <p class="ext-dialog-desc" id="extPermDesc"></p>
   <div class="ext-perm-grid" id="extPermGrid"></div>
   <p class="ext-dialog-desc" id="extPermLegend" style="margin-top:10px"></p>
   <div class="ext-dialog-actions"><button type="button" class="ext-btn" id="extPermCancel"></button><button type="button" class="ext-btn ext-btn-primary" id="extPermSave"></button></div>
  </dialog>
  <dialog class="ext-dialog" id="extMountDialog">
   <!-- Keep picker targets inside the active modal: the shared interaction
        guard rejects synthetic clicks outside the top-layer dialog. -->
   <input type="file" id="extZipInput" accept=".zip,application/zip" hidden>
   <input type="file" id="extFolderInput" webkitdirectory directory multiple hidden>
   <div class="ext-dialog-head"><h3 id="extMountTitle"></h3><button type="button" class="ext-close" id="extMountClose"></button></div>
   <p class="ext-dialog-desc" id="extMountHint"></p>
   <div class="ext-drop-grid">
    <button type="button" class="ext-pick-card" id="extPickZip"></button>
    <button type="button" class="ext-pick-card" id="extPickFolder"></button>
   </div>
   <label class="ext-check"><input type="checkbox" id="extApproveInitial" checked><span id="extApproveInitialLabel"></span></label>
   <p class="ext-status" id="extMountStatus" role="status"></p>
   <div class="ext-dialog-actions"><button type="button" class="ext-btn" id="extMountCancel"></button></div>
  </dialog>
  <dialog class="ext-dialog" id="extDetailDialog">
   <div class="ext-dialog-head"><h3 id="extDetailTitle"></h3><button type="button" class="ext-close" id="extDetailClose"></button></div>
   <div id="extDetailBody"></div>
   <div class="ext-dialog-actions" id="extDetailActions"></div>
  </dialog>
  <dialog class="ext-dialog" id="extUninstallDialog">
   <div class="ext-dialog-head"><h3 id="extUninstallTitle"></h3><button type="button" class="ext-close" id="extUninstallClose"></button></div>
   <p class="ext-dialog-desc" id="extUninstallDesc"></p>
   <label class="ext-check"><input type="checkbox" id="extDeleteData"><span id="extDeleteDataLabel"></span></label>
   <div class="ext-dialog-actions"><button type="button" class="ext-btn" id="extUninstallCancel"></button><button type="button" class="ext-btn ext-btn-danger" id="extUninstallConfirm"></button></div>
  </dialog>
  <dialog class="ext-dialog" id="extRestoreDialog">
   <div class="ext-dialog-head"><h3 id="extRestoreTitle"></h3><button type="button" class="ext-close" id="extRestoreClose"></button></div>
   <p class="ext-dialog-desc" id="extRestoreSummary"></p>
   <div class="ext-perm-list" id="extRestoreDetails"></div>
   <label class="ext-check"><input type="checkbox" id="extRestoreApprovePerms"><span id="extRestoreApprovePermsLabel"></span></label>
   <label class="ext-check"><input type="checkbox" id="extRestoreApplyPolicies"><span id="extRestoreApplyPoliciesLabel"></span></label>
   <label class="ext-check" id="extRestoreOverwriteWrap" hidden><input type="checkbox" id="extRestoreOverwriteSame"><span id="extRestoreOverwriteSameLabel"></span></label>
   <p class="ext-status" id="extRestoreStatus" role="status"></p>
   <div class="ext-dialog-actions"><button type="button" class="ext-btn" id="extRestoreCancel"></button><button type="button" class="ext-btn ext-btn-primary" id="extRestoreConfirm"></button></div>
  </dialog>
 `;
 host.append(root);
 // Mount consent dialog on document.body so it stays visible when #extensionWorkspace is hidden
 // (e.g. while viewing an extension iframe or executing an extension CLI command from WPS).
 const consentDialog=document.createElement('dialog');
 consentDialog.className='ext-dialog';
 consentDialog.id='extConsentDialog';
 consentDialog.innerHTML=`
  <div class="ext-dialog-head"><h3 id="extConsentTitle"></h3><button type="button" class="ext-close" id="extConsentClose"></button></div>
  <p class="ext-dialog-desc" id="extConsentDesc"></p>
  <input id="extDocumentFiles" type="file" multiple hidden>
  <pre id="extDocumentPreview" class="ext-document-preview" hidden></pre>
  <div class="ext-dialog-actions"><button type="button" class="ext-btn" id="extConsentDeny"></button><button type="button" class="ext-btn ext-btn-primary" id="extConsentAllow"></button></div>
 `;
 document.body.append(consentDialog);
 const q=id=>root.querySelector('#'+id)||consentDialog.querySelector('#'+id);
 const tr=k=>I18N[k]?.[lang]??I18N[k]?.[1]??k;

 let consentResolver=null;
 const filesInput=q('extDocumentFiles'),previewBlock=q('extDocumentPreview'),allow=q('extConsentAllow');
 const askConsent=async({apiId,operation,moduleId,signal,accept,preview,payload})=>{
  if(consentResolver||signal?.aborted)return false;
  let mode=accept?'pick':preview?'cloud':null;
  if(apiId==='ai.model.request'){
   try{
    const config=validatePureModelRequest(payload);
    preview=JSON.stringify({provider:config.providerId,model:config.modelId,maxOutputTokens:config.maxOutputTokens,messages:config.messages},null,2);
    config.apiKey=null;
    mode='pure';
   }catch{return false;}
  }
  if(apiId==='viewer.open'||apiId==='viewer.edit'){
   if(typeof payload?.resourceId!=='string'||payload.resourceId.length>1024)return false;
   mode='viewer';preview=payload.resourceId;
  }
  q('extConsentTitle').textContent=tr(mode==='pick'?'documentPickTitle':mode==='cloud'?'documentCloudTitle':'consentTitle');
  q('extConsentDesc').textContent=tr(mode==='pick'?'documentPickDesc':mode==='cloud'?'documentCloudDesc':mode==='pure'?'pureModelConsentDesc':'consentDesc')
   .replace('{mod}',moduleId||'?')
   .replace('{api}',apiId)
   .replace('{op}',operation);
  filesInput.hidden=mode!=='pick';
  filesInput.value='';
  filesInput.accept=accept||'';
  filesInput.setAttribute('aria-label',tr('documentPickTitle'));
  previewBlock.hidden=mode!=='cloud'&&mode!=='pure'&&mode!=='viewer';
  previewBlock.textContent=preview||'';
  q('extConsentDeny').textContent=tr('deny');
  allow.textContent=tr(mode==='cloud'?'documentCloudTitle':'allowOnce');
  allow.disabled=mode==='pick';
  q('extConsentClose').replaceChildren(svg('close'));
  q('extConsentClose').setAttribute('aria-label',tr('close'));
  return new Promise(resolve=>{
   const abort=()=>finishConsent(false);
   consentResolver=value=>{
    signal?.removeEventListener('abort',abort);
    resolve(value);
   };
   signal?.addEventListener('abort',abort,{once:true});
   consentDialog.showModal();
  });
 };
 const finishConsent=allowed=>{
  const result=allowed&&!filesInput.hidden?[...filesInput.files]:allowed;
  const r=consentResolver;consentResolver=null;
  filesInput.value='';
  previewBlock.textContent='';
  if(consentDialog.open)consentDialog.close();
  r?.(result);
 };
 filesInput.onchange=()=>{allow.disabled=!filesInput.files.length;};
 allow.onclick=()=>finishConsent(true);
 q('extConsentDeny').onclick=()=>finishConsent(false);
 q('extConsentClose').onclick=()=>finishConsent(false);
 consentDialog.addEventListener('cancel',e=>{e.preventDefault();finishConsent(false);});

 const registry=createApiRegistry({storage,actorId,audit,authorize:askConsent,getPermissionMode});
 let chatAiServices=null;
 if(typeof chatAiHooks?.createServices==='function'){
  try{chatAiServices=await chatAiHooks.createServices({actorId,audit,pickDocuments:askConsent,approveDocumentCloud:askConsent});}catch{chatAiServices=null;}
 }
 const manager=createExtensionManager({
  actorId,
  storage,
  apiRegistry:registry,
  commandCoreHooks,
  chatAiServices,
  audit,
  authorize:askConsent,
  getPaletteVars,
  getStyle,
  getLanguage:()=>lang,
 });
 await manager.init();

 const setStatus=(msg,kind='')=>{
  statusMsg=msg;statusKind=kind;
  const node=q('extStatus');
  node.textContent=msg;
  node.dataset.kind=kind;
 };

 const compIcon=comp=>({Chat:'layers',AI:'api',Storage:'storage',WPS:'terminal',Service:'layers',UI:'layers'}[comp]||'api');

 function renderStaticLabels(){
  const isApi=activeView==='api';
  q('extPageIcon').replaceChildren(svg(isApi?'api':'modules'));
  q('extPageTitle').textContent=tr(isApi?'apiTitle':'modTitle');
  q('extApiPanel').hidden=!isApi;
  q('extModPanel').hidden=isApi;
  q('extMountBtn').hidden=isApi;
  q('extGuideBtn').hidden=isApi;
  q('extModuleActions').hidden=isApi;
  root.classList.toggle('ext-modules-view',!isApi);

  q('extApiSearch').placeholder=tr('apiSearch');
  q('extApiSearch').setAttribute('aria-label',tr('apiSearch'));
  q('extModSearch').placeholder=tr('modSearch');
  q('extModSearch').setAttribute('aria-label',tr('modSearch'));

  q('extApiBatch').replaceChildren(svg('shield'),el('span','',tr('batchPerm')));
  q('extApiDownload').replaceChildren(svg('download'),el('span','',tr('download')));
  q('extMountBtn').replaceChildren(svg('plus'),el('span','',tr('mount')));
  q('extGuideBtn').replaceChildren(svg('guide'),el('span','',tr('guide')));
  q('extBackupBtn').replaceChildren(svg('download'),el('span','',tr('backup')));
  q('extRestoreBtn').replaceChildren(svg('upload'),el('span','',tr('restore')));
  // Compact layouts can hide labels without hiding their accessible names.
  for(const [id,key] of [['extApiBatch','batchPerm'],['extApiDownload','download'],['extMountBtn','mount'],['extGuideBtn','guide'],['extBackupBtn','backup'],['extRestoreBtn','restore']]){
   const button=q(id);button.title=tr(key);button.setAttribute('aria-label',tr(key));
  }

  q('extPermClose').replaceChildren(svg('close'));
  q('extPermClose').setAttribute('aria-label',tr('close'));
  q('extPermCancel').textContent=tr('cancel');
  q('extPermSave').textContent=tr('save');
  q('extPermLegend').textContent=tr('permLegend');

  q('extMountTitle').textContent=tr('mount');
  q('extMountClose').replaceChildren(svg('close'));
  q('extMountClose').setAttribute('aria-label',tr('close'));
  q('extMountHint').textContent=tr('installHint');
  q('extPickZip').replaceChildren(svg('upload'),el('span','',tr('pickZip')));
  q('extPickFolder').replaceChildren(svg('folder'),el('span','',tr('pickFolder')));
  q('extApproveInitialLabel').textContent=tr('approveOnInstall');
  q('extMountCancel').textContent=tr('cancel');

  q('extDetailClose').replaceChildren(svg('close'));
  q('extDetailClose').setAttribute('aria-label',tr('close'));
  q('extUninstallTitle').textContent=tr('uninstallTitle');
  q('extUninstallClose').replaceChildren(svg('close'));
  q('extUninstallClose').setAttribute('aria-label',tr('close'));
  q('extDeleteDataLabel').textContent=tr('deleteData');
  q('extUninstallCancel').textContent=tr('cancel');
  q('extUninstallConfirm').textContent=tr('remove');

  q('extRestoreTitle').textContent=tr('restoreTitle');
  q('extRestoreClose').replaceChildren(svg('close'));
  q('extRestoreClose').setAttribute('aria-label',tr('close'));
  q('extRestoreApprovePermsLabel').textContent=tr('restoreApprovePerms');
  q('extRestoreApplyPoliciesLabel').textContent=tr('restoreApplyPolicies');
  q('extRestoreOverwriteSameLabel').textContent=tr('restoreOverwriteSame');
  q('extRestoreCancel').textContent=tr('cancel');
  q('extRestoreConfirm').textContent=tr('restoreConfirm');
 }

 function renderApis(){
  const query=q('extApiSearch').value.trim();
  const items=registry.listApis({query,includeInternal:false,includeReserved:true,locale:LOCALES[lang]||'zh'});
  const list=q('extApiList');
  list.replaceChildren();
  if(activeView==='api')q('extPageCount').textContent=`${items.length} ${tr('countItems')}`;
  q('extApiDownload').disabled=!items.length;
  if(!items.length){
   list.append(el('div','ext-empty',tr('emptyApi')));
   return;
  }
  for(const item of items){
   const entry=el('div','ext-entry');
   const row=el('div','ext-row');
   const ico=el('div','ext-ico');ico.append(svg(compIcon(item.component)));
   const main=el('div','ext-row-main');
   const nameLine=el('div','ext-row-name');
   const apiName=el('span','ext-api-name',item.id);apiName.title=item.id;nameLine.append(apiName);
   if(item.reserved)nameLine.append(el('span','ext-pill',tr('reserved')));
   main.append(nameLine,el('div','ext-row-meta',`${item.component} · v${item.version} · ${item.descriptionText}`));

   const hexBtn=el('button','ext-hex',item.hex);
   hexBtn.type='button';
   hexBtn.title=item.policyCode;
   hexBtn.setAttribute('aria-label',`${item.id} ${item.hex}`);
   hexBtn.disabled=item.reserved;
   hexBtn.onclick=()=>openPermissionEditor(item,false);

   const expand=el('button','ext-expand');
   expand.type='button';
   const open=expandedApis.has(item.id);
   expand.setAttribute('aria-expanded',String(open));
   expand.setAttribute('aria-label',`${item.id} ${tr('contractHeading')}`);
   expand.innerHTML=ICONS.chevron;

   const contract=el('div','ext-contract');
   contract.hidden=!open;
   contract.append(el('div','ext-row-name',tr('contractHeading')));
   const grid=el('div','ext-contract-grid');
   const pairs=[
    [tr('provider'),item.providerId],
    [tr('version'),item.version],
    [tr('status'),item.reserved?tr('reserved'):item.providerStatus],
    [tr('ops'),item.operations.join(', ')],
    [tr('currentPerm'),`${item.policyCode} (${item.hex})`],
    [tr('errors'),item.errors.join(', ')],
   ];
   for(const [k,v] of pairs){
    grid.append(el('div','ext-contract-key',k),el('div','ext-contract-val',v));
   }
   const code=el('pre','ext-contract-code',JSON.stringify({
    method:'module.api.invoke',
    endpoint:item.id,
    api_version:item.version,
    input_schema:item.inputSchema,
    output_schema:item.outputSchema,
   },null,2));
   contract.append(grid,code);

   const toggle=()=>{
    const next=expand.getAttribute('aria-expanded')!=='true';
    expand.setAttribute('aria-expanded',String(next));
    contract.hidden=!next;
    if(next)expandedApis.add(item.id);else expandedApis.delete(item.id);
   };
   expand.onclick=toggle;
   main.onclick=toggle;

   row.append(ico,main,hexBtn,expand);
   entry.append(row,contract);
   list.append(entry);
  }
 }

 let permDraft=null,permTarget=null,permBatch=false;
 function drawPermGrid(){
  q('extPermHex').textContent=encodeHex(permDraft);
  const grid=q('extPermGrid');
  grid.replaceChildren();
  OPERATIONS.forEach((op,idx)=>{
   const mode=permDraft[op];
   const card=el('button','ext-perm-card');
   card.type='button';
   card.dataset.mode=mode;
   card.append(el('strong','',`${op}${mode}`),el('small','',`${I18N.opNames[op][lang]} · ${I18N.modeNames[mode][lang]}`));
   card.onclick=()=>{
    permDraft[op]=MODES[(MODES.indexOf(permDraft[op])+1)%3];
    drawPermGrid();
    grid.children[idx]?.focus();
   };
   grid.append(card);
  });
 }

 function openPermissionEditor(apiItem,batch=false){
  permBatch=batch;
  permTarget=apiItem;
  if(batch){
   const total=registry.listApis({includeInternal:false,includeReserved:false}).length;
   permDraft={R:'-',W:'-',X:'-',D:'-'};
   q('extPermTitle').textContent=tr('batchPerm');
   q('extPermDesc').textContent=`${tr('batchDesc').replace('{n}',String(total))} ${tr('batchWarn')}`;
  }else{
   permDraft={...apiItem.policy};
   q('extPermTitle').textContent=apiItem.id;
   q('extPermDesc').textContent=`${apiItem.component} · ${apiItem.descriptionText}`;
  }
  drawPermGrid();
  q('extPermDialog').showModal();
 }

 q('extPermSave').onclick=async()=>{
  try{
   if(permBatch){
    const res=await registry.updateAllApiPolicies(permDraft);
    setStatus(`${tr('batchPerm')} (${res.updated} → ${res.hex})`);
   }else if(permTarget){
    const res=await registry.setApiPolicy(permTarget.id,permDraft);
    setStatus(`${res.apiId} → ${res.hex}`);
   }
   q('extPermDialog').close();
   renderApis();
  }catch(err){
   setStatus(err.code||err.message,'error');
  }
 };
 q('extPermClose').onclick=q('extPermCancel').onclick=()=>q('extPermDialog').close();
 q('extApiBatch').onclick=()=>openPermissionEditor(null,true);

 q('extApiDownload').onclick=()=>{
  const query=q('extApiSearch').value.trim();
  const payload=exportExtensionContracts(registry,{query,locale:LOCALES[lang]||'zh',clusterVersion});
  if(!payload.record_count)return;
  const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json;charset=utf-8'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url;
  a.download=`cluster-api-contracts${query?'-filtered':''}.json`;
  document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
 };


 // Guide uses the Chat attachment collection and its native read-only text
 // viewer. These blobs never enter a Chat room or the install pipeline.
 let guideCards=null,guideViewer=null,guideEpoch=0;
 const guideIcon=key=>ICONS[key]||ICONS.modules;
 function closeGuide(){guideEpoch++;guideViewer?.dispose();guideViewer=null;guideCards?.close();}
 function downloadGuide(file){
  const url=URL.createObjectURL(file.blob),a=document.createElement('a');
  a.href=url;a.download=file.name;document.body.append(a);
  try{modalGuard.clickDownload(a)}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)}
 }
 q('extGuideBtn').onclick=async()=>{
  const button=q('extGuideBtn');
  if(button.disabled)return;
  const token=++guideEpoch;
  button.disabled=true;
  const alive=()=>token===guideEpoch&&activeView==='modules'&&host.isConnected&&!host.closest('[hidden]');
  try{
   if(!modalGuard||typeof clusterVersion!=='string'||!clusterVersion||activeView!=='modules')throw Error('GUIDE_UNAVAILABLE');
   const files=await developerGuideFiles(registry,{locale:LOCALES[lang]||'zh',clusterVersion});
   if(!alive())return;
   if(!guideCards){
    guideCards=createAttachmentCards({language:()=>LOCALES[lang]||'zh',icon:guideIcon,guard:modalGuard,dialogClass:'extension-guide-attachment',downloadCollection:async(files,current)=>{
     const {buildNativeFilesZip}=await import('../chat/history-zip.mjs');
     if(!current())return;
     const blob=await buildNativeFilesZip(files,async file=>{
      if(!current())throw Error('GUIDE_CLOSED');
      return [new Uint8Array(await file.blob.arrayBuffer())];
     });
     if(current())downloadGuide({name:'cluster-extension-developer-guide.zip',blob});
    }});
   }
   guideCards.openCollection(files,{name:tr('guide'),returnFocus:button,previewFile:async file=>{
    const visible=()=>alive()&&!!document.querySelector('dialog.extension-guide-attachment[open]');
    if(!visible())return;
    try{
     const {createCodeEditor}=await import('../chat/code-editor.mjs');
     if(!visible())return;
     if(!guideViewer){
      guideViewer=createCodeEditor({language:LOCALES[lang]||'zh',openModal:d=>modalGuard.open(d)});
      guideViewer.getDialog().classList.add('extension-guide-viewer');
     }
     const io=Object.freeze({
      async read(_file,{signal}={}){signal?.throwIfAborted();if(!visible())throw Error('GUIDE_CLOSED');const bytes=new Uint8Array(await file.blob.arrayBuffer());signal?.throwIfAborted();return {bytes,editable:false};},
      async download(){if(!visible())throw Error('GUIDE_CLOSED');downloadGuide(file);}
     });
     await guideViewer.open({file,io,editable:false});
    }catch{if(visible())setStatus(tr('guideUnavailable'),'error')}
   }});
  }catch{if(alive())setStatus(tr('guideUnavailable'),'error')}finally{button.disabled=false}
 };
 function renderModules(){
  const query=q('extModSearch').value.trim().toLowerCase();
  const all=manager.getModules();
  const items=query?all.filter(m=>`${m.id} ${localized(m.name,lang)} ${localized(m.description,lang)}`.toLowerCase().includes(query)):all;
  const list=q('extModList');
  list.replaceChildren();
  if(activeView==='modules')q('extPageCount').textContent=`${items.length} ${tr('countMods')}`;
  if(!items.length){
   list.append(el('div','ext-empty',tr('emptyMod')));
   return;
  }
  for(const m of items){
   const row=el('div','ext-row');
   row.style.borderBottom='1px solid var(--border)';
   const ico=el('div','ext-ico');ico.append(svg(m.icon||'modules'));
   const main=el('div','ext-row-main');
   const nameLine=el('div','ext-row-name');
   nameLine.append(el('span','',localized(m.name,lang)));
   const pillClass=m.enabled&&m.state==='ENABLED'?'ext-pill ext-pill-on':'ext-pill';
   nameLine.append(el('span',pillClass,tr(m.state==='PAUSED'?'paused':m.enabled?'enabled':'disabled')));
   if(m.pendingPermissions?.length){
    nameLine.append(el('span','ext-pill ext-pill-warn',`${tr('pendingPerm')} (${m.pendingPermissions.length})`));
   }
   const caps=el('div','ext-caps');
   if(m.capabilities?.sidebar)caps.append(el('span','ext-pill','UI'));
   if(m.capabilities?.cli?.length)caps.append(el('span','ext-pill',`CLI:${m.capabilities.cli.length}`));
   if(m.capabilities?.services?.length)caps.append(el('span','ext-pill',`Service:${m.capabilities.services.length}`));
   main.append(nameLine,el('div','ext-row-meta',`${m.id} · v${m.activeVersion} · ${localized(m.description,lang)}`),caps);
   main.onclick=()=>void openDetails(m.id);

   const actions=el('div','ext-row-actions');
   const infoBtn=el('button','ext-btn',tr('details'));
   infoBtn.type='button';
   infoBtn.prepend(svg('info'));
   infoBtn.onclick=()=>void openDetails(m.id);

   const toggleBtn=el('button','ext-btn',tr(m.enabled?'disable':'enable'));
   toggleBtn.type='button';
   toggleBtn.prepend(svg('power'));
   toggleBtn.onclick=async()=>{
    try{
     if(m.enabled)await manager.disableModule(m.id);
     else await manager.enableModule(m.id);
     setStatus(`${localized(m.name,lang)} → ${tr(m.enabled?'disabled':'enabled')}`);
    }catch(err){setStatus(err.code||err.message,'error');}
   };

   const rmBtn=el('button','ext-btn ext-btn-danger',tr('remove'));
   rmBtn.type='button';
   rmBtn.prepend(svg('trash'));
   rmBtn.onclick=()=>openUninstall(m);

   actions.append(infoBtn,toggleBtn,rmBtn);
   row.append(ico,main,actions);
   list.append(row);
  }
 }

 async function openDetails(id){
  const details=await manager.getModuleDetails(id);
  if(!details)return;
  const {module:m,approvedPermissions,pendingPermissions,dataBytes,dataKeys,versions}=details;
  q('extDetailTitle').textContent=`${localized(m.name,lang)} (${m.id})`;
  const body=q('extDetailBody');
  body.replaceChildren();
  const dl=el('dl','ext-detail-kv');
  const pairs=[
   ['ID',m.id],
   [tr('version'),`v${m.activeVersion}${m.previousVersion?` (prev: v${m.previousVersion})`:''}`],
   [tr('status'),m.state],
   ['UI',m.capabilities?.sidebar?'sidebar':'—'],
   ['CLI',m.capabilities?.cli?.join(', ')||'—'],
   ['Services',m.capabilities?.services?.join(', ')||'—'],
   ['Storage',`${dataKeys} keys (${dataBytes} B)`],
   ['Versions',versions.map(v=>`${v.version} [${v.status}]`).join(', ')],
  ];
  for(const [k,v] of pairs)dl.append(el('dt','',k),el('dd','',v));
  body.append(dl);

  const pWrap=el('div','ext-perm-list');
  pWrap.append(el('div','ext-row-meta',`Approved APIs: ${approvedPermissions.join(', ')||'—'}`));
  if(pendingPermissions.length){
   for(const api of pendingPermissions)pWrap.append(el('div','ext-perm-item',`⚠ ${api}`));
  }
  body.append(pWrap);

  const acts=q('extDetailActions');
  acts.replaceChildren();
  if(pendingPermissions.length){
   const approveBtn=el('button','ext-btn ext-btn-primary',tr('approvePerm'));
   approveBtn.type='button';
   approveBtn.onclick=async()=>{
    try{
     await manager.approvePermissions(m.id);
     q('extDetailDialog').close();
     setStatus(`${m.id}: ${tr('approvePerm')}`);
    }catch(err){setStatus(err.code||err.message,'error');}
   };
   acts.append(approveBtn);
  }
  if(approvedPermissions.length){
   const revokeBtn=el('button','ext-btn ext-btn-danger',tr('revokePerm'));
   revokeBtn.type='button';
   revokeBtn.onclick=async()=>{
    try{
     await manager.revokePermissions(m.id);
     q('extDetailDialog').close();
     setStatus(`${m.id}: ${tr('revokePerm')}`);
    }catch(err){setStatus(err.code||err.message,'error');}
   };
   acts.append(revokeBtn);
  }
  if(m.previousVersion){
   const rbBtn=el('button','ext-btn',tr('rollback'));
   rbBtn.type='button';
   rbBtn.onclick=async()=>{
    try{
     await manager.rollbackModule(m.id);
     q('extDetailDialog').close();
     setStatus(`${m.id}: ${tr('rollback')}`);
    }catch(err){setStatus(err.code||err.message,'error');}
   };
   acts.append(rbBtn);
  }
  if(m.enabled){
   const pBtn=el('button','ext-btn',tr('pause'));
   pBtn.type='button';
   pBtn.onclick=async()=>{await manager.pauseModule(m.id);q('extDetailDialog').close();};
   acts.append(pBtn);
  }else if(m.state==='PAUSED'){
   const rBtn=el('button','ext-btn',tr('resume'));
   rBtn.type='button';
   rBtn.onclick=async()=>{await manager.resumeModule(m.id);q('extDetailDialog').close();};
   acts.append(rBtn);
  }
  const done=el('button','ext-btn',tr('close'));
  done.type='button';done.onclick=()=>q('extDetailDialog').close();
  acts.append(done);
  q('extDetailDialog').showModal();
 }
 q('extDetailClose').onclick=()=>q('extDetailDialog').close();

 let uninstallTarget=null;
 function openUninstall(m){
  uninstallTarget=m;
  q('extUninstallDesc').textContent=tr('uninstallDesc').replace('{name}',localized(m.name,lang));
  q('extDeleteData').checked=false;
  q('extUninstallDialog').showModal();
 }
 q('extUninstallClose').onclick=q('extUninstallCancel').onclick=()=>{uninstallTarget=null;q('extUninstallDialog').close();};
 q('extUninstallConfirm').onclick=async()=>{
  if(!uninstallTarget)return;
  const target=uninstallTarget;uninstallTarget=null;
  const deleteData=q('extDeleteData').checked;
  q('extUninstallDialog').close();
  try{
   await manager.uninstallModule(target.id,{deleteData});
   setStatus(`${target.id} uninstalled`);
  }catch(err){setStatus(err.code||err.message,'error');}
 };

 q('extMountBtn').onclick=()=>{q('extMountStatus').textContent='';q('extMountDialog').showModal();};
 q('extMountClose').onclick=q('extMountCancel').onclick=()=>q('extMountDialog').close();
 q('extPickZip').onclick=()=>q('extZipInput').click();
 q('extPickFolder').onclick=()=>{
  if(!('webkitdirectory' in q('extFolderInput'))){
   q('extMountStatus').textContent=tr('folderUnsupported');
   return;
  }
  q('extFolderInput').click();
 };

 const finishInstall=async runner=>{
  q('extMountStatus').textContent='';
  try{
   const approve=q('extApproveInitial').checked;
   const res=await runner({enable:true,approveInitialPermissions:approve});
   const msg=res.pendingPermissions?.length
    ?tr('installPending').replace('{name}',localized(res.manifest.name,lang)).replace('{ver}',res.manifest.version)
    :tr('installOk').replace('{name}',localized(res.manifest.name,lang)).replace('{ver}',res.manifest.version);
   setStatus(msg);
   q('extMountDialog').close();
  }catch(err){
   q('extMountStatus').textContent=`${err.code||'INSTALL_FAILED'}: ${err.message||''}`;
   setStatus(err.code||'INSTALL_FAILED','error');
  }
 };

 q('extZipInput').onchange=async e=>{
  const file=e.target.files?.[0];e.target.value='';
  if(!file)return;
  await finishInstall(opts=>manager.installFromZip(file,opts));
 };
 q('extFolderInput').onchange=async e=>{
  const files=e.target.files;
  if(!files?.length){e.target.value='';return;}
  const snapshot=[...files];e.target.value='';
  await finishInstall(opts=>manager.installFromFolder(snapshot,opts));
 };

 q('extBackupBtn').onclick=async()=>{
  try{
   const {blob}=await manager.exportBackup();
   const url=URL.createObjectURL(blob);
   const a=document.createElement('a');
   a.href=url;a.download=`cluster-extensions-backup-${new Date().toISOString().slice(0,10)}.zip`;
   document.body.append(a);a.click();a.remove();
   setTimeout(()=>URL.revokeObjectURL(url),1000);
   setStatus(tr('backupDone'));
  }catch(err){setStatus(err.code||err.message,'error');}
 };
 let pendingRestoreFile=null;
 let pendingRestoreSummary=null;
 const syncRestoreConfirmState=()=>{
  const hasConflict=Boolean(pendingRestoreSummary?.conflicts?.length);
  const allowed=!hasConflict||q('extRestoreOverwriteSame').checked;
  q('extRestoreConfirm').disabled=!allowed;
  q('extRestoreStatus').textContent=(hasConflict&&!allowed)?tr('restoreConflictWarn'):'';
 };
 q('extRestoreOverwriteSame').onchange=syncRestoreConfirmState;
 q('extRestoreClose').onclick=q('extRestoreCancel').onclick=()=>{
  pendingRestoreFile=null;
  pendingRestoreSummary=null;
  q('extRestoreDialog').close();
 };
 q('extRestoreConfirm').onclick=async()=>{
  if(!pendingRestoreFile)return;
  const file=pendingRestoreFile;
  const opts={
   overwrite:true,
   overwriteSameVersion:q('extRestoreOverwriteSame').checked,
   approveBackupPermissions:q('extRestoreApprovePerms').checked,
   applyApiPolicies:q('extRestoreApplyPolicies').checked,
  };
  try{
   const res=await manager.restoreBackup(file,opts);
   pendingRestoreFile=null;
   pendingRestoreSummary=null;
   q('extRestoreDialog').close();
   setStatus(tr('restoreDone').replace('{n}',String(res.restored)));
  }catch(err){
   q('extRestoreStatus').textContent=`${err.code||'RESTORE_FAILED'}: ${err.message||''}`;
   setStatus(err.code||err.message,'error');
  }
 };
 q('extRestoreBtn').onclick=()=>q('extRestoreInput').click();
 q('extRestoreInput').onchange=async e=>{
  const file=e.target.files?.[0];e.target.value='';
  if(!file)return;
  try{
   const summary=await manager.previewBackup(file);
   pendingRestoreFile=file;
   pendingRestoreSummary=summary;
   q('extRestoreSummary').textContent=tr('restoreSummary')
    .replace('{n}',String(summary.moduleCount))
    .replace('{p}',String(summary.policyCount))
    .replace('{c}',String(summary.conflicts.length))
    .replace('{e}',String(summary.permissionChanges.length));
   const details=q('extRestoreDetails');
   details.replaceChildren();
   for(const modInfo of summary.modules){
    details.append(el('div','ext-perm-item',`${modInfo.id} · v${modInfo.version}`));
   }
   for(const ch of summary.permissionChanges){
    details.append(el('div','ext-perm-item',`⚠ ${tr('restorePermDetail')}${ch.moduleId} (${ch.elevatedPermissions.join(', ')})`));
   }
   for(const cf of summary.conflicts){
    details.append(el('div','ext-perm-item',`⚠ ${cf.moduleId}@${cf.version}`));
   }
   q('extRestoreApprovePerms').checked=false;
   q('extRestoreApplyPolicies').checked=false;
   q('extRestoreOverwriteSame').checked=false;
   q('extRestoreOverwriteWrap').hidden=!summary.conflicts.length;
   syncRestoreConfirmState();
   q('extRestoreDialog').showModal();
  }catch(err){
   setStatus(err.code||err.message,'error');
  }
 };

 q('extApiSearch').oninput=renderApis;
 q('extModSearch').oninput=renderModules;

 const notifySidebar=()=>{
  if(typeof onSidebarChange==='function')onSidebarChange(manager.getSidebarEntries());
 };
 const unsubMgr=manager.subscribe(()=>{
  renderModules();
  notifySidebar();
 });
 const unsubReg=registry.subscribe(()=>{
  if(activeView==='api')renderApis();
 });

 function setView(view){
  if(view!=='modules')closeGuide();
  activeView=view==='modules'?'modules':'api';
  renderStaticLabels();
  if(activeView==='api')renderApis();
  else renderModules();
 }

 function setLanguage(nextLang){
  lang=nextLang;
  renderStaticLabels();
  renderApis();
  renderModules();
  guideCards?.localize();
  guideViewer?.setLanguage(LOCALES[lang]||'zh');
  manager.syncLanguage(nextLang);
 }

 function syncTheme(paletteVars,style=getStyle()){
  manager.syncTheme(paletteVars,style);
 }

 renderStaticLabels();
 renderApis();
 renderModules();
 notifySidebar();
 if(statusMsg)setStatus(statusMsg,statusKind);

 return Object.freeze({
  manager,
  registry,
  setView,
  closeGuide,
  setLanguage,
  syncTheme,
  getSidebarEntries:manager.getSidebarEntries,
  mountUiFrame:manager.mountUiFrame,
  unmountUiFrame:manager.unmountUiFrame,
  dispose(){
   closeGuide();guideCards?.dispose();
   finishConsent(false);
   consentDialog.remove();
   chatAiServices?.aiService?.dispose?.();
   unsubMgr();
   unsubReg();
   manager.dispose();
   storage.close();
   host.replaceChildren();
  },
 });
}
