let page='home', busy=false;
const launch = document.documentElement.dataset.build === 'pages';
const rootAPI = document.documentElement.dataset.api;
Object.assign(dict, {
  setupPending: ['雲端登入尚未連線。','Cloud sign-in is not connected yet.','La connexion cloud n’est pas disponible.','クラウドログインは未接続です。','La conexión en nube aún no está activa.','क्लाउड लॉग इन अभी जुड़ा नहीं है।'],
  guestEntry: ['訪客預覽','Guest preview','Aperçu invité','ゲストプレビュー','Vista previa de invitado','अतिथि पूर्वावलोकन'],
  guestLimit: ['只預覽畫面，不建立帳號，也不儲存雲端資料。','Preview only. No account or cloud data is created.','Aperçu seul, sans compte ni données cloud.','表示のみ。アカウントやクラウドデータは作成しません。','Solo vista previa, sin cuenta ni datos en la nube.','केवल पूर्वावलोकन; कोई खाता या क्लाउड डेटा नहीं बनता।'],
  pending: ['處理中…','Working…','Traitement…','処理中…','Procesando…','प्रक्रिया जारी…'],
  invalid: ['帳號或密碼不正確。','The account or password is incorrect.','Identifiant ou mot de passe incorrect.','アカウントまたはパスワードが正しくありません。','La cuenta o contraseña no es correcta.','खाता या पासवर्ड गलत है।'],
  registrationClosed: ['目前未開放註冊。','Registration is closed.','Les inscriptions sont fermées.','新規登録は停止中です。','El registro está cerrado.','पंजीकरण बंद है।'],
  unavailable: ['暫時無法連線，請稍後再試。','Service unavailable. Try again later.','Service indisponible. Réessayez plus tard.','サービスに接続できません。後でもう一度お試しください。','Servicio no disponible. Inténtalo más tarde.','सेवा उपलब्ध नहीं है। बाद में पुनः प्रयास करें।'],
  formHint: ['帳號限 3–32 個英數字、點、底線或連字號；新密碼至少 12 位元組。','Use a 3–32 character account name and a new password of at least 12 bytes.','Utilisez un identifiant de 3 à 32 caractères et un mot de passe d’au moins 12 octets.','アカウントは3～32文字、新しいパスワードは12バイト以上です。','Usuario de 3–32 caracteres y contraseña nueva de 12 bytes como mínimo.','खाता नाम 3–32 अक्षर और नया पासवर्ड कम से कम 12 बाइट हो।'],
  rate: ['嘗試太頻繁，請稍後再試。','Too many attempts. Try again later.','Trop de tentatives. Réessayez plus tard.','試行回数が多すぎます。後でお試しください。','Demasiados intentos. Inténtalo más tarde.','बहुत अधिक प्रयास। बाद में पुनः प्रयास करें।'],
  accountUnavailable: ['這個帳號名稱無法使用。','This account name is unavailable.','Cet identifiant n’est pas disponible.','このアカウント名は使えません。','Este nombre de cuenta no está disponible.','यह खाता नाम उपलब्ध नहीं है।'],
});
const fault = {PASSWORD_MISMATCH:'mismatch',PASSWORD_TOO_SHORT:'formHint',INVALID_ARGUMENT:'formHint',
  INVALID_CREDENTIALS:'invalid',LOGIN_RATE_LIMIT:'rate',REGISTRATION_CLOSED:'registrationClosed',ACCOUNT_UNAVAILABLE:'accountUnavailable'};
function translate(){
  const index = Number($('lang').value);
  document.documentElement.lang=['zh-TW','en','fr','ja','es','hi'][index]||'zh-TW';
  document.querySelectorAll('[data-t]').forEach(e=>{if(dict[e.dataset.t]) e.textContent=tr(e.dataset.t)});
  if(page==='register'||page==='login') {
    $('heading').textContent=tr(page);
    if($('submit')) $('submit').textContent=tr(page);
    if($('pagesHint')) $('pagesHint').textContent=tr('setupPending');
  }
  $('guestinfo').textContent=tr('guestEntry');
  $('guestLimit').textContent=tr('guestLimit');
  drawPal();
}
function show(mode){
  if(busy) return;
  if(launch && rootAPI && (mode==='register'||mode==='login')) {
    location.assign(rootAPI+'/signin?mode='+mode);
    return;
  }
  page=mode;
  const dialog=$('entryDialog');
  $('auth').hidden=!['register','login'].includes(mode);
  $('guest').hidden=mode!=='guest';
  $('status').textContent='';
  if($('pw')){
    $('pw').value='';
    $('pw2').value='';
    $('confirm').hidden=mode!=='register';
    $('pw2').required=mode==='register';
    $('pw').autocomplete=mode==='register'?'new-password':'current-password';
  }
  if(mode==='home') { if(dialog.open) dialog.close(); }
  else if(!dialog.open) dialog.showModal();
  translate();
  if($('loginName') && ['register','login'].includes(mode)) $('loginName').focus();
}
function guestPreview(){show('guest')}
function enterGuest(){
  // Preview mode never manufactures an account or signs in.
  $('status').textContent=tr('guestLimit');
}
async function api(action,data={}){
  const response=await fetch('/api/v1/auth/'+action,{
    method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)
  });
  return response.json();
}
if(!launch){
  $('form').onsubmit=async event=>{
    event.preventDefault();
    if(busy||!['login','register'].includes(page)) return;
    const password=$('pw').value, confirmation=$('pw2').value, account=$('loginName').value;
    if(page==='register'&&password!==confirmation){$('status').textContent=tr('mismatch');return}
    busy=true;
    $('submit').disabled=true;
    $('status').textContent=tr('pending');
    window.clusterProgress?.(null);
    try {
      const result=await api(page,page==='register'?{account,password,confirmation}:{account,password});
      if(result.status==='OK'){location.replace('/cloud/workspace');return}
      $('status').textContent=tr(fault[result.error?.code]||'unavailable');
    } catch {
      $('status').textContent=tr('unavailable');
    } finally {
      $('pw').value=$('pw2').value='';
      $('submit').disabled=false;
      window.clusterProgress?.(1,1);
      busy=false;
    }
  };
  $('entryDialog').addEventListener('cancel',event=>{if(busy)event.preventDefault()});
  window.addEventListener('DOMContentLoaded',async ()=>{
    const selected=new URL(location.href).searchParams.get('mode');
    if(selected==='login'||selected==='register')show(selected);
    try {if((await api('session')).status==='OK') location.replace('/cloud/workspace')}catch{}
  });
}
