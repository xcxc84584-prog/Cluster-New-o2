import importlib.util
from pathlib import Path
import re
import unittest
from unittest.mock import patch

source = Path(__file__).resolve().parents[1] / 'scripts' / 'build.py'
spec = importlib.util.spec_from_file_location("o2_build", source)
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class BuildTests(unittest.TestCase):
    def test_pages_is_an_launcher_not_a_password_form(self):
        html = builder.render(True, "")
        self.assertNotIn('type="password"', html)
        self.assertNotIn('id="form"', html)
        self.assertIn("form-action 'none'", html)
        self.assertIn('data-build="pages"', html)
        self.assertIn('data-api=""', html)
        self.assertNotIn('cluster.visitor', html)
        self.assertIn('guestLimit', html)

    def test_neon_url_or_other_worker_cannot_be_a_pages_origin(self):
        for origin in ('postgresql://example.neon.tech/test',
                       'https://cluster-new-o-api.xcxc84584.workers.dev',
                       'https://cluster-new-o2-api.demo.workers.dev/extra',
                       'https://user:password@cluster-new-o2-api.demo.workers.dev'):
            with self.assertRaises(ValueError):
                builder.api_origin(origin)
        self.assertEqual(builder.api_origin('https://cluster-new-o2-api.demo.workers.dev/'),
                         'https://cluster-new-o2-api.demo.workers.dev')

    def test_permission_assets_are_worker_only(self):
        builder.build()
        root=builder.ROOT
        self.assertIn("Cluster New-o2</footer>",(root/"backend/dist/signin.html").read_text())
        version=builder.app_version()
        for path in ("pages-dist/index.html","backend/dist/signin.html","backend/dist/workspace.html"):
            markup=(root/path).read_text()
            self.assertIn(f'<meta name="app-version" content="{version}">',markup)
            self.assertNotIn("{{APP_VERSION}}",markup)
        self.assertIn(f'class="brand-version">{version}</small>',(root/"backend/dist/workspace.html").read_text())
        for out in ("pages-dist", "backend/dist"):
            for name in ("style.js", "appearance.css", "starlight.css", "starlight.js"):
                self.assertEqual((root/out/"assets"/name).read_bytes(), (root/"ui"/name).read_bytes())
        self.assertTrue((root/"backend/dist/assets/permission-registry/panel.mjs").is_file())
        self.assertFalse((root/"pages-dist/assets/permission-registry").exists())
        self.assertTrue((root/"backend/dist/assets/command-core/index.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/wps/panel.mjs").is_file())
        self.assertFalse((root/"pages-dist/assets/wps").exists())
        self.assertTrue((root/"backend/dist/assets/mind-map-note/index.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/mind-map-note/loading.mjs").is_file())
        self.assertFalse((root/"pages-dist/assets/mind-map-note").exists())
        self.assertTrue((root/"backend/dist/assets/plugin-core/gateway.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/plugin-core/task-ledger.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/imagine/adapter.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/web/engine.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/chat/plugin-host.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/codemirror/core.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/codemirror/lang-javascript.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/codemirror/lang-config.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/codemirror/lang-sql.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/codemirror/lang-clike.mjs").is_file())
        self.assertTrue(any((root/"backend/dist/assets/codemirror/chunks").glob("cm-core-*.mjs")))
        self.assertTrue((root/"backend/dist/_headers").is_file())
        headers_text = (root/"backend/dist/_headers").read_text()
        self.assertIn("! Cache-Control", headers_text)
        self.assertIn("immutable", headers_text)
        self.assertTrue((root/"backend/dist/assets/code-editor/core.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/code-editor/session.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/code-editor/large-range.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/code-editor/edit-journal.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/code-editor/large-controller.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/chat/code-editor.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/chat/code-editor.css").is_file())
        for name in ("html-preview.mjs","html-preview-frame.html","composer-clipboard.mjs","text-overflow.mjs"):
            self.assertTrue((root/"backend/dist/assets/chat"/name).is_file())
        self.assertTrue((root/"backend/dist/assets/chat/viewer-shell.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/chat/live-queue.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/chat/progress-engine.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/lps/panel.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/extensions/panel.mjs").is_file())
        self.assertTrue((root/"backend/dist/assets/extensions/sandbox-frame.html").is_file())
        self.assertTrue((root/"backend/dist/assets/extensions/runtime.mjs").is_file())
        import hashlib, json
        guide = json.loads((root/"backend/dist/assets/extensions/developer-guide-sources.json").read_text(encoding="utf-8"))
        source = root/"modules/extensions"
        files = {p.relative_to(source).as_posix(): p.read_bytes() for p in source.rglob("*") if p.is_file()}
        self.assertEqual(set(files), {f["name"] for f in guide["files"]})
        for entry in guide["files"]:
            raw = files[entry["name"]]
            self.assertEqual(entry["content"].encode("utf-8"), raw)
            self.assertEqual(entry["size"], len(raw))
            self.assertEqual(entry["sha256"], hashlib.sha256(raw).hexdigest())
        self.assertTrue((root/"backend/dist/assets/lps/runtime.ps1").is_file())
        manifest_path = root/"backend/dist/assets/lps/runtime-manifest.json"
        self.assertTrue(manifest_path.is_file())
        manifest = json.loads(manifest_path.read_text())
        self.assertEqual(manifest["sha256"], hashlib.sha256((root/"backend/dist/assets/lps/runtime.ps1").read_bytes()).hexdigest())
        self.assertFalse((root/"pages-dist/assets/lps").exists())
        self.assertFalse((root/"pages-dist/assets/extensions").exists())
        self.assertFalse((root/"pages-dist/assets/plugin-core").exists())
        self.assertFalse((root/"pages-dist/assets/imagine").exists())
        self.assertFalse((root/"pages-dist/assets/web").exists())
        self.assertFalse((root/"pages-dist/assets/codemirror").exists())
        self.assertFalse((root/"pages-dist/assets/code-editor").exists())
        self.assertFalse((root/"pages-dist/_headers").exists())

    def test_pdfjs_and_fonts_are_required_worker_assets(self):
        builder.build(worker_only=True)
        root=builder.ROOT/"backend/dist/assets"
        for name in ("pdf.min.mjs","pdf.worker.min.mjs","LICENSE"):
            self.assertGreater((root/"pdfjs"/name).stat().st_size, 0)
        for name in ("NotoSansCJK-Regular.ttc","NotoSansCJK-Bold.ttc","math.ttf","FONT-LICENSE","MATH-LICENSE"):
            self.assertIn((root/"typst"/name).stat().st_size, range(1,25*1024*1024+1))

    def test_pages_only_never_prepares_worker_dependencies(self):
        with patch.object(builder,"worker_dependencies",side_effect=AssertionError), patch.object(builder,"font_assets",side_effect=AssertionError):
            builder.build(pages_only=True)

    def test_typst_binding_fails_closed_without_dynamic_eval(self):
        binding = (builder.ROOT/"backend/node_modules/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler.mjs").read_text()
        result = builder.safe_typst_compiler(binding)
        self.assertNotRegex(result, r"\bnew\s+Function\s*\(")
        self.assertIn("PDF_UNSUPPORTED_COMPILER_CALLBACK", result)
        with self.assertRaises(ValueError):
            builder.safe_typst_compiler(binding + "\nnew Function('return 1')")
        with self.assertRaises(ValueError):
            builder.safe_typst_compiler("unrecognized binding")

    def test_both_views_offer_only_google_and_guest(self):
        for static in (True,False):
            html = builder.render(static, "")
            self.assertIn('<title>Cluster</title>', html)
            self.assertIn('<meta name="application-name" content="Cluster">', html)
            self.assertIn('<meta name="apple-mobile-web-app-title" content="Cluster">', html)
            self.assertNotIn('type="password"', html)
            self.assertNotIn('href="#register"', html)
            self.assertIn('data-t="google"', html)
            self.assertIn("'/auth/google/start'", html)
            self.assertIn('href="#guest"', html)
            self.assertEqual(re.findall(r'<script src="([^"]+)">', html), ['./assets/theme.js','./assets/style.js','./assets/portal.js'])


if __name__ == '__main__':
    unittest.main()

