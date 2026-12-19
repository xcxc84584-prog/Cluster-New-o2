let page='home';
const launch = document.documentElement.dataset.build === 'pages';
const rootAPI = document.documentElement.dataset.api;
Object.assign(dict, {
  google: ['Google 登入','Sign in with Google','Se connecter avec Google','Google でログイン','Iniciar sesión con Google','Google से साइन इन करें'],
  setupPending: ['Google 登入尚未連線。','Google sign-in is not connected yet.','La connexion Google n’est pas disponible.','Google ログインは未接続です。','La conexión con Google aún no está activa.','Google लॉग इन अभी जुड़ा नहीं है।'],
  signInError: ['Google 登入未完成，請再試一次。','Google sign-in did not complete. Try again.','La connexion Google n’a pas abouti. Réessayez.','Google ログインを完了できませんでした。もう一度お試しください。','No se completó el inicio con Google. Inténtalo de nuevo.','Google लॉग इन पूरा नहीं हुआ। फिर से कोशिश करें।'],
  guestEntry: ['訪客預覽','Guest preview','Aperçu invité','ゲストプレビュー','Vista previa de invitado','अतिथि पूर्वावलोकन'],
  guestLimit: ['只預覽畫面，不建立帳號，也不儲存雲端資料。','Preview only. No account or cloud data is created.','Aperçu seul, sans compte ni données cloud.','表示のみ。アカウントやクラウドデータは作成しません。','Solo vista previa, sin cuenta ni datos en la nube.','केवल पूर्वावलोकन; कोई खाता या क्लाउड डेटा नहीं बनता।'],
});
function translate(){
  const index = Number($('lang').value);
  document.documentElement.lang=['zh-TW','en','fr','ja','es','hi'][index]||'zh-TW';
  document.querySelectorAll('[data-t]').forEach(e=>{if(dict[e.dataset.t]) e.textContent=tr(e.dataset.t)});
  $('guestinfo').textContent=(launch&&!rootAPI)?tr('guestEntry'):tr('guest');
  $('guestLimit').textContent=(launch&&!rootAPI)?tr('guestLimit'):(+$('lang').value===0?'訪客 ID 在 7 天未活躍後可被回收，請勿依賴訪客資料長期保存。':'Visitor IDs expire after 7 days of inactivity and may be reassigned.');
  if(page==='notice') $('loginHint').textContent=tr(launch?'setupPending':'signInError');
  drawPal();
}
function show(mode){
  if(mode==='login'&&(!launch||rootAPI)){
    location.assign((launch?rootAPI:'')+'/auth/google/start');
    return;
  }
  page=mode==='login'?'notice':mode;
  const dialog=$('entryDialog');
  $('auth').hidden=page!=='notice';
  $('guest').hidden=page!=='guest';
  $('status').textContent='';
  if(page==='home') { if(dialog.open) dialog.close(); }
  else if(!dialog.open) dialog.showModal();
  translate();
}
function guestPreview(){if(launch&&rootAPI){location.assign(rootAPI+'/signin?visitor=1');return}show('guest')}
async function enterGuest(){
  if(launch){if(rootAPI)location.assign(rootAPI+'/signin?visitor=1');else $('status').textContent=tr('guestLimit');return}
  const button=document.querySelector('#guest .primaryAction');button.disabled=true;
  $('status').textContent='Connecting…';
  try{
    const r=await fetch('/api/v1/auth/visitor',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:'{}'});
    if(!r.ok)throw Error('visitor unavailable');
    location.replace('/cloud/workspace');
  }catch{$('status').textContent='Visitor sign-in unavailable. Please retry.';button.disabled=false}
}
if(!launch) {
  window.addEventListener('DOMContentLoaded',async ()=>{
    const url=new URL(location.href);
    if(url.searchParams.has('error'))show('notice');
    else if(url.searchParams.has('visitor'))show('guest');
    try {
      const r=await fetch('/api/v1/auth/session',{method:'POST',credentials:'same-origin'});
      if(r.ok) location.replace('/cloud/workspace');
    } catch {}
  });
}
