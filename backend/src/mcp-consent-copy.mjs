/* Presentation only. Honor the browser language for standalone MCP consent pages. */
const copy = {
  "zh-TW": {
    "title": "Cluster MCP 授權",
    "signInTitle": "請先登入",
    "signInHint": "請在新分頁登入 Cluster，再回到這裡重新整理以授權 MCP 連線。",
    "signIn": "登入",
    "authorizeTitle": "授權 Cluster WPS",
    "application": "應用程式",
    "redirect": "重新導向",
    "permissionHint": "允許此用戶端在這個瀏覽器要求執行 WPS 命令。既有命令和 RWXD 權限檢查仍然適用。各用戶端的授權各自獨立；WPS 設定可撤銷此瀏覽器的所有授權。",
    "allow": "授權",
    "deny": "拒絕"
  },
  "en": {
    "title": "Cluster MCP authorization",
    "signInTitle": "Sign in first",
    "signInHint": "Sign in to Cluster in a new tab, then return here and reload to authorize the MCP connection.",
    "signIn": "Sign in",
    "authorizeTitle": "Authorize Cluster WPS",
    "application": "Application",
    "redirect": "Redirect",
    "permissionHint": "Allow this client to request WPS commands in this browser. Existing command and RWXD permission checks still apply. Each client has its own authorization; WPS settings can revoke all authorizations for this browser.",
    "allow": "Authorize",
    "deny": "Deny"
  },
  "fr": {
    "title": "Autorisation MCP de Cluster",
    "signInTitle": "Connectez-vous d’abord",
    "signInHint": "Connectez-vous à Cluster dans un nouvel onglet, puis revenez ici et actualisez la page pour autoriser la connexion MCP.",
    "signIn": "Se connecter",
    "authorizeTitle": "Autoriser Cluster WPS",
    "application": "Application",
    "redirect": "Redirection",
    "permissionHint": "Autorisez ce client à demander des commandes WPS dans ce navigateur. Les contrôles de commandes et de droits RWXD restent en vigueur. Chaque client dispose de sa propre autorisation ; les paramètres WPS permettent de toutes les révoquer pour ce navigateur.",
    "allow": "Autoriser",
    "deny": "Refuser"
  },
  "ja": {
    "title": "Cluster MCP の認証",
    "signInTitle": "先にログインしてください",
    "signInHint": "新しいタブで Cluster にログインし、このページに戻って再読み込みすると MCP 接続を承認できます。",
    "signIn": "ログイン",
    "authorizeTitle": "Cluster WPS を承認する",
    "application": "アプリケーション",
    "redirect": "リダイレクト先",
    "permissionHint": "このクライアントに、現在のブラウザーで WPS コマンドを要求することを許可します。既存のコマンドおよび RWXD の権限チェックは引き続き適用されます。クライアントごとに承認され、WPS 設定でこのブラウザーの承認をすべて取り消せます。",
    "allow": "承認",
    "deny": "拒否"
  },
  "es": {
    "title": "Autorización de Cluster MCP",
    "signInTitle": "Inicia sesión primero",
    "signInHint": "Inicia sesión en Cluster en una pestaña nueva, vuelve aquí y recarga la página para autorizar la conexión MCP.",
    "signIn": "Iniciar sesión",
    "authorizeTitle": "Autorizar Cluster WPS",
    "application": "Aplicación",
    "redirect": "Redirección",
    "permissionHint": "Permite que este cliente solicite comandos WPS en este navegador. Se siguen aplicando las comprobaciones de comandos y permisos RWXD. Cada cliente tiene su propia autorización; los ajustes de WPS permiten revocarlas todas en este navegador.",
    "allow": "Autorizar",
    "deny": "Denegar"
  },
  "hi": {
    "title": "Cluster MCP प्राधिकरण",
    "signInTitle": "पहले साइन इन करें",
    "signInHint": "नए टैब में Cluster में साइन इन करें, फिर MCP कनेक्शन को अनुमति देने के लिए इस पेज को दोबारा लोड करें।",
    "signIn": "साइन इन करें",
    "authorizeTitle": "Cluster WPS को अनुमति दें",
    "application": "ऐप्लिकेशन",
    "redirect": "रीडायरेक्ट",
    "permissionHint": "इस क्लाइंट को इस ब्राउज़र में WPS कमांड का अनुरोध करने दें। मौजूदा कमांड और RWXD अनुमति जाँच अब भी लागू हैं। हर क्लाइंट की अनुमति अलग है; WPS सेटिंग से इस ब्राउज़र की सभी अनुमतियाँ रद्द की जा सकती हैं।",
    "allow": "अनुमति दें",
    "deny": "अस्वीकार करें"
  }
};
export function consentCopy(acceptLanguage) {
 const supported=new Map([['zh','zh-TW'],['en','en'],['fr','fr'],['ja','ja'],['es','es'],['hi','hi']]);
 const preferences=String(acceptLanguage||'').slice(0,512).split(',').map((entry)=>{
  const [tag,...params]=entry.trim().split(';'), match=params.find(x=>x.trim().startsWith('q='));
  const weight=match?Number(match.trim().slice(2)):1;
  return {lang:supported.get(tag.toLowerCase().split('-')[0]),weight};
 });
 const lang=preferences.filter(x=>x.lang&&x.weight>0&&x.weight<=1).sort((a,b)=>b.weight-a.weight)[0]?.lang||'en';
 return {lang,...copy[lang]};
}
