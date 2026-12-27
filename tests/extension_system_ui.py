"""Playwright Chromium E2E test for Extension System V1 (PRD-01..PRD-50)."""
import io
import json
import os
import re
import subprocess
import zipfile
from uuid import UUID
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect
from explorer_navigation import expand_command_group

ROOT = Path(__file__).resolve().parents[1]


def build_zip_bytes(entries):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, content in entries:
            zf.writestr(name, content)
    return buf.getvalue()


def write_padded_pdf(path, size):
    stream = b"BT /F1 14 Tf 36 96 Td (Document needle) Tj ET"
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
    ]
    with path.open("wb") as pdf:
        pdf.write(b"%PDF-1.7\n")
        offsets = []
        padding = size - 2048
        padding_offset = pdf.tell()
        pdf.write(f"6 0 obj\n<< /Length {padding} >>\nstream\n".encode())
        pdf.seek(padding, os.SEEK_CUR)
        pdf.write(b"\nendstream\nendobj\n")
        for index, body in enumerate(objects, 1):
            offsets.append(pdf.tell())
            pdf.write(f"{index} 0 obj\n".encode() + body + b"\nendobj\n")
        offsets.append(padding_offset)
        xref = pdf.tell()
        pdf.write(f"xref\n0 {len(offsets)+1}\n0000000000 65535 f \n".encode())
        for offset in offsets:
            pdf.write(f"{offset:010d} 00000 n \n".encode())
        pdf.write(f"trailer\n<< /Size {len(offsets)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF".encode())
        pdf.write(b" " * (size - pdf.tell()))
    assert path.stat().st_size == size


def main():
    with TemporaryDirectory() as temp, sync_playwright() as playwright:
        temp_path = Path(temp)
        key, cert = [str(temp_path / name) for name in ("key.pem", "cert.pem")]
        subprocess.run(
            ["openssl", "req", "-newkey", "rsa:2048", "-nodes", "-x509", "-days", "1",
             "-subj", "/CN=127.0.0.1", "-keyout", key, "-out", cert],
            check=True, capture_output=True,
        )

        pdf_path = temp_path / "fixture.pdf"
        csv_path = temp_path / "fixture.csv"
        csv_path.write_text("name,amount\nDocument needle,7\n", encoding="utf-8")
        write_padded_pdf(pdf_path, 20 * 1024 * 1024)

        # Build test ZIP v1 (UI + CLI + Service), v2 (adds wps.command.list permission), and malicious traversal ZIP.
        v1_zip_path = temp_path / "demo-ui-v1.zip"
        v1_zip_path.write_bytes(build_zip_bytes([
            ("manifest.json", json.dumps({
                "schema_version": 1,
                "id": "demo-ui",
                "name": {"zh": "示範面板", "en": "Demo Panel"},
                "version": "1.0.0",
                "description": {"zh": "獨立沙箱擴充", "en": "Sandboxed extension"},
                "permissions": ["extension.self.info", "storage.local.write", "storage.local.read", "ai.task.submit", "ai.document.select", "ai.document.search", "ai.model.request"],
                "capabilities": {
                    "sidebar": {"title": {"zh": "示範面板", "en": "Demo Panel"}, "icon": "layers", "entry": "index.html"},
                    "cli": [{"action": "hello", "handler": "cli.mjs", "description": "Hello CLI", "optional": ["name"]}],
                    "services": [{"name": "demo.ping", "handler": "svc.mjs", "description": "Ping service"}],
                },
            })),
            ("index.html", """<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="app.css"></head>
<body>
<h1 id="extTitle">Extension Sandbox Ready</h1>
<pre id="out">IDLE</pre>
<button id="btnTask" type="button">TASK</button>
<button id="btnPureModel" type="button">PURE MODEL</button>
<button id="btnDocuments" type="button">DOCUMENTS</button>
<button id="btnSearchDocuments" type="button">SEARCH</button>
<button id="btnSendDocuments" type="button">SEND</button>
<button id="btnInfo" type="button">INFO</button>
<button id="btnWrite" type="button">WRITE</button>
<button id="btnDenied" type="button">DENIED</button>
<button id="btnDomProbe" type="button">PROBE</button>
<script src="app.js"></script>
</body></html>"""),
            ("app.css", "body{margin:16px;font-family:system-ui,sans-serif}h1{font-size:20px}"),
            ("app.js", """
const out = document.getElementById('out');
let documents = [];
const documentAction = (id, action) => {
  document.getElementById(id).onclick = async () => {
    try { out.textContent = JSON.stringify(await action()); }
    catch (e) { out.textContent = 'ERR:' + (e.code || e.message); }
  };
};
documentAction('btnPureModel', () => window.ClusterExtension.invoke('ai.model.request', {
  providerId:'openai', modelId:'fixture-pure-model', apiKey:'sk-browser-fixture-once',
  messages:[{role:'user',content:'Pure request text'}], maxOutputTokens:128,
}));
documentAction('btnDocuments', async () => {
  const result = await window.ClusterExtension.invoke('ai.document.select', {});
  documents = result.items;
  return result;
});
documentAction('btnSearchDocuments', () => Promise.all(documents.map(({documentId}) =>
  window.ClusterExtension.invoke('ai.document.search', {documentId, query:'Document needle'}))));
documentAction('btnSendDocuments', () => window.ClusterExtension.invoke('ai.task.submit', {
  roomId:'fixture-room', idempotencyKey:'document-request',
  messages:[{role:'user',content:'Review these excerpts'}], documentMode:'cloud',
  documents:documents.map(({documentId,format}) => format==='pdf'?{documentId,page:1}:{documentId,length:30}),
}));
document.getElementById('btnTask').onclick = async () => {
  try {
    const result = await window.ClusterExtension.invoke('ai.task.submit', {
      roomId: 'fixture-room', idempotencyKey: 'fixture-request',
      messages: [{ role: 'user', content: 'fixture text' }],
    });
    out.textContent = JSON.stringify(result);
  } catch (e) { out.textContent = 'ERR:' + (e.code || e.message); }
};
document.getElementById('btnInfo').onclick = async () => {
  try { out.textContent = JSON.stringify(await window.ClusterExtension.selfInfo()); }
  catch (e) { out.textContent = 'ERR:' + (e.code || e.message); }
};
document.getElementById('btnWrite').onclick = async () => {
  try { out.textContent = JSON.stringify(await window.ClusterExtension.invoke('storage.local.write', { key: 'k1', value: 'saved-v1' })); }
  catch (e) { out.textContent = 'ERR:' + (e.code || e.message); }
};
document.getElementById('btnDenied').onclick = async () => {
  try { out.textContent = JSON.stringify(await window.ClusterExtension.invoke('extension.install', {})); }
  catch (e) { out.textContent = 'ERR:' + (e.code || e.message); }
};
document.getElementById('btnDomProbe').onclick = () => {
  let blocked = false;
  try { void window.parent.document.title; } catch { blocked = true; }
  let storageBlocked = false;
  try { void window.localStorage.length; } catch { storageBlocked = true; }
  out.textContent = JSON.stringify({ origin: window.origin, blocked, storageBlocked });
};
"""),
            ("cli.mjs", "export default async ({ args }) => ({ greeting: 'hi ' + (args.name || 'world') });"),
            ("svc.mjs", "export default async ({ payload }) => ({ pong: true, payload });"),
        ]))

        v2_zip_path = temp_path / "demo-ui-v2.zip"
        v2_zip_path.write_bytes(build_zip_bytes([
            ("manifest.json", json.dumps({
                "schema_version": 1,
                "id": "demo-ui",
                "name": {"zh": "示範面板", "en": "Demo Panel"},
                "version": "1.1.0",
                "description": {"zh": "升級權限測試", "en": "Permission upgrade test"},
                "permissions": ["extension.self.info", "storage.local.write", "storage.local.read", "wps.command.list"],
                "capabilities": {
                    "sidebar": {"title": {"zh": "示範面板", "en": "Demo Panel"}, "icon": "layers", "entry": "index.html"},
                    "cli": [{"action": "hello", "handler": "cli.mjs", "description": "Hello CLI", "optional": ["name"]}],
                },
            })),
            ("index.html", "<!doctype html><html><head></head><body><h1>Demo V2</h1></body></html>"),
            ("cli.mjs", "export default async () => ({ v: 2 });"),
        ]))

        bad_zip_path = temp_path / "traversal.zip"
        bad_zip_path.write_bytes(build_zip_bytes([
            ("../evil.js", "alert(1)"),
            ("manifest.json", "{}"),
        ]))

        folder_dir = temp_path / "folder-cli-only"
        folder_dir.mkdir()
        (folder_dir / "manifest.json").write_text(json.dumps({
            "schema_version": 1,
            "id": "folder-cli",
            "name": "Folder CLI",
            "version": "1.0.0",
            "capabilities": {
                "cli": [{"action": "run", "handler": "run.mjs", "description": "Run cli"}],
            },
        }), encoding="utf-8")
        (folder_dir / "run.mjs").write_text("export default async () => ({ ran: true });", encoding="utf-8")

        with subprocess.Popen(
            ["node", str(ROOT / "tests/fixtures/oauth-ui.mjs"), key, cert],
            stdout=subprocess.PIPE, text=True,
        ) as server:
            try:
                origin = server.stdout.readline().strip()
                assert origin.startswith("https://127.0.0.1:")
                browser = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE"))
                context = browser.new_context(
                    ignore_https_errors=True,
                    accept_downloads=True,
                    viewport={"width": 1280, "height": 800},
                    has_touch=True,
                    reduced_motion="reduce",
                )
                page = context.new_page()
                errors = []
                loaded_urls = []
                page.on("pageerror", lambda err: errors.append(str(err)))
                page.on("request", lambda req: loaded_urls.append(req.url))

                page.goto(origin + "/signin")
                page.get_by_role("link", name="Google 登入").click()
                page.wait_for_url(origin + "/cloud/workspace", timeout=8000)
                page.wait_for_timeout(400)

                # PRD-37: Verify lazy loading — panel.mjs and runtime.mjs are NOT loaded on sign-in.
                assert not any("/assets/extensions/panel.mjs" in u for u in loaded_urls), loaded_urls
                assert not any("/assets/extensions/runtime.mjs" in u for u in loaded_urls), loaded_urls

                # Open Explorer and check exact sidebar ordering, default collapsed state and row separators.
                page.locator("#explorerToggle").click()
                nav_ids = page.locator("#sidebar nav .navitem").evaluate_all("es=>es.map(e=>e.id)")
                assert nav_ids == ["chatNav", "notesNav", "logNav", "permissionNav", "wpsNav", "lpsNav"], nav_ids
                group = page.locator("#extensionNavGroup")
                expect(group).to_be_visible()
                expect(group.locator("#extensionToggle")).to_contain_text("擴充模組")
                expect(group.locator("#extensionToggle")).to_have_attribute("aria-expanded", "false")
                expect(group.locator("#extensionItems")).to_be_hidden()
                assert group.locator("#extensionToggle").evaluate("e=>getComputedStyle(e).borderBottomWidth") == "1px"
                # Align the extension trigger's icon and label with the ordinary Explorer row.
                chat_icon = page.locator("#chatNav svg").bounding_box()
                ext_icon = group.locator("#extensionToggle > svg").first.bounding_box()
                chat_text = page.locator("#chatNav span").first.bounding_box()
                ext_text = group.locator("#extensionToggle > span").bounding_box()
                assert abs(chat_icon["x"]-ext_icon["x"]) <= 1, (chat_icon, ext_icon)
                assert abs(chat_text["x"]-ext_text["x"]) <= 1, (chat_text, ext_text)
                group.locator("#extensionToggle").click()
                expect(group.locator("#extensionToggle")).to_have_attribute("aria-expanded", "true")
                expect(group.locator("#extensionItems")).to_be_visible()
                assert group.locator("#extApiNav").evaluate("e=>getComputedStyle(e).borderBottomWidth") == "1px"
                group.locator("#extensionToggle").click()
                expect(group.locator("#extensionItems")).to_be_hidden()
                group.locator("#extensionToggle").click()
                expect(group.locator("#extApiNav")).to_contain_text("可用 API 清單")
                expect(group.locator("#extModulesNav")).to_contain_text("已掛載模組")
                assert "模組介面" not in group.inner_text()
                assert group.locator("hr, [role='separator']").count() == 0

                # Open Available API List (triggers lazy load).
                group.locator("#extApiNav").click()
                expect(page.locator("#extApiPanel")).to_be_visible()
                expect(page.locator("#extApiList .ext-entry").first).to_be_visible()
                initial_api_count = page.locator("#extApiList .ext-entry").count()
                assert initial_api_count >= 13

                # API list, download action and row icon receive the shared style.
                page.evaluate("ClusterStyle.apply('starlight',{persist:false})")
                expect(page.locator("#extApiPanel")).to_have_css("background-image",re.compile(r'linear-gradient'))
                expect(page.locator("#extApiDownload")).to_have_css("background-image",re.compile(r'linear-gradient'))
                expect(page.locator("#extApiList .ext-ico").first).to_have_css("background-image",re.compile(r'linear-gradient'))
                for selector,role in [('#extApiPanel','container'),('#extApiDownload','selected'),
                                      ('#extApiList .ext-ico','control')]:
                    expect(page.locator(selector).first).to_have_css('background-color',page.evaluate(
                        "(role)=>getComputedStyle(document.documentElement).getPropertyValue('--tone-'+role).trim()",role))
                page.evaluate("ClusterStyle.apply('none',{persist:false})")
                expect(page.locator("#extApiPanel")).to_have_css("background-image","none")
                # Search & expand API contract.
                page.locator("#extApiSearch").fill("storage.local")
                expect(page.locator("#extApiList .ext-entry")).to_have_count(3)
                page.locator("#extApiList .ext-expand").first.click()
                expect(page.locator("#extApiList .ext-contract").first).to_be_visible()

                # Filtered JSON export.
                with page.expect_download() as dl_info:
                    page.locator("#extApiDownload").click()
                dl_data = json.loads(Path(dl_info.value.path()).read_text(encoding="utf-8"))
                assert dl_data["format"] == "cluster-extension-api-contracts-v1"
                assert dl_data["record_count"] == 3

                # Single API 2-hex RWXD editor.
                hex_btn = page.locator("#extApiList .ext-hex").first
                hex_btn.click()
                expect(page.locator("#extPermDialog")).to_be_visible()
                page.locator("#extPermSave").click()
                expect(page.locator("#extPermDialog")).to_be_hidden()

                # Batch-all permission applies to ALL non-internal APIs regardless of search filter.
                page.locator("#extApiBatch").click()
                expect(page.locator("#extPermDialog")).to_be_visible()
                # Set R to A (cycle R-: - -> Q -> A).
                r_card = page.locator("#extPermGrid .ext-perm-card").first
                r_card.click()
                r_card.click()
                expect(page.locator("#extPermHex")).to_have_text("08")
                page.locator("#extPermSave").click()
                expect(page.locator("#extPermDialog")).to_be_hidden()
                page.locator("#extApiSearch").fill("")
                expect(page.locator("#extApiList .ext-entry")).to_have_count(initial_api_count)
                assert page.locator("#extApiList .ext-hex", has_text="08").count() >= 10

                # Export the exact live list, then verify developer guide opens the
                # same data without importing into Chat or invoking an installer.
                with page.expect_download() as full_download:
                    page.locator("#extApiDownload").click()
                live_catalog = json.loads(Path(full_download.value.path()).read_text(encoding="utf-8"))
                assert live_catalog["record_count"] == initial_api_count

                # Switch to Installed Modules and test malicious ZIP rejection.
                group.locator("#extModulesNav").click()
                expect(page.locator("#extModPanel")).to_be_visible()
                page.set_viewport_size({"width": 390, "height": 800})
                if page.locator("#explorerToggle").get_attribute("aria-expanded") == "true":
                    page.locator("#explorerToggle").tap()
                expect(page.locator("#explorerToggle")).to_have_attribute("aria-expanded", "false")
                page.locator("#extGuideBtn").tap()
                guide = page.locator("dialog.extension-guide-attachment")
                expect(guide).to_be_visible()
                sources = {p.name: p.read_bytes() for p in (ROOT / "modules/extensions").iterdir() if p.is_file()}
                expect(guide.locator(".attachment-row")).to_have_count(len(sources) + 1)
                assert set(guide.locator(".attachment-meta strong").all_text_contents()) == set(sources) | {"cluster-api-contracts.json"}
                expect(guide.locator(".attachment-append")).to_be_hidden()
                header = guide.locator("header").bounding_box()
                title = guide.locator(".attachment-title").bounding_box()
                close = guide.locator(".attachment-header-actions button").last.bounding_box()
                summary = guide.locator(".attachment-summary").bounding_box()
                assert abs(header["x"] - title["x"]) <= 1
                assert abs(header["x"] + header["width"] - close["x"] - close["width"]) <= 1
                assert abs(header["width"] - summary["width"]) <= 1
                download_all = guide.locator(".attachment-download-all")
                download_rect = download_all.bounding_box()
                assert abs(download_rect["height"] - close["height"]) <= 1
                assert abs(download_rect["width"] - close["width"]) <= 1
                assert download_rect["x"] + download_rect["width"] <= close["x"] + 1
                assert abs(download_rect["y"] - close["y"]) <= 1
                with page.expect_download() as zip_download:
                    download_all.tap()
                assert zip_download.value.suggested_filename == "cluster-extension-developer-guide.zip"
                with zipfile.ZipFile(zip_download.value.path()) as archive:
                    assert archive.testzip() is None
                    assert set(archive.namelist()) == set(sources) | {"cluster-api-contracts.json"}
                    for name, data in sources.items():
                        assert archive.read(name) == data
                    assert json.loads(archive.read("cluster-api-contracts.json"))["apis"] == live_catalog["apis"]
                expect(guide).to_be_visible()
                viewer = page.locator("dialog.extension-guide-viewer")
                guide.locator(".attachment-hit", has_text="manifest.mjs").tap()
                expect(viewer).to_be_visible()
                expect(viewer.locator(".cm-content")).to_contain_text("import {EXTENSION_POLICY}")
                expect(viewer.locator(".cm-content")).to_have_attribute("contenteditable", "false")
                expect(viewer.locator("#codev-save")).to_be_hidden()
                with page.expect_download() as manifest_download:
                    viewer.locator("#codev-download").click()
                assert manifest_download.value.suggested_filename == "manifest.mjs"
                assert Path(manifest_download.value.path()).read_bytes() == (ROOT / "modules/extensions/manifest.mjs").read_bytes()
                viewer.locator("#codev-close").click()
                expect(guide).to_be_visible()
                guide.locator(".attachment-hit", has_text="sandbox-frame.html").tap()
                expect(viewer.locator(".cm-content")).to_contain_text("<!doctype html>", ignore_case=True)
                expect(viewer.locator(".cm-content")).to_have_attribute("contenteditable", "false")
                viewer.locator("#codev-close").click()
                expect(guide).to_be_visible()
                guide.locator(".attachment-hit", has_text="cluster-api-contracts.json").tap()
                expect(viewer).to_be_visible()
                expect(viewer.locator(".cm-content")).to_contain_text("cluster-extension-api-contracts-v1")
                expect(viewer.locator(".cm-content")).to_have_attribute("contenteditable", "false")
                with page.expect_download() as guide_download:
                    viewer.locator("#codev-download").click()
                catalog = json.loads(Path(guide_download.value.path()).read_text(encoding="utf-8"))
                assert catalog["apis"] == live_catalog["apis"]
                assert catalog["record_count"] == initial_api_count and catalog["query"] == ""
                viewer.locator("#codev-close").click()
                guide.locator(".attachment-header-actions button").last.click()
                expect(guide).to_be_hidden()
                expect(page.locator("#extModList .ext-entry")).to_have_count(0)
                page.locator("#extMountBtn").tap()
                expect(page.locator("#extMountDialog")).to_be_visible()
                # Exercise the actual mobile control, not the hidden input directly.
                with page.expect_file_chooser(timeout=5000) as invalid_zip:
                    page.locator("#extPickZip").tap()
                assert invalid_zip.value.element.get_attribute("id") == "extZipInput"
                invalid_zip.value.set_files(str(bad_zip_path))
                expect(page.locator("#extMountStatus")).to_contain_text("PATH_TRAVERSAL")

                # Install valid multi-capability ZIP v1.
                with page.expect_file_chooser(timeout=5000) as zip_choice:
                    page.locator("#extPickZip").tap()
                assert zip_choice.value.element.get_attribute("id") == "extZipInput"
                zip_choice.value.set_files(str(v1_zip_path))
                expect(page.locator("#extMountDialog")).to_be_hidden()
                expect(page.locator("#extModList")).to_contain_text("demo-ui")
                mod_entry = page.locator("#extensionModuleNav [data-ext-module-id='demo-ui']")
                expect(mod_entry).to_have_count(1)

                # Also verify pure-CLI folder import (no HTML required, no sidebar entry added).
                page.locator("#extMountBtn").tap()
                with page.expect_file_chooser(timeout=5000) as folder_choice:
                    page.locator("#extPickFolder").tap()
                assert folder_choice.value.element.get_attribute("id") == "extFolderInput"
                folder_choice.value.set_files(str(folder_dir))
                expect(page.locator("#extMountDialog")).to_be_hidden()
                expect(page.locator("#extModList")).to_contain_text("folder-cli")
                assert page.locator("#extensionModuleNav [data-ext-module-id='folder-cli']").count() == 0

                page.set_viewport_size({"width": 1280, "height": 800})
                page.locator("#explorerToggle").click()
                expect(mod_entry).to_be_visible()

                # Open mounted UI extension inside opaque sandboxed iframe (PRD-33..35).
                mod_entry.click()
                iframe_loc = page.locator("#extensionModuleWorkspace iframe")
                expect(iframe_loc).to_be_visible()
                assert iframe_loc.get_attribute("sandbox") == "allow-scripts"
                assert "allow-same-origin" not in (iframe_loc.get_attribute("sandbox") or "")
                # No extra Cluster module header injected inside #extensionModuleWorkspace.
                assert page.locator("#extensionModuleWorkspace header").count() == 0

                frame = iframe_loc.content_frame
                expect(frame.locator("#extTitle")).to_have_text("Extension Sandbox Ready", timeout=8000)
                frame.locator("#btnDomProbe").click()
                expect(frame.locator("#out")).to_contain_text('"origin":"null"')
                expect(frame.locator("#out")).to_contain_text('"blocked":true')
                expect(frame.locator("#out")).to_contain_text('"storageBlocked":true')

                frame.locator("#btnInfo").click()
                expect(frame.locator("#out")).to_contain_text('"id":"demo-ui"')

                # Verify storage.local.write is denied while batch policy is 08 (W=-).
                frame.locator("#btnWrite").click()
                expect(frame.locator("#out")).to_contain_text("PERMISSION_DENIED")

                frame.locator("#btnDenied").click()
                expect(frame.locator("#out")).to_contain_text("API_INTERNAL_ONLY")

                # Grant W=Q (40) on storage.local.write and verify interactive consent prompt works while #extensionWorkspace is hidden.
                group.locator("#extApiNav").click()
                page.locator("#extApiSearch").fill("storage.local.write")
                expect(page.locator("#extApiList .ext-entry")).to_have_count(1)
                page.locator("#extApiList .ext-hex").first.click()
                # Cycle R (A -> -), W (- -> Q).
                cards = page.locator("#extPermGrid .ext-perm-card")
                cards.nth(0).click()
                cards.nth(1).click()
                expect(page.locator("#extPermHex")).to_have_text("40")
                page.locator("#extPermSave").click()
                mod_entry.click()
                frame = page.locator("#extensionModuleWorkspace iframe").content_frame
                expect(frame.locator("#extTitle")).to_have_text("Extension Sandbox Ready", timeout=8000)
                frame.locator("#btnWrite").click()
                expect(page.locator("#extConsentDialog")).to_be_visible()
                page.locator("#extConsentAllow").click()
                expect(frame.locator("#out")).to_contain_text('"saved":true')

                # The sandbox submits through the workspace's authenticated Chat transport.
                group.locator("#extApiNav").click()
                page.locator("#extApiSearch").fill("ai.task.submit")
                expect(page.locator("#extApiList .ext-entry")).to_have_count(1)
                page.locator("#extApiList .ext-hex").first.click()
                cards.nth(0).click()
                cards.nth(2).click()
                expect(page.locator("#extPermHex")).to_have_text("20")
                page.locator("#extPermSave").click()

                task_requests = []
                model_requests = []

                def stub_chat(route):
                    body = route.request.post_data_json
                    if body.get("op") == "model.request":
                        model_requests.append(body)
                        route.fulfill(status=200, json={"output":{
                            "providerId":"openai", "modelId":"fixture-pure-model", "responseModelId":"fixture-pure-model",
                            "text":"Pure model answer", "status":"completed", "finishReason":None,
                            "usage":{"input_tokens":3,"output_tokens":2,"cached_tokens":None,"reasoning_tokens":None,
                                     "total_tokens":5,"response_bytes":200,"exact":True,"consistent":True},
                        }})
                        return
                    if body.get("op") != "task.submit":
                        route.fallback()
                        return
                    task_requests.append(body)
                    route.fulfill(status=202, json={
                        "status": "OK",
                        "output": {"taskId": body["taskId"], "roomId": body["roomId"], "status": "QUEUED"},
                    })

                page.route("**/api/v1/chat", stub_chat)
                mod_entry.click()
                frame = page.locator("#extensionModuleWorkspace iframe").content_frame
                frame.locator("#btnTask").click()
                expect(page.locator("#extConsentDialog")).to_be_visible()
                page.locator("#extConsentAllow").click()
                expect(frame.locator("#out")).to_contain_text('"status":"QUEUED"')
                assert len(task_requests) == 1
                sent = task_requests[0]
                assert sent["actorId"]
                for field in ("taskId", "requestId", "roomId"):
                    assert UUID(sent[field]).version == 4
                assert sent["model"] == "web"
                assert sent["messages"] == [{"role": "user", "content": "fixture text"}]

                # Paid AI submission retains its separate consent requirement
                # even when the owner selects X=AUTO in the API policy editor.
                group.locator("#extApiNav").click()
                page.locator("#extApiSearch").fill("ai.task.submit")
                expect(page.locator("#extApiList .ext-entry")).to_have_count(1)
                page.locator("#extApiList .ext-hex").first.click()
                expect(page.locator("#extPermHex")).to_have_text("20")
                cards.nth(2).click()
                expect(page.locator("#extPermHex")).to_have_text("02")
                page.locator("#extPermSave").click()
                mod_entry.click()
                frame = page.locator("#extensionModuleWorkspace iframe").content_frame
                frame.locator("#btnTask").click()
                expect(page.locator("#extConsentDialog")).to_be_visible()
                page.locator("#extConsentDeny").click()
                expect(frame.locator("#out")).to_contain_text("PERMISSION_DENIED")
                assert len(task_requests) == 1
                frame.locator("#btnDocuments").click()
                expect(page.locator("#extDocumentFiles")).to_be_visible()
                page.locator("#extDocumentFiles").set_input_files([str(pdf_path), str(csv_path)])
                page.locator("#extConsentAllow").click()
                expect(frame.locator("#out")).to_contain_text('"size":20971520')
                frame.locator("#btnSearchDocuments").click()
                expect(frame.locator("#out")).to_contain_text('"matchingPages":[1]', timeout=18000)
                expect(frame.locator("#out")).to_contain_text('"matches":1')
                assert len(task_requests) == 1

                frame.locator("#btnSendDocuments").click()
                expect(page.locator("#extConsentDialog")).to_be_visible()
                page.locator("#extConsentAllow").click()
                try:
                    expect(page.locator("#extDocumentPreview")).to_contain_text("Document needle", timeout=12000)
                except AssertionError as exc:
                    raise AssertionError(frame.locator("#out").text_content()) from exc
                assert len(task_requests) == 1
                page.locator("#extConsentDeny").click()
                expect(frame.locator("#out")).to_contain_text("AI_DOCUMENT_CLOUD_DENIED")
                assert len(task_requests) == 1

                frame.locator("#btnSendDocuments").click()
                expect(page.locator("#extConsentDialog")).to_be_visible()
                page.locator("#extConsentAllow").click()
                expect(page.locator("#extDocumentPreview")).to_contain_text("fixture.pdf", timeout=12000)
                preview = page.locator("#extDocumentPreview").text_content()
                page.locator("#extConsentAllow").click()
                expect(frame.locator("#out")).to_contain_text('"status":"QUEUED"')
                assert len(task_requests) == 2
                assert task_requests[1]["messages"][-1]["content"].endswith(preview)
                assert len(json.dumps(task_requests[1])) < 8192
                # Pure-model mAPI uses the real sandbox bridge and existing consent
                # modal. The one-shot fixture key is not rendered to the user.
                group.locator("#extApiNav").click()
                page.locator("#extApiSearch").fill("ai.model.request")
                expect(page.locator("#extApiList .ext-entry")).to_have_count(1)
                page.locator("#extApiList .ext-hex").first.click()
                cards.nth(0).click()
                cards.nth(2).click()
                cards.nth(2).click()
                expect(page.locator("#extPermHex")).to_have_text("02")
                page.locator("#extPermSave").click()
                mod_entry.click()
                frame = page.locator("#extensionModuleWorkspace iframe").content_frame
                frame.locator("#btnPureModel").click()
                expect(page.locator("#extConsentDialog")).to_be_visible()
                expect(page.locator("#extDocumentPreview")).to_contain_text("Pure request text")
                expect(page.locator("#extDocumentPreview")).not_to_contain_text("sk-browser-fixture-once")
                page.locator("#extConsentDeny").click()
                expect(frame.locator("#out")).to_contain_text("PERMISSION_DENIED")
                assert not model_requests
                frame.locator("#btnPureModel").click()
                expect(page.locator("#extConsentDialog")).to_be_visible()
                page.locator("#extConsentAllow").click()
                expect(frame.locator("#out")).to_contain_text("Pure model answer")
                assert len(model_requests) == 1 and len(task_requests) == 2
                assert model_requests[0] == {"op":"model.request","actorId":sent["actorId"],
                    "providerId":"openai","modelId":"fixture-pure-model","apiKey":"sk-browser-fixture-once",
                    "messages":[{"role":"user","content":"Pure request text"}],"maxOutputTokens":128}
                page.unroute("**/api/v1/chat", stub_chat)

                # Cross-tab live policy revocation (Tab B sets storage.local.write to 00; Tab A fails without reload).
                page_b = context.new_page()
                page_b.on("pageerror", lambda err: errors.append(str(err)))
                page_b.goto(origin + "/cloud/workspace")
                page_b.wait_for_url(origin + "/cloud/workspace", timeout=8000)
                page_b.locator("#explorerToggle").click()
                expect(page_b.locator("#extensionItems")).to_be_hidden()
                page_b.locator("#extensionToggle").click()
                page_b.locator("#extApiNav").click()
                page_b.locator("#extApiSearch").fill("storage.local.write")
                expect(page_b.locator("#extApiList .ext-entry")).to_have_count(1)
                page_b.locator("#extApiList .ext-hex").first.click()
                expect(page_b.locator("#extPermDialog")).to_be_visible()
                cards_b = page_b.locator("#extPermGrid .ext-perm-card")
                # W is currently Q -> A -> - (2 clicks).
                cards_b.nth(1).click()
                cards_b.nth(1).click()
                expect(page_b.locator("#extPermHex")).to_have_text("00")
                page_b.locator("#extPermSave").click()
                expect(page_b.locator("#extPermDialog")).to_be_hidden()
                page_b.close()
                # Tab A MUST reject immediately without reloading.
                frame.locator("#btnWrite").click()
                expect(frame.locator("#out")).to_contain_text("PERMISSION_DENIED")

                # Verify reload persistence & WPS CLI metadata hydration after reload.
                page.reload()
                page.wait_for_url(origin + "/cloud/workspace", timeout=8000)
                page.locator("#explorerToggle").click()
                expect(page.locator("#extensionItems")).to_be_hidden()
                page.locator("#extensionToggle").click()
                expect(page.locator("#extensionModuleNav [data-ext-module-id='demo-ui']")).to_be_visible()
                expand_command_group(page)
                page.locator("#wpsNav").click()
                # The public command tree now places the localized extension
                # branch under WPS. The legacy "ext" policy/CLI alias remains.
                wps_root = page.locator('#wpsHost .wps-row[data-command="wps"] .wps-name')
                expect(wps_root).to_be_visible(timeout=8000)
                if wps_root.get_attribute("aria-expanded") == "false":
                    wps_root.click()
                expect(wps_root).to_have_attribute("aria-expanded", "true")
                wps_ext_btn = page.locator('#wpsHost .wps-row[data-command="wps extension"] .wps-name')
                expect(wps_ext_btn).to_be_visible(timeout=8000)
                expect(wps_ext_btn).to_contain_text("擴充模組")
                wps_search = page.locator("#wpsHost input[data-id='search']")
                hello_row = page.locator('#wpsHost .wps-row[data-command="wps extension demo-ui hello"] .wps-name')
                run_row = page.locator('#wpsHost .wps-row[data-command="wps extension folder-cli run"] .wps-name')
                wps_search.fill("ext demo-ui hello")
                expect(hello_row).to_be_visible(timeout=8000)
                wps_search.fill("wps extension demo-ui hello")
                expect(hello_row).to_be_visible(timeout=8000)
                if hello_row.get_attribute("aria-expanded") == "false":
                    hello_row.click()
                expect(page.locator("#wpsHost .wps-usage").filter(has_text="wps extension demo-ui hello")).to_be_visible()
                wps_search.fill("ext folder-cli run")
                expect(run_row).to_be_visible(timeout=8000)
                wps_search.fill("wps extension folder-cli run")
                expect(run_row).to_be_visible(timeout=8000)
                wps_search.fill("")

                # Verify update permission escalation + rollback.
                page.locator("#extModulesNav").click()
                page.locator("#extMountBtn").click()
                with page.expect_file_chooser(timeout=5000) as update_choice:
                    page.locator("#extPickZip").click()
                update_choice.value.set_files(str(v2_zip_path))
                expect(page.locator("#extMountDialog")).to_be_hidden()
                expect(page.locator("#extModList")).to_contain_text("待核准權限")
                page.locator("#extModList button", has_text="詳情").first.click()
                expect(page.locator("#extDetailDialog")).to_be_visible()
                expect(page.locator("#extDetailDialog")).to_contain_text("wps.command.list")
                page.locator("#extDetailDialog button", has_text="回滾至上一版").click()
                expect(page.locator("#extDetailDialog")).to_be_hidden()
                expect(page.locator("#extModList")).to_contain_text("v1.0.0")

                # Verify backup export ZIP download.
                with page.expect_download() as backup_dl:
                    page.locator("#extBackupBtn").click()
                backup_zip_path = temp_path / "exported-backup.zip"
                backup_dl.value.save_as(str(backup_zip_path))
                assert backup_zip_path.stat().st_size > 100

                # Verify uninstall retains local data checkbox unchecked by default.
                page.locator("#extModList button", has_text="卸載").first.click()
                expect(page.locator("#extUninstallDialog")).to_be_visible()
                assert not page.locator("#extDeleteData").is_checked()
                page.locator("#extUninstallConfirm").click()
                expect(page.locator("#extensionModuleNav [data-ext-module-id='demo-ui']")).to_have_count(0)

                # Verify backup restore opens preview dialog with all privileged checkboxes unchecked by default.
                with page.expect_file_chooser(timeout=5000) as restore_choice:
                    page.locator("#extRestoreBtn").click()
                assert restore_choice.value.element.get_attribute("id") == "extRestoreInput"
                restore_choice.value.set_files(str(backup_zip_path))
                expect(page.locator("#extRestoreDialog")).to_be_visible()
                assert not page.locator("#extRestoreApprovePerms").is_checked()
                assert not page.locator("#extRestoreApplyPolicies").is_checked()
                assert not page.locator("#extRestoreOverwriteSame").is_checked()
                expect(page.locator("#extRestoreDetails")).to_contain_text("demo-ui")
                page.locator("#extRestoreConfirm").click()
                expect(page.locator("#extRestoreDialog")).to_be_hidden()
                expect(page.locator("#extensionModuleNav [data-ext-module-id='demo-ui']")).to_be_visible()
                # Because approveBackupPermissions stayed unchecked, elevated permissions require manual approval.
                expect(page.locator("#extModList")).to_contain_text("待核准權限")

                # Verify 6-language switching updates labels.
                page.locator("#settingsToggle").click()
                page.locator("#languageOpen").click()
                page.locator("[data-lang-choice='1']").click()
                expect(page.locator("#extensionToggle")).to_contain_text("Extensions")
                expect(page.locator("#extApiNav")).to_contain_text("Available APIs")
                expect(page.locator("#extModulesNav")).to_contain_text("Installed modules")

                # Verify preset + custom palette switching updates CSS variables cleanly.
                bg_before = page.evaluate("getComputedStyle(document.getElementById('extensionWorkspace')).getPropertyValue('--bg').trim() || getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()")
                page.locator("#settingsToggle").click()
                page.locator("#paletteOpen").click()
                page.locator("[data-preset='1']").click()
                bg_preset = page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()")
                assert bg_preset != bg_before, f"Palette did not update: {bg_before} -> {bg_preset}"
                page.locator("#customOpen").click()
                page.locator("#r").fill("34")
                page.locator("#g").fill("68")
                page.locator("#b").fill("102")
                page.locator("#b").dispatch_event("change")
                page.locator("#palClose").click()

                # Responsive layout: verify the actual content area, not just document width.
                def open_extension(nav_id, panel_id):
                    if page.locator("#explorerToggle").get_attribute("aria-expanded") != "true":
                        page.locator("#explorerToggle").click()
                    chat_icon = page.locator("#chatNav svg").bounding_box()
                    ext_icon = page.locator("#extensionToggle > svg").first.bounding_box()
                    chat_text = page.locator("#chatNav span").first.bounding_box()
                    ext_text = page.locator("#extensionToggle > span").bounding_box()
                    assert abs(chat_icon["x"]-ext_icon["x"]) <= 1, (chat_icon, ext_icon)
                    assert abs(chat_text["x"]-ext_text["x"]) <= 1, (chat_text, ext_text)
                    if page.locator("#extensionToggle").get_attribute("aria-expanded") != "true":
                        page.locator("#extensionToggle").click()
                    page.locator(nav_id).click()
                    expect(page.locator(panel_id)).to_be_visible()
                    # On narrow displays, dismiss the overlay before measuring the workspace.
                    if page.locator("#explorerToggle").get_attribute("aria-expanded") == "true":
                        page.locator("#explorerToggle").click()
                    expect(page.locator("#explorerToggle")).to_have_attribute("aria-expanded", "false")

                def assert_layout(panel_id, search_id, left_id, right_id):
                    panel = page.locator(panel_id)
                    # All controls must fit *within the toolbar*, on a single horizontal row.
                    toolbar = panel.locator(".ext-toolbar")
                    boxes = [page.locator(item).bounding_box() for item in (search_id, left_id, right_id)]
                    tb = toolbar.bounding_box()
                    assert all(b and b["width"] > 0 for b in boxes), boxes
                    assert boxes[0]["width"] >= 60, boxes
                    assert all(abs((b["y"]+b["height"]/2)-(boxes[0]["y"]+boxes[0]["height"]/2)) <= 2 for b in boxes), boxes
                    assert boxes[0]["x"]+boxes[0]["width"] <= boxes[1]["x"]+1, boxes
                    assert boxes[1]["x"]+boxes[1]["width"] <= boxes[2]["x"]+1, boxes
                    assert boxes[2]["x"]+boxes[2]["width"] <= tb["x"]+tb["width"]+1, boxes
                    assert toolbar.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                    assert not page.evaluate("document.documentElement.scrollWidth > innerWidth + 1")
                    pane = panel.bounding_box()
                    host = page.locator("#extensionWorkspace").bounding_box()
                    assert pane["width"] >= host["width"]-34, (pane, host)
                    assert pane["y"]+pane["height"] >= host["y"]+host["height"]-18, (pane, host)
                    assert panel.locator(".ext-scroll").evaluate("e=>e.scrollWidth<=e.clientWidth+1")

                for width,height in ((320,640),(375,740),(768,900),(1280,800),(1920,1080)):
                    page.set_viewport_size({"width":width,"height":height})
                    for language in range(6):
                        page.locator("#settingsToggle").click()
                        page.locator("#languageOpen").click()
                        page.locator(f"[data-lang-choice='{language}']").click()
                        open_extension("#extApiNav", "#extApiPanel")
                        assert_layout("#extApiPanel","#extApiSearch","#extApiBatch","#extApiDownload")
                        assert page.locator("#extApiList .ext-row").first.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                        # The list stays scrollable independently and the toolbar stays fixed.
                        open_extension("#extModulesNav", "#extModPanel")
                        assert_layout("#extModPanel","#extModSearch","#extBackupBtn","#extRestoreBtn")
                        expect(page.locator("#extMountBtn")).to_be_visible()
                        expect(page.locator("#extGuideBtn")).to_be_visible()
                        title = page.locator(".ext-title-wrap").bounding_box()
                        mount = page.locator("#extMountBtn").bounding_box()
                        guide = page.locator("#extGuideBtn").bounding_box()
                        assert mount["y"] >= title["y"] + title["height"] - 1
                        assert abs(mount["width"] - guide["width"]) <= 1 and abs(mount["height"] - guide["height"]) <= 1
                        assert abs(mount["y"] - guide["y"]) <= 1 and mount["x"] >= guide["x"] + guide["width"] - 1
                        assert mount["x"] + mount["width"] <= width + 1
                        if width in (768,1280,1920) and language == 2:
                            # Container queries must adapt to available width while Explorer stays open.
                            page.locator("#explorerToggle").click()
                            expect(page.locator("#explorerToggle")).to_have_attribute("aria-expanded", "true")
                            assert_layout("#extModPanel","#extModSearch","#extBackupBtn","#extRestoreBtn")
                            page.locator("#extApiNav").click()
                            expect(page.locator("#extApiPanel")).to_be_visible()
                            assert_layout("#extApiPanel","#extApiSearch","#extApiBatch","#extApiDownload")
                            if page.locator("#explorerToggle").get_attribute("aria-expanded") == "true":
                                page.locator("#explorerToggle").click()
                    print(f"extension responsive {width}×{height}: 6 languages PASS")

                # Verify /database admin hides #extensionNavGroup.
                page.goto(origin + "/database")
                page.wait_for_load_state("domcontentloaded")
                expect(page.locator("#extensionNavGroup")).to_be_hidden()

                assert not errors, f"Page errors: {errors}"
                print("extension_system_ui: PASS")
                browser.close()
            finally:
                server.terminate()
                server.wait(timeout=5)


if __name__ == "__main__":
    main()
