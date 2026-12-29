"""Build GitHub Pages and Worker assets using the supplied V13 design reference."""
import argparse
from hashlib import sha256
from html import escape
from pathlib import Path
import os
import json
import gzip
import re
import shutil
import subprocess
import tempfile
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


def write_extension_guide(destination):
    """Bundle only public extension source from the same release, in one request."""
    source = ROOT / "modules" / "extensions"
    whitelist = (ROOT / "backend" / "src" / "extension-assets.mjs").read_text(encoding="utf-8")
    names = sorted(re.findall(r"'/assets/extensions/([^/']+)'", whitelist))
    names.remove("developer-guide-sources.json")
    # New source files must be publicly registered before they can enter the guide.
    actual = sorted(p.relative_to(source).as_posix() for p in source.rglob("*") if p.is_file())
    if names != actual:
        raise ValueError("Extension source guide must match the public asset whitelist")
    files = []
    for name in names:
        path = source / name
        if path.is_symlink():
            raise ValueError("Extension source guide refuses symbolic links")
        raw = path.read_bytes()
        files.append({"name": name, "size": len(raw), "sha256": sha256(raw).hexdigest(),
                      "content": raw.decode("utf-8")})
    (destination / "developer-guide-sources.json").write_text(
        json.dumps({"format": 1, "cluster_version": app_version(), "files": files},
                   ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


def toolbar_collapse_ms():
    source = (ROOT/"backend"/"src"/"core"/"main-core.mjs").read_text(encoding="utf-8")
    return int(re.search(r"export const TOOLBAR_COLLAPSE_MS = (\d+);", source).group(1))


def render(pages, origin):
    markup = (ROOT / "ui" / "v13-reference.html").read_text(encoding="utf-8")
    markup,count = re.subn(r'(<div class="brand">)<svg\b.*?</svg>',r'\1<div data-portal-host></div>',markup,count=1,flags=re.S)
    assert count == 1
    markup = markup.replace("</title>",'</title><meta name="app-version" content="'+escape(app_version(),quote=True)+'"><meta name="application-name" content="Cluster"><meta name="apple-mobile-web-app-title" content="Cluster"><link rel="icon" type="image/svg+xml" href="./assets/favicon.svg">',1)
    markup = markup.replace('<html lang="zh-TW">','<html lang="zh-TW" data-build="'+("pages" if pages else "worker")+'" data-api="'+escape(origin,quote=True)+'">',1)
    markup = markup.replace('<script>','<link rel="stylesheet" href="./assets/appearance.css"><script src="./assets/theme.js"></script><script src="./assets/style.js"></script><script src="./assets/portal.js"></script><script>',1)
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


# Pinned Debian Bookworm packages. Download/extract to the build workspace,
# never install system packages or rely on fonts preinstalled by the host.
FONT_PACKAGES = (
    (
        "pool/main/f/fonts-noto-cjk/fonts-noto-cjk_20220127+repack1-1_all.deb",
        "4a2515eb6db3978b897fef9709ed0d2b1f4c6c4df4d83d6c4ef65f71f1b1f502",
        {"usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc": "NotoSansCJK-Regular.ttc",
         "usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc": "NotoSansCJK-Bold.ttc",
         "usr/share/doc/fonts-noto-cjk/copyright": "FONT-LICENSE"},
    ), (
        "pool/main/f/fonts-dejavu/fonts-dejavu-extra_2.37-6_all.deb",
        "6cb7ed32de6df209c065e9e5cc5154a2f36d4c334d9a0af534fabb67d38ab75b",
        {"usr/share/fonts/truetype/dejavu/DejaVuMathTeXGyre.ttf": "math.ttf",
         "usr/share/doc/fonts-dejavu-extra/copyright": "MATH-LICENSE"},
    ),
)


def worker_dependencies():
    backend = ROOT/"backend"
    modules = backend/"node_modules"
    locks = json.loads((backend/"package-lock.json").read_text())["packages"]
    def present():
        for name in locks[""]["dependencies"]:
            path = modules/name/"package.json"
            if not path.is_file() or json.loads(path.read_text()).get("version") != locks["node_modules/"+name]["version"]:
                return False
        return True
    if not present():
        print("Installing locked Worker dependencies before preparing PDF assets", flush=True)
        subprocess.run(["npm", "ci", "--ignore-scripts"], cwd=backend, check=True)
        if not present():
            raise RuntimeError("Worker dependencies do not match backend/package-lock.json")


def font_assets():
    cache = ROOT/"backend"/".pdf-font-cache"
    cache.mkdir(exist_ok=True)
    result = {}
    for url, checksum, paths in FONT_PACKAGES:
        dest = cache/checksum
        if not all((dest/name).is_file() and (dest/name).stat().st_size > 0 for name in paths.values()):
            print("Preparing pinned PDF fonts: "+url.rsplit("/", 1)[-1], flush=True)
            with tempfile.TemporaryDirectory(dir=cache) as tmp:
                tmp = Path(tmp)
                archive = tmp/"fonts.deb"
                subprocess.run(["curl", "--fail", "--silent", "--show-error", "--location",
                                "--proto", "=https", "--retry", "2", "--connect-timeout", "15",
                                "--max-time", "120", "--output", str(archive),
                                "https://deb.debian.org/debian/"+url], check=True)
                with archive.open("rb") as source:
                    digest = sha256()
                    for block in iter(lambda: source.read(1024*1024), b""):
                        digest.update(block)
                if digest.hexdigest() != checksum:
                    raise RuntimeError("PDF font package checksum mismatch: "+url)
                extracted = tmp/"extracted"
                subprocess.run(["dpkg-deb", "--extract", str(archive), str(extracted)], check=True)
                staging = tmp/"prepared"
                staging.mkdir()
                for path, name in paths.items():
                    shutil.copyfile(extracted/path, staging/name)
                shutil.rmtree(dest, ignore_errors=True)
                staging.rename(dest)
        for name in paths.values():
            path = dest/name
            if not 0 < path.stat().st_size <= 25*1024*1024:
                raise RuntimeError("Invalid Cloudflare PDF asset size: "+name)
            result[name] = path
    return result

def build(*, pages_only=False, worker_only=False):
    if not pages_only:
        worker_dependencies()
        fonts = font_assets()
    origin = api_origin(os.environ.get("O2_API_ORIGIN","").strip())
    for pages,out in ((True,ROOT/"pages-dist"),(False,ROOT/"backend"/"dist")):
        if (pages and worker_only) or (not pages and pages_only):
            continue
        (out/"assets").mkdir(parents=True,exist_ok=True)
        (out/("index.html" if pages else "signin.html")).write_text(render(pages,origin if pages else ""),encoding="utf-8")
        shutil.copyfile(ROOT/"ui"/"theme.js",out/"assets"/"theme.js")
        for name in ("style.js","appearance.css","starlight.css","starlight.js"):
            shutil.copyfile(ROOT/"ui"/name,out/"assets"/name)
        shutil.copyfile(ROOT/"ui"/"portal.js",out/"assets"/"portal.js")
        shutil.copyfile(ROOT/"ui"/"favicon.svg",out/"assets"/"favicon.svg")
        if pages:
            (out/".nojekyll").touch()
            # Publish Cluster Code as an independent static entry; no Worker or shared UI assets.
            code = ROOT / "cluster-code"
            code_out = out / "cluster-code"
            (code_out / "ui").mkdir(parents=True, exist_ok=True)
            shutil.copyfile(code / "index.html", code_out / "index.html")
            for asset in sorted((code / "ui").iterdir()):
                if asset.is_file() and asset.suffix in {".css", ".mjs"}:
                    shutil.copyfile(asset, code_out / "ui" / asset.name)
        else:
            version = app_version()
            workspace = (ROOT/"ui"/"workspace.html").read_text(encoding="utf-8").replace("{{APP_VERSION}}",escape(version)).replace("{{TOOLBAR_COLLAPSE_MS}}",str(toolbar_collapse_ms()))
            (out/"workspace.html").write_text(workspace,encoding="utf-8")
            shutil.copyfile(ROOT/"ui"/"workspace-sidebar.js",out/"assets"/"workspace-sidebar.js")
            shutil.copyfile(ROOT/"ui"/"permission-host.mjs",out/"assets"/"permission-host.mjs")
            (out/"assets"/"agent-bridge.mjs").write_text((ROOT/"ui"/"agent-bridge.mjs").read_text(encoding="utf-8").replace("../modules/core/ai-main-core.mjs","./core/ai-main-core.mjs"),encoding="utf-8")
            permission = out/"assets"/"permission-registry"
            permission.mkdir(exist_ok=True)
            for name in ("index.mjs","resource-id.mjs","inheritance.mjs","storage.mjs","mounts.mjs","mount-storage.mjs","bridge.mjs","panel.mjs","panel.css"):
                shutil.copyfile(ROOT/"modules"/"permission-registry"/name,permission/name)
            for plugin,names in (("command-core",("registry.mjs","policy.mjs","linker.mjs","index.mjs")),("wps",("index.mjs","panel.mjs","panel.css")),("mind-map-note",("index.mjs","loading.mjs","graph.mjs","canvas.mjs","canvas.css","cli.mjs","recycle.mjs","recycle-ui.mjs","backup-format.mjs","backup-data.mjs","backup-store.mjs","backup-ui.mjs","backup-zip.mjs"))):
                target=out/"assets"/plugin
                target.mkdir(exist_ok=True)
                for name in names:
                    shutil.copyfile(ROOT/"modules"/plugin/name,target/name)
            shutil.copytree(ROOT/"modules"/"md",out/"assets"/"md",dirs_exist_ok=True)
            shutil.copytree(ROOT/"modules"/"stream",out/"assets"/"stream",dirs_exist_ok=True)
            (out/"assets"/"collab").mkdir(exist_ok=True)
            for name in ("factor.mjs","native-merge.mjs","agent-executor.mjs","autonomous-orchestrator.mjs"):
                shutil.copyfile(ROOT/"modules"/"collab"/name,out/"assets"/"collab"/name)
            (out/"assets"/"runtime").mkdir(exist_ok=True)
            shutil.copyfile(ROOT/"modules"/"runtime"/"tree.mjs",out/"assets"/"runtime"/"tree.mjs")
            shutil.copytree(ROOT/"modules"/"core",out/"assets"/"core",dirs_exist_ok=True)
            shutil.copytree(ROOT/"modules"/"artifact",out/"assets"/"artifact",dirs_exist_ok=True)
            shutil.copytree(ROOT/"modules"/"chat",out/"assets"/"chat",dirs_exist_ok=True)
            shutil.copytree(ROOT/"modules"/"plugin-core",out/"assets"/"plugin-core",dirs_exist_ok=True)
            shutil.copytree(ROOT/"modules"/"imagine",out/"assets"/"imagine",dirs_exist_ok=True)
            shutil.copytree(ROOT/"modules"/"web",out/"assets"/"web",dirs_exist_ok=True)
            shutil.copytree(ROOT/"modules"/"code-editor",out/"assets"/"code-editor",dirs_exist_ok=True)
            shutil.copytree(ROOT/"modules"/"extensions",out/"assets"/"extensions",dirs_exist_ok=True)
            write_extension_guide(out/"assets"/"extensions")
            lps_out=out/"assets"/"lps"
            shutil.copytree(ROOT/"modules"/"lps",lps_out,dirs_exist_ok=True)
            ps_bytes=(ROOT/"scripts"/"lps-windows-runtime.ps1").read_bytes()
            (lps_out/"runtime.ps1").write_bytes(ps_bytes)
            ps_sha256=sha256(ps_bytes).hexdigest()
            (lps_out/"runtime-manifest.json").write_text(
                json.dumps({"schema":1,"version":"1.0","script":"runtime.ps1","sha256":ps_sha256,"bytes":len(ps_bytes)},indent=2)+"\n",
                encoding="utf-8",
            )
            subprocess.run(["node",str(ROOT/"scripts"/"bundle-codemirror.mjs"),str(out/"assets"/"codemirror")],cwd=ROOT,check=True)
            (out/"_headers").write_text(
                "/assets/codemirror/*\n"
                "  Cache-Control: public, max-age=0, must-revalidate\n"
                "  X-Content-Type-Options: nosniff\n"
                "  Referrer-Policy: no-referrer\n"
                "\n"
                "/assets/codemirror/chunks/*\n"
                "  ! Cache-Control\n"
                "  Cache-Control: public, max-age=31536000, immutable\n",
                encoding="utf-8",
            )
            mermaid = ROOT/"backend"/"node_modules"/"mermaid"
            mermaidout = out/"assets"/"mermaid"
            mermaidout.mkdir(exist_ok=True)
            shutil.copyfile(mermaid/"dist"/"mermaid.min.js",mermaidout/"mermaid.min.js")
            shutil.copyfile(mermaid/"LICENSE",mermaidout/"LICENSE")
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
            for name, source in fonts.items():
                shutil.copyfile(source, typstout/name)
            shutil.copyfile(ROOT/"ui"/"user-log.js",out/"assets"/"user-log.js")
            shutil.copyfile(ROOT/"ui"/"workspace.js",out/"assets"/"cloud-workspace.js")
            for name in ("database-management.mjs","database-management.css","admin-catalog.mjs","admin-catalog.css"):
                shutil.copyfile(ROOT/"ui"/name,out/"assets"/name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--pages-only", action="store_true")
    mode.add_argument("--worker-only", action="store_true")
    build(**vars(parser.parse_args()))



