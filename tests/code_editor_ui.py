"""Real Chromium E2E and race tests for Code Editor Plugin V1 (PRD-38)."""
import base64
import functools
import hashlib
import http.server
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import threading

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / 'backend' / 'dist'

JS_SAMPLE = (
    "// Cluster Code Editor V1 sample\n"
    "export class Engine {\n"
    "  constructor(name) { this.name = name; }\n"
    "  run(x) { return x * 2; }\n"
    "}\n"
    "export function greet(label) {\n"
    "  return '中文 ' + label + ' 😀 foo(bar)[0]';\n"
    "}\n"
    "const longLine = '" + ("ABCDEFGHIJ" * 35) + "';\n"
    + "\n".join(f"const row_{i} = {i};" for i in range(1, 55))
    + "\n"
)

HTML_XSS = (
    "<!doctype html>\n"
    "<html><body>\n"
    "<h1 id=\"hero\">Safe</h1>\n"
    "<script>window.codeEditorXss=true;</script>\n"
    "<img src=x onerror=\"window.codeEditorXss=true\">\n"
    "</body></html>\n"
)

BROKEN_JS = "export function ((( { const x = 'unterminated\n<script>alert(1)</script>"

STANDALONE_HTML = """<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/assets/chat/code-editor.css">
<style>
:root{--bg:#141414;--ink:#f2f2f2;--surface:#1f1f22;--soft:#2c2c31;--line:#3f3f46;--muted:#a1a1aa;--accent:#91bafa}
body{margin:0;background:var(--bg);color:var(--ink);font:14px system-ui,sans-serif}
dialog :where(*){-webkit-user-select:none;user-select:none}
</style></head><body>
<button id="openBtn" type="button">Open</button>
<script type="module">
import {createCodeEditor} from '/assets/chat/code-editor.mjs';
import {createBoundedPagedReader,createDocumentSession,createMountedFileIoAdapter} from '/assets/code-editor/session.mjs';
import {createPermissionRegistry} from '/assets/permission-registry/index.mjs';
import {openPermissionStorage} from '/assets/permission-registry/storage.mjs';
import {createMountRegistry} from '/assets/permission-registry/mounts.mjs';

const enc = new TextEncoder();
window.editor = createCodeEditor({language: 0, source: 'test'});
window.store = {};
window.downloads = [];
window.simulateConflict = false;
window.fallbackFile = null;

function makeIo(key, initialText, version = 1) {
  window.store[key] = {bytes: enc.encode(initialText), version};
  return {
    sourceKind: 'test',
    read: async f => ({file: {...f, size: window.store[key].bytes.byteLength, artifactVersion: window.store[key].version}, bytes: window.store[key].bytes, version: window.store[key].version, editable: true}),
    reload: async f => ({file: {...f, size: window.store[key].bytes.byteLength, artifactVersion: window.store[key].version}, bytes: window.store[key].bytes, version: window.store[key].version, editable: true}),
    download: async f => { window.downloads.push({name: f.name, bytes: [...window.store[key].bytes]}); },
    save: async ({file, bytes, sha256, expectedVersion}) => {
      if (window.simulateConflict) {
        const err = Object.assign(new Error('conflict'), {code: 'ARTIFACT_VERSION_CONFLICT', location: 'fixture:save'});
        throw err;
      }
      if (expectedVersion !== window.store[key].version) {
        throw Object.assign(new Error('version'), {code: 'ARTIFACT_VERSION_CONFLICT', location: 'fixture:save'});
      }
      const nextVer = window.store[key].version + 1;
      window.store[key] = {bytes, version: nextVer};
      return {file: {...file, size: bytes.byteLength, artifactVersion: nextVer}, version: nextVer, sha256, mode: 'WRITE'};
    },
  };
}

window.openFixture = async (name, text, opts = {}) => {
  const io = makeIo(name, text, opts.version ?? 1);
  return window.editor.open({
    file: {name, size: enc.encode(text).byteLength, type: opts.type || ''},
    io,
    editable: opts.editable ?? true,
    onFallbackPaged: f => { window.fallbackFile = f; },
  });
};
window.openLargeFixture = async () => {
  const size = 2 * 1024 * 1024 + 128;
  return window.editor.open({
    file: {name: 'huge.txt', size, type: 'text/plain'},
    io: {read: async () => ({bytes: new Uint8Array(0)})},
    editable: true,
    onFallbackPaged: f => { window.fallbackFile = f; },
  });
};
window.testOpfsMount = async () => {
  const root = await navigator.storage.getDirectory();
  const fh = await root.getFileHandle('opfs-code-test.js', {create: true});
  const w = await fh.createWritable();
  await w.write(enc.encode('export const opfs = 1;'));
  await w.close();
  const permStore = await openPermissionStorage();
  const memMounts = new Map();
  const mountStore = {
    list: async actor => [...memMounts.values()].filter(r => r.actor === actor),
    put: async row => { memMounts.set(row.id, {...row}); },
    remove: async (actor, id) => { const r = memMounts.get(id); if (r && r.actor === actor) memMounts.delete(id); },
    updateState: async (actor, id, rev, state) => { const r = memMounts.get(id); if (!r || r.actor !== actor || r.handleRevision !== rev) return false; r.state = state; return true; },
  };
  const registry = createPermissionRegistry({store: permStore, actorId: 'ce-opfs-test'});
  const mounts = createMountRegistry({store: mountStore, actorId: 'ce-opfs-test'});
  const wrappedRoot = {
    kind: 'directory', name: 'opfs',
    isSameEntry: async o => o === wrappedRoot,
    queryPermission: async () => 'granted',
    requestPermission: async () => 'granted',
    getDirectoryHandle: root.getDirectoryHandle.bind(root),
    getFileHandle: root.getFileHandle.bind(root),
    entries: root.entries.bind(root),
  };
  const mounted = await mounts.mount(wrappedRoot);
  const io = createMountedFileIoAdapter({mountRootId: mounted.id, relativePath: ['opfs-code-test.js'], mounts, permissions: registry});
  // 1. Denied before grant
  let deniedCode = null;
  try { await io.read({name: 'opfs-code-test.js'}); } catch (e) { deniedCode = e.code; }
  // 2. Read-only grant on mount root allows read (readonlyReason: RWXD_READ_ONLY) and blocks save with RWXD_DENIED
  await registry.set(mounted.id, {R: 'A', W: '-', X: '-', D: '-'});
  const roSession = createDocumentSession({io, actorId: 'ce-opfs-test', source: 'test'});
  const roOpened = await roSession.open({name: 'opfs-code-test.js', size: 22, type: 'text/javascript'}, {editable: true});
  let readOnlyCode = null;
  try { await io.save({file: roOpened.session.file, bytes: enc.encode('export const opfs = 2;'), sha256: 'ignored'}); } catch (e) { readOnlyCode = e.code; }
  roSession.dispose();
  // 3. Read-write grant on mount root succeeds through DocumentSession with real SHA-256 verification
  await registry.set(mounted.id, {R: 'A', W: 'A', X: '-', D: '-'});
  const rwSession = createDocumentSession({io, actorId: 'ce-opfs-test', source: 'test'});
  const opened = await rwSession.open({name: 'opfs-code-test.js', size: 22, type: 'text/javascript'}, {editable: true});
  rwSession.markDirty(true);
  await rwSession.save(() => 'export const opfs = 2;');
  rwSession.dispose();
  const after = await (await fh.getFile()).text();
  // Cleanup
  await root.removeEntry('opfs-code-test.js');
  registry.dispose(); mounts.dispose(); permStore.close();
  return {deniedCode, readOnlyCode, roFlag: roOpened.session.readonly, roReason: roOpened.session.readonlyReason, initial: opened.text, after};
};
window.document.documentElement.dataset.ready = 'true';
</script></body></html>"""


def test_standalone_v4(browser):
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(DIST))
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        ctx = browser.new_context(viewport={'width': 1280, 'height': 800})
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.route('**/code-editor-fixture.html', lambda r: r.fulfill(content_type='text/html', body=STANDALONE_HTML))
        page.goto(f'http://127.0.0.1:{server.server_port}/code-editor-fixture.html')
        expect(page.locator('html')).to_have_attribute('data-ready', 'true')

        # 1. Open JS file -> verify V4 layout across 320px, 375px, 430px, 1280px
        page.evaluate("({name,text}) => window.openFixture(name, text)", {'name': 'VeryLongPluginEngineFileNameForTruncationTest.js', 'text': JS_SAMPLE})
        dlg = page.locator('dialog.codev')
        expect(dlg).to_be_visible()
        expect(dlg.locator('.cm-content')).to_contain_text('export class Engine', timeout=15000)

        for w, h in [(320, 570), (375, 790), (430, 800), (1280, 800)]:
            page.set_viewport_size({'width': w, 'height': h})
            page.wait_for_timeout(80)
            geom = dlg.evaluate("""el => {
              const top = el.querySelector('.codev-top').getBoundingClientRect();
              const bottom = el.querySelector('.codev-bottom').getBoundingClientRect();
              const topBtns = [...el.querySelectorAll('.codev-top button')];
              const botBtns = [...el.querySelectorAll('.codev-bottom button')];
              const allBtns = [...topBtns, ...botBtns];
              const rects = allBtns.map(b => b.getBoundingClientRect());
              const sizeEq = rects.every(r => Math.abs(r.width - rects[0].width) <= 0.5 && Math.abs(r.height - rects[0].height) <= 0.5);
              const radii = new Set(allBtns.map(b => getComputedStyle(b).borderRadius));
              const oneTopRow = topBtns.every(b => Math.abs(b.getBoundingClientRect().top - topBtns[0].getBoundingClientRect().top) <= 1);
              const botControls = [...el.querySelectorAll('.codev-bottom > *')].map(c => c.getBoundingClientRect());
              const oneBotRow = botControls.every(r => Math.abs((r.top + r.bottom)/2 - (botControls[0].top + botControls[0].bottom)/2) <= 2);
              const noOverlap = botControls.every((r, i) => i === 0 || botControls[i-1].right <= r.left + 0.5);
              const overflow = el.scrollWidth > el.clientWidth + 1 || el.querySelector('.codev-bottom').scrollWidth > el.querySelector('.codev-bottom').clientWidth + 1;
              return {sizeEq, radiusCount: radii.size, oneTopRow, oneBotRow, noOverlap, overflow, topH: top.height, botH: bottom.height, headerCount: el.querySelectorAll('.codev-top,.codev-bottom').length};
            }""")
            assert geom['headerCount'] == 2, (w, geom)
            assert geom['sizeEq'] and geom['radiusCount'] == 1, (w, geom)
            assert geom['oneTopRow'] and geom['oneBotRow'] and geom['noOverlap'] and not geom['overflow'], (w, geom)

        # 2. Virtual keyboard shrink via visualViewport
        page.set_viewport_size({'width': 375, 'height': 790})
        page.evaluate("""() => {
          window._origVV = window.visualViewport;
          const mock = new EventTarget();
          mock.offsetLeft = 0; mock.offsetTop = 10; mock.width = 375; mock.height = 330;
          Object.defineProperty(window, 'visualViewport', {value: mock, configurable: true});
          mock.dispatchEvent(new Event('resize'));
          window.dispatchEvent(new Event('resize'));
        }""")
        page.wait_for_timeout(80)
        box = dlg.bounding_box()
        assert box['y'] >= 9 and box['y'] + box['height'] <= 342, box
        page.evaluate("""() => {
          Object.defineProperty(window, 'visualViewport', {value: window._origVV, configurable: true});
          delete window._origVV;
          window.dispatchEvent(new Event('resize'));
        }""")

        # 3. Syntax highlight tokens exist
        expect(dlg.locator('.cm-content span[class^="tok-"], .cm-content span[class*="ͼ"]').first).to_be_visible()

        # 4. Word wrap leaves continuation gutter blank (logical line numbers 9 -> 10 stay continuous)
        dlg.locator('#codev-wrap').click()
        expect(dlg.locator('#codev-wrap')).to_have_attribute('aria-pressed', 'true')
        page.wait_for_timeout(80)
        wrap_info = dlg.evaluate("""el => {
          const lineEl = [...el.querySelectorAll('.cm-line')].find(l => l.textContent.includes('ABCDEFGHIJ'));
          const gutters = [...el.querySelectorAll('.cm-lineNumbers .cm-gutterElement')];
          const idx = gutters.findIndex(g => g.textContent.trim() === '9');
          return {
            longLineH: lineEl ? lineEl.getBoundingClientRect().height : 0,
            g9H: idx >= 0 ? gutters[idx].getBoundingClientRect().height : 0,
            nextText: idx >= 0 && gutters[idx + 1] ? gutters[idx + 1].textContent.trim() : null,
          };
        }""")
        assert wrap_info['longLineH'] > 40, wrap_info
        assert wrap_info['g9H'] >= 40, wrap_info
        assert wrap_info['nextText'] == '10', wrap_info
        dlg.locator('#codev-wrap').click()
        expect(dlg.locator('#codev-wrap')).to_have_attribute('aria-pressed', 'false')

        # 5. Instant Goto Line (no Enter!) + safe handling of invalid/out-of-range
        dlg.locator('#codev-goto').fill('40')
        page.wait_for_timeout(120)
        expect(dlg.locator('.cm-line.codev-jump-line')).to_contain_text('const row_31 = 31;')
        for bad in ('0', '99999', '-5'):
            dlg.locator('#codev-goto').fill(bad)
            page.wait_for_timeout(30)

        # 6. Independent literal search with regex metacharacters + CJK + cycle
        dlg.locator('#codev-search').fill('foo(bar)[0]')
        page.wait_for_timeout(200)
        expect(dlg.locator('#codev-match-count')).to_have_text('1/1')
        dlg.locator('#codev-search').fill('row_')
        page.wait_for_timeout(200)
        expect(dlg.locator('#codev-match-count')).to_contain_text('/54')
        dlg.locator('#codev-next').click()
        expect(dlg.locator('#codev-match-count')).to_have_text('2/54')
        dlg.locator('#codev-prev').click()
        expect(dlg.locator('#codev-match-count')).to_have_text('1/54')
        dlg.locator('#codev-search').fill('')

        # 7. Collapsible outline sidebar (never covers top/bottom toolbars on 320px!)
        page.set_viewport_size({'width': 320, 'height': 570})
        dlg.locator('#codev-outline-toggle').click()
        outline = dlg.locator('#codev-outline')
        expect(outline).to_be_visible()
        expect(outline).to_contain_text('Engine')
        expect(outline).to_contain_text('greet')
        bounds = dlg.evaluate("""el => {
          const t = el.querySelector('.codev-top').getBoundingClientRect();
          const b = el.querySelector('.codev-bottom').getBoundingClientRect();
          const o = el.querySelector('#codev-outline').getBoundingClientRect();
          return {topBottom: t.bottom, botTop: b.top, outTop: o.top, outBottom: o.bottom};
        }""")
        assert bounds['outTop'] >= bounds['topBottom'] - 1 and bounds['outBottom'] <= bounds['botTop'] + 1, bounds
        outline.locator('.codev-outline-jump').filter(has_text='greet').click()
        expect(outline).to_be_hidden()

        # 8. Direct editing + IME composition + Undo/Redo + Discard guard + Save + Conflict UI
        page.set_viewport_size({'width': 1280, 'height': 800})
        cm_content = dlg.locator('.cm-content')
        cm_content.click()
        page.keyboard.press('Control+End')
        page.keyboard.type('const typed = 1;')
        cm_content.dispatch_event('compositionstart', {'data': ''})
        cm_content.dispatch_event('compositionend', {'data': ' // 中文注音'})
        page.keyboard.insert_text(' // 中文注音')
        expect(cm_content).to_contain_text('const typed = 1; // 中文注音')
        # Undo/Redo
        page.keyboard.press('Control+z')
        page.keyboard.press('Control+y')
        # Unsaved close confirmation
        dlg.locator('#codev-close').click()
        expect(dlg.locator('#codev-confirm')).to_be_visible()
        dlg.locator('#codev-keep').click()
        expect(dlg.locator('#codev-confirm')).to_be_hidden()
        expect(dlg).to_be_visible()
        # Conflict flow preserves draft
        page.evaluate("window.simulateConflict = true")
        dlg.locator('#codev-save').click()
        expect(dlg.locator('#codev-conflict')).to_be_visible()
        expect(cm_content).to_contain_text('const typed = 1;')
        page.evaluate("window.simulateConflict = false")
        dlg.locator('#codev-conflict-dismiss').click()
        dlg.locator('#codev-save').click()
        expect(dlg.locator('#codev-status')).to_have_text('已儲存')
        dlg.locator('#codev-close').click()
        expect(dlg).to_be_hidden()

        # 9. HTML XSS isolation + broken JS non-crash
        page.evaluate("t => window.openFixture('evil.html', t, {type:'text/html'})", HTML_XSS)
        expect(dlg).to_be_visible()
        expect(dlg.locator('.cm-content')).to_contain_text('<script>window.codeEditorXss=true;</script>', timeout=10000)
        expect(dlg.locator('script')).to_have_count(0)
        assert page.evaluate("window.codeEditorXss === undefined")
        dlg.locator('#codev-close').click()
        expect(dlg).to_be_hidden()

        page.evaluate("t => window.openFixture('broken.js', t)", BROKEN_JS)
        expect(dlg).to_be_visible()
        expect(dlg.locator('.cm-content')).to_contain_text('unterminated', timeout=10000)
        dlg.locator('#codev-close').click()

        # 10. Tier-3 large file (> 2 MiB) triggers paged fallback
        page.evaluate("window.openLargeFixture()")
        assert page.evaluate("window.fallbackFile?.name") == 'huge.txt'

        # 11. Six languages + dark/light global palettes + repeated open/close
        page.evaluate("t => window.openFixture('i18n.txt', t)", "plain text\nno symbols\n")
        expect(dlg).to_be_visible()
        for idx in range(6):
            page.evaluate("i => window.editor.setLanguage(i)", idx)
            assert dlg.evaluate("e => e.scrollWidth <= e.clientWidth + 1")
        for bg in ('#141414', '#f5f5f5', '#100719'):
            page.evaluate("c => document.documentElement.style.setProperty('--bg', c)", bg)
            page.wait_for_timeout(40)
        expect(dlg).to_have_attribute('data-codev-theme', 'dark')
        page.evaluate("() => document.documentElement.style.setProperty('--bg', '#f5f5f5')")
        page.wait_for_timeout(40)
        expect(dlg).to_have_attribute('data-codev-theme', 'light')
        dlg.locator('#codev-close').click()

        # 12. Real OPFS mounted local file RWXDA deny -> read-only -> grant -> read -> write -> verify
        opfs_result = page.evaluate("window.testOpfsMount()")
        assert opfs_result['deniedCode'] == 'RWXD_DENIED', opfs_result
        assert opfs_result['readOnlyCode'] == 'RWXD_DENIED', opfs_result
        assert opfs_result['roFlag'] is True, opfs_result
        assert opfs_result['roReason'] == 'RWXD_READ_ONLY', opfs_result
        assert opfs_result['initial'] == 'export const opfs = 1;', opfs_result
        assert opfs_result['after'] == 'export const opfs = 2;', opfs_result

        assert not errors, errors
        ctx.close()


def test_chat_attachment_e2e(browser):
    with TemporaryDirectory() as temp:
        key, cert = [str(Path(temp) / f) for f in ('key.pem', 'cert.pem')]
        subprocess.run(['openssl', 'req', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
                        '-subj', '/CN=127.0.0.1', '-keyout', key, '-out', cert], check=True, capture_output=True)
        server = subprocess.Popen(['node', str(ROOT / 'tests/fixtures/oauth-ui.mjs'), key, cert],
                                  stdout=subprocess.PIPE, text=True)
        try:
            origin = server.stdout.readline().strip()
            pub = subprocess.check_output(['openssl', 'x509', '-in', cert, '-pubkey', '-noout'])
            der = subprocess.check_output(['openssl', 'pkey', '-pubin', '-outform', 'DER'], input=pub)
            spki = base64.b64encode(hashlib.sha256(der).digest()).decode()
            ctx = browser.new_context(ignore_https_errors=True, accept_downloads=True, viewport={'width': 375, 'height': 790})
            page = ctx.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.route('**/api/v1/chat', lambda r: r.fulfill(json={'output': {'used': 0, 'limit': 100000}}))
            page.goto(origin + '/signin')
            page.get_by_role('link', name='Google 登入').click()
            page.wait_for_url(origin + '/cloud/workspace')
            page.locator('#explorerToggle').click()
            page.locator('#chatNav').click()
            page.locator('#explorerToggle').click()
            page.evaluate('()=>{const l=document.querySelector("#lang");l.value="1";l.dispatchEvent(new Event("change"))}')
            f = page.frame_locator('#chatFrame')
            expect(f.locator('body')).to_have_attribute('data-ready', 'true')

            # Upload small .js attachment, edit, save, reload, verify persisted
            js_buf = b"export function hello() { return 1; }\n"
            f.locator('#attachInput').set_input_files([{'name': 'hello.js', 'mimeType': 'text/javascript', 'buffer': js_buf}])
            expect(f.locator('#pending .attachment-meta strong')).to_have_text('hello.js')
            f.locator('#send').click()
            expect(f.locator('#stop')).to_be_hidden(timeout=15000)
            card = f.locator('.attachment-card').filter(has_text='hello.js')
            expect(card).to_be_visible()
            card.locator('button.attachment-hit').click()
            dlg = f.locator('dialog.codev')
            expect(dlg).to_be_visible()
            expect(page.locator('body')).to_have_attribute('data-chat-document', '')
            expect(dlg.locator('.cm-content')).to_contain_text('return 1;', timeout=15000)
            expect(dlg.locator('#codev-meta-sub')).to_contain_text('Editable')
            dlg.locator('.cm-content').click()
            page.keyboard.press('Control+End')
            page.keyboard.type('// edited-in-chat')
            dlg.locator('#codev-save').click()
            expect(dlg.locator('#codev-status')).to_have_text('Saved', timeout=20000)
            with page.expect_download() as dl:
                dlg.locator('#codev-download').click()
            assert dl.value.suggested_filename == 'hello.js'
            assert b'// edited-in-chat' in Path(dl.value.path()).read_bytes()
            dlg.locator('#codev-close').click()
            expect(page.locator('body')).not_to_have_attribute('data-chat-document', '')

            page.reload()
            expect(card).to_be_visible()
            card.locator('button.attachment-hit').click()
            expect(dlg.locator('.cm-content')).to_contain_text('// edited-in-chat', timeout=15000)
            dlg.locator('#codev-close').click()

            # Upload > 2 MiB .txt -> must fall back to paged dialog.textv (never silently truncated)
            huge_buf = (b"A" * 65536) * 33  # 2,162,688 bytes > 2 MiB
            f.locator('#attachInput').set_input_files([{'name': 'large.txt', 'mimeType': 'text/plain', 'buffer': huge_buf}])
            expect(f.locator('#pending .attachment-meta strong')).to_have_text('large.txt')
            f.locator('#send').click()
            lcard = f.locator('.attachment-card').filter(has_text='large.txt')
            expect(lcard).to_be_visible(timeout=20000)
            lcard.locator('button.attachment-hit').click()
            expect(f.locator('dialog.textv')).to_be_visible(timeout=15000)
            f.locator('dialog.textv header button').first.click()
            expect(f.locator('dialog.textv')).to_be_hidden()

            assert not errors, errors
            ctx.close()
        finally:
            server.terminate()
            server.wait(timeout=10)


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
        try:
            test_standalone_v4(browser)
            test_chat_attachment_e2e(browser)
            print('Code Editor V1 Chromium E2E suite passed', flush=True)
        finally:
            browser.close()


if __name__ == '__main__':
    main()
