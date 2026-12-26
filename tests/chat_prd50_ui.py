"""Playwright Chromium E2E test for Chat x AI PRD 50 (UI stability, /database catalogs, Extensions mAPIs)."""
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]

CHAT_FIXTURE = r"""(() => {
 const state = { release: false, streamRequests: 0, sentDeltas: 0 };
 window.prd50Fixture = state;
 const origFetch = window.fetch.bind(window);
 window.fetch = (input, init) => {
  if (typeof input !== 'string' || !input.endsWith('/api/v1/chat')) return origFetch(input, init);
  const body = JSON.parse(init.body);
  if (body.op === 'quota') {
   return Promise.resolve(Response.json({ output: { used: 0, limit: 100000, modelId: 'fixture-prd50', configured: true } }));
  }
  if (body.op !== 'stream') {
   return Promise.resolve(Response.json({ output: {} }));
  }
  state.streamRequests++;
  const enc = new TextEncoder();
  if (state.streamRequests <= 2) {
   const longText = ('Paragraph ' + state.streamRequests + ' ' + 'alpha beta gamma delta epsilon. '.repeat(26) + '\n\n').repeat(3);
   const payload =
    'data: ' + JSON.stringify({ choices: [{ delta: { content: longText } }] }) + '\n\n' +
    'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } }) + '\n\n' +
    'data: [DONE]\n\n';
   return Promise.resolve(new Response(payload, { headers: { 'content-type': 'text/event-stream' } }));
  }
  let timer;
  const stream = new ReadableStream({
   start(controller) {
    const send = obj => controller.enqueue(enc.encode('data: ' + JSON.stringify(obj) + '\n\n'));
    send({ choices: [{ delta: { content: 'Stream start: ' } }] });
    let count = 0;
    timer = setInterval(() => {
     if (!state.release) return;
     count++;
     state.sentDeltas++;
     send({ choices: [{ delta: { content: 'tok' + count + ' ' } }] });
     if (count >= 8) {
      send({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 } });
      controller.enqueue(enc.encode('data: [DONE]\n\n'));
      clearInterval(timer);
      controller.close();
     }
    }, 30);
    init.signal?.addEventListener('abort', () => { clearInterval(timer); try { controller.error(init.signal.reason); } catch {} }, { once: true });
   },
   cancel() { clearInterval(timer); }
  });
  return Promise.resolve(new Response(stream, { headers: { 'content-type': 'text/event-stream' } }));
 };
})();"""


def make_cert(tmp_dir):
    key, cert = str(Path(tmp_dir) / 'key.pem'), str(Path(tmp_dir) / 'cert.pem')
    subprocess.run(
        ['openssl', 'req', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
         '-subj', '/CN=127.0.0.1', '-keyout', key, '-out', cert],
        check=True, capture_output=True,
    )
    return key, cert


def test_chat_and_extensions(p, key, cert):
    server = subprocess.Popen(
        ['node', str(ROOT / 'tests/fixtures/oauth-ui.mjs'), key, cert],
        stdout=subprocess.PIPE, text=True,
    )
    try:
        origin = server.stdout.readline().strip()
        browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
        ctx = browser.new_context(ignore_https_errors=True, viewport={'width': 1280, 'height': 600})
        ctx.add_init_script(CHAT_FIXTURE)
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))

        page.goto(origin + '/signin')
        page.get_by_role('link', name='Google 登入').click()
        page.wait_for_url(origin + '/cloud/workspace')

        # 1. Check Extensions API Catalog has upgraded chat.message.read@1.1.0 + ai.task.submit/events.
        page.locator('#explorerToggle').click()
        page.locator('#extensionToggle').click()
        page.locator('#extApiNav').click()
        expect(page.locator('#extApiPanel')).to_be_visible()
        expect(page.locator('#extApiList .ext-entry').first).to_be_visible()
        page.locator('#extApiSearch').fill('chat.message.read')
        expect(page.locator('#extApiList .ext-entry').first).to_contain_text('chat.message.read')
        expect(page.locator('#extApiList .ext-entry').first).to_contain_text('1.1.0')
        page.locator('#extApiSearch').fill('ai.task.submit')
        expect(page.locator('#extApiList .ext-entry').first).to_contain_text('ai.task.submit')
        page.locator('#extApiSearch').fill('ai.task.events')
        expect(page.locator('#extApiList .ext-entry').first).to_contain_text('ai.task.events')

        # 2. Switch to Chat workspace and seed two long real conversations turns before streaming.
        page.locator('#chatNav').click()
        page.locator('#explorerToggle').click()
        f = page.frame_locator('#chatFrame')
        expect(f.locator('body')).to_have_attribute('data-ready', 'true')
        chat_frame = [fr for fr in page.frames if '/assets/chat/panel.html' in fr.url][0]

        for idx in (1, 2):
            f.locator('#msg').fill(f'seed message {idx}')
            f.locator('#send').click()
            page.wait_for_function(f"() => window.prd50Fixture.streamRequests === {idx}")
            page.wait_for_timeout(150)

        # Start 3rd controlled stream (held mid-flight).
        f.locator('#msg').fill('trigger stream')
        f.locator('#send').click()
        page.wait_for_function("() => window.prd50Fixture.streamRequests === 3")

        # Scroll to mid-history, open a <details> inside the first message row, focus #msg with draft & caret.
        before = chat_frame.evaluate("""() => {
          const w = document.getElementById('workspace');
          const firstRow = w.querySelector('.msgrow');
          const det = document.createElement('details');
          det.className = 'prd50-det';
          det.innerHTML = '<summary>Tool</summary><p>Detail</p>';
          det.open = true;
          firstRow?.querySelector('.markdown')?.appendChild(det);
          w.scrollTop = Math.min(200, Math.max(0, Math.floor((w.scrollHeight - w.clientHeight) / 2)));
          const m = document.getElementById('msg');
          m.value = 'Unsent draft text here';
          m.focus();
          m.setSelectionRange(7, 12);
          window.__rowRef = firstRow;
          return { scrollTop: w.scrollTop, scrollHeight: w.scrollHeight, clientHeight: w.clientHeight, value: m.value, start: m.selectionStart, end: m.selectionEnd };
        }""")
        assert before['scrollTop'] >= 80, f"Expected scrollable chat history, got {before}"

        # 30 rapid palette-only updates: zero DOM row rebuild, zero scroll drift, details & caret preserved.
        palette_check = chat_frame.evaluate("""() => {
          const curLang = document.documentElement.lang.startsWith('zh') ? 'zh' : document.documentElement.lang.split('-')[0];
          const palettes = [
            { bg: '#111827', fg: '#f9fafb', panel: '#1f2937', hover: '#374151', selected: '#4b5563', 'control-border': '#4b5563' },
            { bg: '#ffffff', fg: '#111827', panel: '#f3f4f6', hover: '#e5e7eb', selected: '#d1d5db', 'control-border': '#cbd5e1' },
          ];
          for (let i = 0; i < 30; i++) window.clusterChatTheme(curLang, palettes[i % 2]);
          const w = document.getElementById('workspace');
          const m = document.getElementById('msg');
          return {
            sameNode: w.querySelector('.msgrow') === window.__rowRef,
            scrollTop: w.scrollTop,
            value: m.value,
            start: m.selectionStart,
            end: m.selectionEnd,
            detOpen: w.querySelector('.prd50-det')?.open,
          };
        }""")
        assert palette_check['sameNode'] is True, f"Palette-only switch rebuilt DOM row: {palette_check}"
        assert abs(palette_check['scrollTop'] - before['scrollTop']) <= 2, palette_check
        assert palette_check['value'] == 'Unsent draft text here'
        assert palette_check['start'] == 7 and palette_check['end'] == 12
        assert palette_check['detOpen'] is True

        # Release stream and cycle all 6 locales while stream is painting.
        page.evaluate("() => { window.prd50Fixture.release = true; }")
        locale_check = chat_frame.evaluate("""() => {
          const locales = ['en', 'fr', 'ja', 'es', 'hi', 'zh'];
          for (const lc of locales) window.clusterChatTheme(lc, { bg: '#0f172a', fg: '#f8fafc', panel: '#1e293b' });
          const w = document.getElementById('workspace');
          const m = document.getElementById('msg');
          return {
            lang: document.documentElement.lang,
            value: m.value,
            start: m.selectionStart,
            end: m.selectionEnd,
            scrollTop: w.scrollTop,
            sameNode: w.querySelector('.msgrow') === window.__rowRef,
          };
        }""")
        assert locale_check['lang'] == 'zh-Hant', locale_check
        assert locale_check['sameNode'] is True, locale_check
        assert locale_check['value'] == 'Unsent draft text here', locale_check
        assert locale_check['start'] == 7 and locale_check['end'] == 12, locale_check
        assert abs(locale_check['scrollTop'] - before['scrollTop']) <= 10, locale_check

        page.wait_for_function("() => window.prd50Fixture.sentDeltas >= 8", timeout=5000)
        assert page.evaluate("() => window.prd50Fixture.streamRequests") == 3
        assert not errors, f"Page errors: {errors}"
        browser.close()
    finally:
        server.terminate()
        server.wait(timeout=5)


def test_database_chat_ai_catalogs(p, key, cert):
    server = subprocess.Popen(
        ['node', str(ROOT / 'tests/fixtures/oauth-ui.mjs'), key, cert, 'database-chat-ai'],
        stdout=subprocess.PIPE, text=True,
    )
    try:
        origin = server.stdout.readline().strip()
        browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
        ctx = browser.new_context(ignore_https_errors=True, viewport={'width': 1280, 'height': 800})
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))

        page.goto(origin + '/database')
        page.locator('#databasePassword').fill('fixture-database-admin-password')
        page.locator('#databaseLoginSubmit').click()
        expect(page.locator('#databaseLogin')).to_be_hidden()

        page.locator('#explorerToggle').click()
        page.locator('#providerNav').click()
        provider = page.locator('#providerWorkspace')
        expect(provider).to_be_visible()
        expect(provider).to_contain_text('OpenAI')
        expect(provider).to_contain_text('Cloudflare')
        expect(provider).to_contain_text('Google Cloud Run')
        # Ensure Database module's Neon provider is not duplicated here.
        assert provider.locator('.catalog-item', has_text='neon').count() == 0

        page.locator('#parameterNav').click()
        params = page.locator('#parameterWorkspace')
        expect(params).to_be_visible()
        expect(params).to_contain_text('單一帳號同時任務上限')
        expect(params).to_contain_text('OpenAI 金鑰參照（受保護）')
        expect(params).to_contain_text('受保護')
        expect(params).not_to_contain_text('configured')
        expect(params).not_to_contain_text('unconfigured')
        assert not errors, f"Database admin page errors: {errors}"
        browser.close()
    finally:
        server.terminate()
        server.wait(timeout=5)


def main():
    with TemporaryDirectory() as tmp, sync_playwright() as p:
        key, cert = make_cert(tmp)
        test_chat_and_extensions(p, key, cert)
        test_database_chat_ai_catalogs(p, key, cert)
    print('chat_prd50_ui: ALL CHECKS PASSED')


if __name__ == '__main__':
    main()
