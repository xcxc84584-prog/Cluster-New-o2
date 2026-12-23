const locales=['zh','en','fr','ja','es','hi'];
const i18n=(...words)=>Object.freeze(Object.fromEntries(locales.map((key,i)=>[key,words[i]])));
function spec(parts,description,required=[],optional=[],extra={}){
 const id=parts.join('.'),path=parts.join(' '),action=parts.at(-1);
 return Object.freeze({id,path,parts:Object.freeze(parts),action,engine:'artifact',mode:parts[1]||null,version:'V1',label:i18n(...locales.map(()=>action)),description,defaultPermission:extra.requiresConsent?'QUERY':'AUTO',...extra,required:Object.freeze(required),optional:Object.freeze(optional),usage:[path,...required.map(x=>'--'+x+' <'+x+'>'),...optional.map(x=>'[--'+x+' <'+x+'>]')].join(' ')});
}
export const ARTIFACT_NODES=Object.freeze([
 spec(['artifact'],i18n('管理產出的附件','Manage generated attachments','Gérer les pièces jointes générées','生成された添付ファイルを管理','Gestionar archivos adjuntos generados','बनाए गए अटैचमेंट प्रबंधित करें')),
 spec(['artifact','md'],i18n('Markdown 文件命令','Markdown document commands','Commandes des documents Markdown','Markdown 文書コマンド','Comandos de documentos Markdown','Markdown दस्तावेज़ कमांड')),
]);
const md=(a,words,required,optional)=>spec(['artifact','md',a],i18n(...words),required,optional);
export const ARTIFACT_COMMANDS=Object.freeze([
 md('create',['建立 Markdown 草稿','Create a Markdown draft','Créer un brouillon Markdown','Markdown の下書きを作成','Crear un borrador Markdown','Markdown ड्राफ़्ट बनाएँ'],['name']),
 md('write',['取代草稿內容','Replace draft content','Remplacer le contenu du brouillon','下書きの内容を置き換える','Reemplazar el contenido del borrador','ड्राफ़्ट की सामग्री बदलें'],['id','content-ref'],['if-version','if-revision']),
 md('append',['追加 Markdown 內容','Append Markdown content','Ajouter du contenu Markdown','Markdown の内容を追記','Añadir contenido Markdown','Markdown सामग्री जोड़ें'],['id','content-ref'],['if-version','if-revision']),
 md('read',['讀取 Markdown 原始碼','Read Markdown source','Lire la source Markdown','Markdown ソースを読む','Leer el código Markdown','Markdown स्रोत पढ़ें'],['id']),
 md('inspect',['查看大小、版本與狀態','Inspect size, version, and state','Consulter la taille, la version et l’état','サイズ、バージョン、状態を確認','Consultar el tamaño, la versión y el estado','आकार, संस्करण और स्थिति देखें'],['id']),
 md('validate',['驗證 Markdown 草稿','Validate a Markdown draft','Valider un brouillon Markdown','Markdown の下書きを検証','Validar un borrador Markdown','Markdown ड्राफ़्ट की जाँच करें'],['id'],['if-revision']),
 md('commit',['提交完整文件版本','Commit a complete document version','Enregistrer une version complète','文書の完全なバージョンを確定','Confirmar una versión completa','पूरा दस्तावेज़ संस्करण जमा करें'],['id'],['if-revision']),
 md('export',['匯出已提交版本為 Chat 附件','Export a committed version to Chat','Exporter une version validée vers le chat','確定版をチャット添付に出力','Exportar una versión confirmada al chat','जमा किया संस्करण चैट में निर्यात करें'],['id','target']),
 md('delete',['刪除 Artifact 文件','Delete an artifact document','Supprimer un document généré','成果物の文書を削除','Eliminar un documento generado','आर्टिफ़ैक्ट दस्तावेज़ हटाएँ'],['id']),
]);
// PDF source commands share the Artifact lifecycle but never operate on MD IDs.
const pdf=(action,mdAction=action,required,optional)=>{
 const original=ARTIFACT_COMMANDS.find(c=>c.action===mdAction);
 const descriptions=Object.fromEntries(locales.map(l=>[l,original.description[l].replaceAll('Markdown','PDF')]));
 return spec(['artifact','pdf',action],Object.freeze(descriptions),required??original.required,optional??(action==='create'?['style','format']:original.optional));
};
export const PDF_NODES=Object.freeze([spec(['artifact','pdf'],i18n('PDF 文件命令','PDF document commands','Commandes PDF','PDF 文書コマンド','Comandos PDF','PDF दस्तावेज़ कमांड'))]);
export const PDF_COMMANDS=Object.freeze([
 ...ARTIFACT_COMMANDS.map(c=>pdf(c.action)),
 pdf('compose','write'),pdf('render','validate'),
 spec(['artifact','pdf','stream-read'],i18n('讀取已提交 PDF 的二進位區段','Read committed PDF binary range','Lire une plage binaire PDF','確定 PDF の範囲を読む','Leer rango binario PDF','PDF बाइनरी खंड पढ़ें'),['id','offset','length'],['if-version']),
 spec(['artifact','pdf','check'],i18n('讀取 PDF 排版檢查','Read PDF layout check','Lire le contrôle de mise en page','PDF レイアウト診断','Leer revisión de diseño','PDF लेआउट जाँच'),['id']),
 spec(['artifact','pdf','review-page'],i18n('依權限設定將指定頁面影像送給模型檢視','Send a single PDF page image to the model under the selected permission policy','Envoyer une page PDF au modèle selon la politique d’autorisation','権限設定に従って指定 PDF ページ画像をモデルへ送信する','Enviar una página PDF al modelo según la política de permisos','अनुमति नीति के अनुसार PDF पृष्ठ की छवि मॉडल को भेजें'),['id','if-revision','page'],[],{requiresConsent:true,chatOnly:true}),
 spec(['artifact','pdf','repair'],i18n('驗證候選修復排版','Validate candidate layout repair','Valider la correction de mise en page','レイアウト修正を検証','Validar reparación de diseño','लेआउट सुधार सत्यापित करें'),['id','content-ref','if-revision']),

]);
const tmpl=(action,words,required=[],optional=[])=>spec(['artifact','pdf','template',action],i18n(...words),required,optional);
export const TEMPLATE_NODES=Object.freeze([spec(['artifact','pdf','template'],i18n('自主註冊模板','Registered templates','Modèles enregistrés','登録テンプレート','Plantillas registradas','पंजीकृत टेम्पलेट'))]);
export const TEMPLATE_COMMANDS=Object.freeze([
 tmpl('register-text',['註冊 Markdown 提示詞','Register Markdown prompt','Enregistrer une consigne Markdown','Markdown 指示を登録','Registrar instrucción Markdown','Markdown निर्देश पंजीकृत करें'],[],['name','template-id','text','content-ref']),
 tmpl('register-upload',['選取本地模板文件','Register local template files','Enregistrer des fichiers locaux','ローカルテンプレートを登録','Registrar archivos locales','स्थानीय टेम्पलेट फ़ाइलें पंजीकृत करें'],[],['name','template-id','role']),
 tmpl('register-mount',['註冊掛載模板文件','Register mounted template file','Enregistrer un fichier monté','マウント済みファイルを登録','Registrar archivo montado','माउंटेड टेम्पलेट पंजीकृत करें'],['resource','role'],['path','name','template-id']),
 tmpl('read-file',['讀取模板文件區段','Read template file range','Lire une plage du fichier','テンプレートファイルの範囲を読む','Leer rango de archivo','टेम्पलेट फ़ाइल का भाग पढ़ें'],['template-id','file-id'],['offset','length']),
 tmpl('analyze',['提取 Example 排版特徵','Extract example layout features','Extraire les caractéristiques de mise en page','例のレイアウト特徴を抽出','Extraer características de diseño','उदाहरण लेआउट विशेषताएँ'],['template-id']),
 tmpl('list',['列出已註冊模板','List registered templates','Lister les modèles enregistrés','登録済みテンプレート一覧','Listar plantillas registradas','पंजीकृत टेम्पलेट सूची']),
 tmpl('inspect',['檢查模板及缺失文件','Check template and missing files','Vérifier le modèle et les fichiers manquants','テンプレートと不足ファイルの確認','Comprobar plantilla y archivos ausentes','टेम्पलेट और गुम फ़ाइलें जाँचें'],['template-id']),
 tmpl('use',['讀取模板提示詞','Read template prompt','Lire la consigne du modèle','テンプレート指示を読む','Leer instrucción de plantilla','टेम्पलेट निर्देश पढ़ें'],['template-id']),
 tmpl('unregister',['註銷指定模板','Unregister specified template','Désinscrire le modèle indiqué','指定テンプレートの登録解除','Anular registro de plantilla','निर्दिष्ट टेम्पलेट हटाएँ'],['template-id']),
 tmpl('unregister-missing',['註銷所有已缺失模板','Unregister all missing templates','Désinscrire les modèles manquants','不足テンプレートをすべて登録解除','Anular registro de plantillas ausentes','सभी गुम टेम्पलेट हटाएँ'])
]);
const ref=(action,words,required=[])=>spec(['artifact','pdf','reference',action],i18n(...words),required);
export const REFERENCE_NODES=Object.freeze([spec(['artifact','pdf','reference'],i18n('GitHub 參考模板','GitHub reference templates','Modèles de référence GitHub','GitHub 参照テンプレート','Plantillas de referencia GitHub','GitHub संदर्भ टेम्पलेट'))]);
export const REFERENCE_COMMANDS=Object.freeze([
 ref('list',['列出參考模板','List reference templates','Lister les modèles de référence','参照テンプレート一覧','Listar plantillas de referencia','संदर्भ टेम्पलेट सूची']),
 ref('use',['讀取參考模板','Read reference template','Lire le modèle de référence','参照テンプレートを読む','Leer plantilla de referencia','संदर्भ टेम्पलेट पढ़ें'],['reference-id'])
]);
const txt=(a,words,required,optional)=>spec(['artifact','text',a],i18n(...words),required,optional);
export const TEXT_NODES=Object.freeze([spec(['artifact','text'],i18n('純文字與程式碼文件命令','Plain text and source code document commands','Commandes des documents texte brut et code','プレーンテキスト・コード文書コマンド','Comandos de documentos de texto y código','सादा पाठ और कोड दस्तावेज़ कमांड'))]);
export const TEXT_COMMANDS=Object.freeze([
 txt('create',['建立純文字或程式碼草稿','Create a plain text or source code draft','Créer un brouillon texte ou code','テキストまたはコードの下書きを作成','Crear un borrador de texto o código','पाठ या कोड ड्राफ़्ट बनाएँ'],['name']),
 txt('write',['取代文字草稿內容','Replace text draft content','Remplacer le contenu texte du brouillon','テキスト下書きの内容を置き換える','Reemplazar el contenido de texto','पाठ ड्राफ़्ट की सामग्री बदलें'],['id','content-ref'],['if-version','if-revision']),
 txt('append',['增量追加文字內容','Incrementally append text content','Ajouter du contenu texte','テキスト内容を追記','Añadir contenido de texto','पाठ सामग्री जोड़ें'],['id','content-ref'],['if-version','if-revision']),
 txt('read',['讀取完整文字內容','Read full text content','Lire le contenu texte complet','テキスト全体を読む','Leer contenido de texto completo','पूरा पाठ पढ़ें'],['id']),
 txt('read-range',['讀取 UTF-8 安全位元組區段','Read a UTF-8 safe byte range','Lire une plage d’octets UTF-8 sûre','UTF-8 安全なバイト範囲を読む','Leer un rango seguro de bytes UTF-8','UTF-8 सुरक्षित बाइट खंड पढ़ें'],['id','offset','length']),
 txt('inspect',['查看大小、版本、區塊與安全狀態','Inspect size, version, chunks, and security state','Consulter la taille, version, blocs et sécurité','サイズ、バージョン、チャンク、安全性を確認','Consultar tamaño, versión, bloques y seguridad','आकार, संस्करण, खंड और सुरक्षा स्थिति देखें'],['id']),
 txt('patch',['以位元組區段寫時複製修補','Apply a copy-on-write byte-range patch','Appliquer un correctif par plage d’octets','バイト範囲にコピーオンライト修正を適用','Aplicar parche por rango de bytes','बाइट खंड पर कॉपी-ऑन-राइट पैच लागू करें'],['id','offset','delete-length','content-ref'],['if-version','if-revision']),
 txt('validate',['驗證文字完整性、格式與安全性','Validate text integrity, syntax, and safety','Valider intégrité, syntaxe et sécurité du texte','テキストの整合性・構文・安全性を検証','Validar integridad, sintaxis y seguridad','पाठ अखंडता, वाक्य-विन्यास और सुरक्षा जाँचें'],['id'],['if-revision']),
 txt('commit',['原子提交文字文件版本','Atomically commit a text document version','Enregistrer atomiquement une version texte','テキスト文書バージョンを確定','Confirmar atómicamente la versión de texto','पाठ दस्तावेज़ संस्करण जमा करें'],['id'],['if-revision']),
 txt('export',['匯出原生文字附件至聊天室','Export committed native text attachment to Chat','Exporter la pièce jointe texte vers le chat','確定テキスト添付をチャットへ出力','Exportar adjunto de texto nativo al chat','पाठ अटैचमेंट चैट में निर्यात करें'],['id','target']),
 txt('delete',['刪除純文字 Artifact 文件','Delete a text artifact document','Supprimer un document texte généré','テキスト成果物文書を削除','Eliminar documento de texto generado','पाठ आर्टिफ़ैक्ट दस्तावेज़ हटाएँ'],['id'],['if-version','if-revision']),
]);
export function createCliRegistry(plugins){
 const entries=new Map(),nodes=new Map();
 for(const plugin of plugins){
  if(typeof plugin.execute!=='function')throw new TypeError('ARTIFACT_PLUGIN_EXECUTOR');
  for(const node of plugin.nodes||[])nodes.set(node.id,node);
  for(const command of plugin.commands||[]){
   if(entries.has(command.id))throw new TypeError('ARTIFACT_COMMAND_DUPLICATE');
   entries.set(command.id,Object.freeze({command,execute:plugin.execute}));
  }
 }
 return Object.freeze({commands:Object.freeze([...entries.values()].map(x=>x.command)),nodes:Object.freeze([...nodes.values()]),resolve:id=>entries.get(id)});
}
