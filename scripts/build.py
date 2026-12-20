"""Build GitHub Pages and Worker assets using the supplied V13 design reference."""
from html import escape
from pathlib import Path
import os
import json
import gzip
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


def app_version():
    """Single release version shared by Worker, Pages and workspace."""
    source = (ROOT/"backend"/"src"/"core"/"main-core.mjs").read_text(encoding="utf-8")
    return re.search(r"export const APP_VERSION = '([^']+)';", source).group(1)


def toolbar_collapse_ms():
    source = (ROOT/"backend"/"src"/"core"/"main-core.mjs").read_text(encoding="utf-8")
    return int(re.search(r"export const TOOLBAR_COLLAPSE_MS = (\d+);", source).group(1))


def render(pages, origin):
    markup = (ROOT / "ui" / "v13-reference.html").read_text(encoding="utf-8")
    markup,count = re.subn(r'(<div class="brand">)<svg\b.*?</svg>',r'\1<div data-portal-host></div>',markup,count=1,flags=re.S)
    assert count == 1
    markup = markup.replace("</title>",'</title><meta name="app-version" content="'+escape(app_version(),quote=True)+'"><meta name="application-name" content="Cluster"><meta name="apple-mobile-web-app-title" content="Cluster"><link rel="icon" type="image/svg+xml" href="./assets/favicon.svg">',1)
    markup = markup.replace('<html lang="zh-TW">','<html lang="zh-TW" data-build="'+("pages" if pages else "worker")+'" data-api="'+escape(origin,quote=True)+'">',1)
    markup = markup.replace('<script>','<script src="./assets/theme.js"></script><script src="./assets/portal.js"></script><script>',1)
    if pages:
        POLICY = """<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; form-action 'none'; object-src 'none'; base-uri 'none'">"""
        markup = markup.replace('<title>Cluster</title>','<title>Cluster</title>'+POLICY,1)
    assert 'type="password"' not in markup and 'href="#register"' not in markup
    assert markup.count("/* O2_ENTRY */") == 1
    return markup.replace("/* O2_ENTRY */",(ROOT/"ui"/"entry.js").read_text(encoding="utf-8"),1)


def safe_typst_compiler(source):
    """Replace the pinned wasm-bindgen dynamic constructors with fixed callbacks.

    Dummy access/registry callbacks must not evaluate arbitrary JavaScript. Fail
    closed on any new callback or changed upstream binding; keep strict CSP.
    """
    replacements = {
        "const ret = new Function(getStringFromWasm0(arg0, arg1));": """const body = getStringFromWasm0(arg0, arg1);
        let ret;
        switch (body) {
            case "return 0": ret = () => 0; break;
            case "return true": ret = () => true; break;
            case "return this": ret = () => globalThis; break;
            case "throw new Error('Dummy AccessModel, please initialize compiler with withAccessModel()')":
                ret = () => { throw new Error("Dummy AccessModel, please initialize compiler with withAccessModel()"); }; break;
            case "throw new Error('Dummy Registry, please initialize compiler with withPackageRegistry()')":
                ret = () => { throw new Error("Dummy Registry, please initialize compiler with withPackageRegistry()"); }; break;
            default: throw new Error("PDF_UNSUPPORTED_COMPILER_CALLBACK");
        }""",
        "const ret = new Function(getStringFromWasm0(arg0, arg1), getStringFromWasm0(arg2, arg3));": """const args = getStringFromWasm0(arg0, arg1);
        const body = getStringFromWasm0(arg2, arg3);
        if (args !== "path" || body !== "return path") throw new Error("PDF_UNSUPPORTED_COMPILER_CALLBACK");
        const ret = path => path;""",
    }
    for old, new in replacements.items():
        if source.count(old) != 1:
            raise ValueError("Unsupported Typst WASM binding: review callback shim")
        source = source.replace(old, new)
    if re.search(r"\bnew\s+Function\s*\(", source):
        raise ValueError("Unexpected dynamic Typst compiler constructor")
    return source


def build():
    origin = api_origin(os.environ.get("O2_API_ORIGIN","").strip())
    for pages,out in ((True,ROOT/"pages-dist"),(False,ROOT/"backend"/"dist")):
        (out/"assets").mkdir(parents=True,exist_ok=True)
        (out/("index.html" if pages else "signin.html")).write_text(render(pages,origin if pages else ""),encoding="utf-8")
        shutil.copyfile(ROOT/"ui"/"theme.js",out/"assets"/"theme.js")
        shutil.copyfile(ROOT/"ui"/"portal.js",out/"assets"/"portal.js")
        shutil.copyfile(ROOT/"ui"/"favicon.svg",out/"assets"/"favicon.svg")
        if pages:
            (out/".nojekyll").touch()
        else:
            version = app_version()
            workspace = (ROOT/"ui"/"workspace.html").read_text(encoding="utf-8").replace("{{APP_VERSION}}",escape(version)).replace("{{TOOLBAR_COLLAPSE_MS}}",str(toolbar_collapse_ms()))
            (out/"workspace.html").write_text(workspace,encoding="utf-8")
            shutil.copyfile(ROOT/"ui"/"permission-host.mjs",out/"assets"/"permission-host.mjs")
            shutil.copyfile(ROOT/"ui"/"agent-bridge.mjs",out/"assets"/"agent-bridge.mjs")
            permission = out/"assets"/"permission-registry"
            permission.mkdir(exist_ok=True)
            for name in ("index.mjs","resource-id.mjs","inheritance.mjs","storage.mjs","mounts.mjs","mount-storage.mjs","bridge.mjs","panel.mjs","panel.css"):
                shutil.copyfile(ROOT/"modules"/"permission-registry"/name,permission/name)
            for plugin,names in (("command-core",("registry.mjs","policy.mjs","linker.mjs","index.mjs")),("wps",("index.mjs","panel.mjs","panel.css"))):
                target=out/"assets"/plugin
                target.mkdir(exist_ok=True)
                for name in names:
                    shutil.copyfile(ROOT/"modules"/plugin/name,target/name)
            shutil.copytree(ROOT/"modules"/"md",out/"assets"/"md",dirs_exist_ok=True)
            shutil.copytree(ROOT/"modules"/"stream",out/"assets"/"stream",dirs_exist_ok=True)
            shutil.copytree(ROOT/"modules"/"core",out/"assets"/"core",dirs_exist_ok=True)
            shutil.copytree(ROOT/"modules"/"artifact",out/"assets"/"artifact",dirs_exist_ok=True)
            shutil.copytree(ROOT/"modules"/"chat",out/"assets"/"chat",dirs_exist_ok=True)
            pdfjs = ROOT/"backend"/"node_modules"/"pdfjs-dist"
            pdfout = out/"assets"/"pdfjs"
            pdfout.mkdir(exist_ok=True)
            for name in ("pdf.min.mjs", "pdf.worker.min.mjs"):
                shutil.copyfile(pdfjs/"build"/name, pdfout/name)
            for name in ("cmaps", "standard_fonts", "wasm", "iccs"):
                if (pdfjs/name).is_dir():
                    shutil.copytree(pdfjs/name,pdfout/name,dirs_exist_ok=True)
            shutil.copyfile(pdfjs/"LICENSE",pdfout/"LICENSE")
            compiler = ROOT/"backend"/"node_modules"/"@myriaddreamin"/"typst-ts-web-compiler"/"pkg"
            typstout = out/"assets"/"typst"
            shutil.rmtree(typstout,ignore_errors=True)
            shutil.rmtree(out/"assets"/"pdfkit",ignore_errors=True)
            typstout.mkdir(exist_ok=True)
            (typstout/"compiler.mjs").write_text(safe_typst_compiler((compiler/"typst_ts_web_compiler.mjs").read_text(encoding="utf-8")),encoding="utf-8")
            wasm = compiler/"typst_ts_web_compiler_bg.wasm"
            # Cloudflare static assets are capped at 25 MiB each.
            compressed = gzip.compress(wasm.read_bytes(), compresslevel=6, mtime=0)
            chunk_size = 8*1024*1024
            count = (len(compressed)+chunk_size-1)//chunk_size
            for i in range(count):
                (typstout/f"wasm-{i}.bin").write_bytes(compressed[i*chunk_size:(i+1)*chunk_size])
            (typstout/"manifest.json").write_text(json.dumps({"size":wasm.stat().st_size,"wireSize":len(compressed),"parts":count,"compression":"gzip","version":"0.7.0"}))
            apache=Path("/usr/share/common-licenses/Apache-2.0")
            if apache.is_file(): shutil.copyfile(apache,typstout/"COMPILER-LICENSE")
            font = Path(os.environ.get("CLUSTER_PDF_FONT","/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"))
            bold = Path(os.environ.get("CLUSTER_PDF_BOLD_FONT",str(font.parent/"NotoSansCJK-Bold.ttc")))
            math = Path(os.environ.get("CLUSTER_PDF_MATH_FONT","/usr/share/fonts/truetype/dejavu/DejaVuMathTeXGyre.ttf"))
            for source,name in [(font,"NotoSansCJK-Regular.ttc"),(bold,"NotoSansCJK-Bold.ttc"),(math,"math.ttf")]:
                if source.is_file(): shutil.copyfile(source,typstout/name)
                else: print(f"PDF generation font unavailable: {source}")
            for path,name in [(Path("/usr/share/doc/fonts-noto-cjk/copyright"),"FONT-LICENSE"),(Path("/usr/share/doc/fonts-dejavu-extra/copyright"),"MATH-LICENSE")]:
                if path.is_file(): shutil.copyfile(path,typstout/name)

            shutil.copyfile(ROOT/"ui"/"user-log.js",out/"assets"/"user-log.js")
            shutil.copyfile(ROOT/"ui"/"workspace.js",out/"assets"/"cloud-workspace.js")


if __name__ == "__main__":
    build()

