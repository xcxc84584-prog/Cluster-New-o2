"""Build GitHub Pages and Worker assets using the supplied V13 design reference."""
from html import escape
from pathlib import Path
import os
import re
import shutil
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]


def api_origin(value):
    if not value:
        return ""
    parsed = urlsplit(value)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password
            or parsed.query or parsed.fragment or parsed.path not in ("", "/")
            or not parsed.hostname.startswith("cluster-new-o2-api.")
            or not parsed.hostname.endswith(".workers.dev")):
        raise ValueError("O2_API_ORIGIN must be the independent cluster-new-o2-api HTTPS origin")
    return f"https://{parsed.netloc}"


def render(pages, origin):
    markup = (ROOT / "ui" / "v13-reference.html").read_text(encoding="utf-8")
    initial, middle = markup.split("let page='home',candidate;", 1)
    design_tail = middle.split("$('lang').onchange=",1)[1].split("</script>",1)[0]
    assert "function drawLanguages()" in design_tail
    # Keep the design and palette handlers, but drop the prototype's fake auth,
    # visitor storage and static loading loop in favor of the new controllers.
    initial, count = re.subn(r'(<div class="brand">)<svg\b.*?</svg>',r'\1<div data-portal-host></div>',initial,count=1,flags=re.S)
    assert count == 1
    initial = initial.replace('<html lang="zh-TW">','<html lang="zh-TW" data-build="'+("pages" if pages else "worker")+'" data-api="'+escape(origin,quote=True)+'">',1)
    initial = initial.replace('<input required autocomplete="username">','<input required id="loginName" autocomplete="username" maxlength="32">',1)
    initial = initial.replace('<footer>v0.0.1</footer>','<footer>Cluster New-o2 · V13</footer>',1)
    initial = initial.replace('cluster-log-color','cluster-o2-palette').replace('value="#141414"','value="#000000"')
    initial = initial.replace('<script>','<script src="./assets/portal.js"></script><script>',1)
    initial = initial.replace('<p data-t="ttl"></p>','<p id="guestLimit"></p>',1)
    if pages:
        initial=initial.replace('<title>Cluster</title>','<title>Cluster New-o2</title><meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\' \'unsafe-inline\'; style-src \'self\' \'unsafe-inline\'; form-action \'none\'; object-src \'none\'; base-uri \'none\'">',1)
        initial,count = re.subn(r'<form id="form">.*?</form>','<p id="pagesHint" role="status"></p>',initial,count=1,flags=re.S)
        assert count == 1 and 'type="password"' not in initial
    # Toolbar/palette hooks stay shared across both builds.
    behavior=(ROOT/"ui"/"entry.js").read_text(encoding="utf-8")
    return (initial+behavior+"\n$('lang').onchange="+design_tail+"</script></html>").replace("cluster-login-lang","cluster-o2-lang")


def build():
    origin = api_origin(os.environ.get("O2_API_ORIGIN","").strip())
    for pages,out in ((True,ROOT/"pages-dist"),(False,ROOT/"backend"/"dist")):
        (out/"assets").mkdir(parents=True,exist_ok=True)
        (out/("index.html" if pages else "signin.html")).write_text(render(pages,origin if pages else ""),encoding="utf-8")
        shutil.copyfile(ROOT/"ui"/"portal.js",out/"assets"/"portal.js")
        if pages:
            (out/".nojekyll").touch()
        else:
            shutil.copyfile(ROOT/"ui"/"workspace.html",out/"workspace.html")
            shutil.copyfile(ROOT/"ui"/"workspace.js",out/"assets"/"cloud-workspace.js")


if __name__ == "__main__":
    build()
