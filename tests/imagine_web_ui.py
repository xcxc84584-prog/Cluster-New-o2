"""Real Chromium E2E test for Imagine x Web Plugin V1.2 (PRD-09, 13, 26-30, 37, 38).

Exercises Worker static asset delivery, direct single-image publication into Chat,
existing Image Viewer reuse, unified IMAGINE/WEB activity rows without [object Object],
and encrypted IndexedDB persistence across reload.
"""
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]


def main():
    with TemporaryDirectory() as tmp, sync_playwright() as p:
        paths = [str(Path(tmp) / name) for name in ('key.pem', 'cert.pem')]
        subprocess.run(
            ['openssl', 'req', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
             '-subj', '/CN=127.0.0.1', '-keyout', paths[0], '-out', paths[1]],
            check=True, capture_output=True,
        )
        server = subprocess.Popen(
            ['node', str(ROOT / 'tests/fixtures/oauth-ui.mjs'), *paths],
            stdout=subprocess.PIPE, text=True,
        )
        try:
            origin = server.stdout.readline().strip()
            assert origin
            pub = subprocess.check_output(['openssl', 'x509', '-in', paths[1], '-pubkey', '-noout'])
            der = subprocess.check_output(['openssl', 'pkey', '-pubin', '-outform', 'DER'], input=pub)
            spki = base64.b64encode(hashlib.sha256(der).digest()).decode()
            browser = p.chromium.launch(
                executable_path=os.environ.get('CHROMIUM_EXECUTABLE'),
                args=['--ignore-certificate-errors-spki-list=' + spki],
            )
            context = browser.new_context(
                ignore_https_errors=True, accept_downloads=True,
                viewport={'width': 375, 'height': 790},
            )
            page = context.new_page()
            errors = []
            failures = []
            diagnostics = []
            image_requests = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('requestfailed', lambda r: diagnostics.append(f'{r.failure} {r.url}') if r.failure != 'net::ERR_ABORTED' else None)
            page.on('response', lambda r: diagnostics.append(f'{r.status} {r.url}') if r.status >= 400 and not (r.status == 401 and r.url.endswith('/api/v1/auth/session')) else None)

            def model(route):
                try:
                    b = route.request.post_data_json
                    if b['op'] == 'verify':
                        route.fulfill(json={'output': {'modelId': 'gpt-6-luna'}})
                        return
                    if b['op'] == 'image_generate':
                        image_requests.append(b)
                        assert b['key'] == 'fixture-imagine-own-key', b.get('model')
                        assert b['model'] == 'luna' and b['imageModel'] == 'gpt-image-2.6-flare'
                        assert b['prompt'] == '嘗試生成一張星空圖片'
                        assert b['provider'] == 'openai'
                        route.fulfill(json={'output': {'images': [{'mime': 'image/png', 'sha256': hashlib.sha256(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aMkAAAAASUVORK5CYII=')).hexdigest(), 'base64': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aMkAAAAASUVORK5CYII='}], 'usage': {'tokens': 123}}})
                        return
                    if b['op'] != 'stream':
                        route.fulfill(json={'output': {'used': 0, 'limit': 100000}})
                        return
                    last_user = max(i for i, x in enumerate(b['messages']) if x['role'] == 'user')
                    tool_vals = [json.loads(x['content']) for x in b['messages'][last_user + 1:] if x['role'] == 'tool']
                    assert b.get('plugins') == {'imagine': True, 'web': True}, b.get('plugins')
                    step = len(tool_vals)
                    absent = b['messages'][last_user]['content'] == 'Search without provider.'
                    if b['messages'][last_user]['content'] == '嘗試生成一張星空圖片':
                        if step:
                            assert tool_vals[-1]['status'] == 'SUCCESS', tool_vals
                            assert tool_vals[-1]['usage']['tokens'] == 123
                            delta, finish = {'content': 'Generated via ModelServer.'}, 'stop'
                        else:
                            delta, finish = {'tool_calls': [{'index': 0, 'id': 'model-server-image-call', 'function': {
                                'name': 'imagine_cli', 'arguments': json.dumps({'command': 'imagine generate --prompt "嘗試生成一張星空圖片"', 'payload': None})}}]}, 'tool_calls'
                    elif absent:
                        for tv in tool_vals:
                            assert tv['error']['code'] == 'WEB_SEARCH_PROVIDER_UNAVAILABLE', tv
                            assert tv['error']['retryable'] is False
                        if step == 2:
                            assert tool_vals[-1]['retry_suppressed'] is True
                            delta = {'content': 'Search provider is not configured.'}
                            finish = 'stop'
                        else:
                            delta = {'tool_calls': [{'index': 0, 'id': 'absent-'+str(step), 'function': {
                                'name': 'wps' if step == 0 else 'web_cli',
                                'arguments': json.dumps({'command': 'web search --query "sky"', **({'payload': None} if step else {})}),
                            }}]}
                            finish = 'tool_calls'
                    else:
                        for tv in tool_vals:
                            assert tv['status'] == 'SUCCESS', tv
                            assert 'data:image/' not in json.dumps(tv), 'Base64 must not leak into tool result JSON'
                        if step == 0:
                            name, command = 'wps', 'wps direct command list'
                        elif step == 1:
                            assert any(c['command'] == 'web search' for c in tool_vals[0]['result']['commands'])
                            name, command = 'imagine_cli', 'imagine generate --prompt "blue sky"'
                        elif step == 2:
                            name, command = 'wps', 'web search --query "cluster"'
                        elif step == 3:
                            name, command = 'wps', 'imagine inspect --source-ref '+tool_vals[1]['result_ref']
                        elif step == 4:
                            name, command = 'web_cli', 'web model_server list'
                        else:
                            name = None
                        if name:
                            delta = {'tool_calls': [{'index': 0, 'id': 'iw-'+str(step), 'function': {
                                'name': name,
                                'arguments': json.dumps({'command': command, **({'payload': None} if name != 'wps' else {})}),
                            }}]}
                            finish = 'tool_calls'
                        else:
                            delta = {'content': 'Generated image and searched web.'}
                            finish = 'stop'
                    data = {'choices': [{'delta': delta, 'finish_reason': finish}]}
                    route.fulfill(content_type='text/event-stream', body='data: ' + json.dumps(data) + '\n\ndata: [DONE]\n\n')
                except Exception as e:
                    failures.append(repr(e))
                    route.fulfill(status=500, json={'error': {'code': 'FIXTURE_FAILED'}})

            page.route('**/api/v1/chat', model)
            page.goto(origin + '/signin')
            page.get_by_role('link', name='Google 登入').click()
            page.wait_for_url(origin + '/cloud/workspace')
            page.locator('#explorerToggle').click()
            page.locator('#chatNav').click()
            page.locator('#explorerToggle').click()
            page.evaluate('()=>{const l=document.querySelector("#lang");l.value="1";l.dispatchEvent(new Event("change"))}')
            f = page.frame_locator('#chatFrame')
            expect(f.locator('body')).to_have_attribute('data-ready', 'true')

            # PRD-37: Verify all plugin modules load with HTTP 200 inside #chatFrame
            statuses = f.locator('body').evaluate("""async () => {
              const paths = [
                '/assets/plugin-core/registry.mjs',
                '/assets/imagine/adapter.mjs',
                '/assets/web/engine.mjs',
                '/assets/chat/plugin-host.mjs',
              ];
              const out = {};
              for (const p of paths) {
                const res = await fetch(p);
                out[p] = res.status;
              }
              return out;
            }""")
            assert all(v == 200 for v in statuses.values()), statuses

            # Inject deterministic mock providers in #chatFrame's realm
            f.locator('body').evaluate("""el => {
              const win = el.ownerDocument.defaultView;
              win.clusterPluginProviders = {
                imagine: {
                  generate: async ({count = 1}) => {
                    const c = win.document.createElement('canvas');
                    c.width = 64; c.height = 48;
                    const ctx = c.getContext('2d');
                    ctx.fillStyle = '#38bdf8';
                    ctx.fillRect(0, 0, 64, 48);
                    const blob = await new Promise(resolve => c.toBlob(resolve, 'image/png'));
                    const bytes = new win.Uint8Array(await blob.arrayBuffer());
                    return {images: Array.from({length: count}, (_, i) => ({bytes, name: `sky-${i}.png`})), usage: {tokens: 12}};
                  },
                },
                search: async () => ({
                  provider: 'mock-search',
                  results: [
                    {title: 'Cluster Docs', url: 'https://example.com/docs', snippet: 'Cluster guide'},
                    {title: 'Cluster API', url: 'https://example.com/api', snippet: 'API overview'},
                  ],
                }),
              };
            }""")

            f.locator('#msg').fill('Generate sky image and search cluster.')
            f.locator('#send').click()
            expect(f.get_by_text('Generated image and searched web.', exact=True)).to_be_visible(timeout=25000)
            assert not failures, failures

            # PRD-13: Single generated PNG renders directly in assistant message
            img_tile = f.locator('.msgrow:not(.self) .attachment-image')
            expect(img_tile).to_have_count(1, timeout=10000)
            img_tile.click()

            # PRD-09: Reuses existing Image Viewer dialog
            viewer = f.locator('dialog.civ[open]')
            expect(viewer).to_be_visible()
            expect(viewer.locator('.civ-image img[data-ready]')).to_be_visible(timeout=10000)
            viewer.locator('[data-civ="close"]').click()
            expect(viewer).to_be_hidden()

            # PRD-26..30: Unified activity rows show IMAGINE and WEB cleanly without [object Object]
            f.locator('.runhead').click()
            run_text = f.locator('.runrows').inner_text()
            assert 'IMAGINE ·' in run_text, run_text
            assert 'WEB ·' in run_text, run_text
            assert '[object Object]' not in run_text, run_text

            # The same real Chat entry must report absent provider rather than
            # INVALID_TOOL_ARGUMENT. A repeated alias is suppressed.
            f.locator('body').evaluate("(el)=>{el.ownerDocument.defaultView.clusterPluginProviders.search=null}")
            f.locator('#msg').fill('Search without provider.')
            f.locator('#send').click()
            expect(f.get_by_text('Search provider is not configured.', exact=True)).to_be_visible(timeout=25000)
            assert not failures, failures

            # Production-like path: remove injected Imagine provider, bind the
            # existing user key, and verify the normal Chat UI calls Worker.
            f.locator('body').evaluate("(el)=>{delete el.ownerDocument.defaultView.clusterPluginProviders.imagine}")
            if f.locator('#plus').get_attribute('aria-expanded') == 'true':
                f.locator('#plus').click()
            f.locator('#plus').click()
            f.locator('#tools button').filter(has_text='Agent').click()
            f.locator('#tools button').filter(has_text='Model setup').click()
            f.locator('#modelPickerToggle').click()
            f.locator('#modelOptions [data-mode="luna"]').click()
            f.locator('#key').fill('fixture-imagine-own-key')
            f.locator('#bind').click()
            expect(f.locator('#status')).to_contain_text('Verified')
            f.locator('#config [data-close=config]').first.click()
            f.locator('#msg').fill('嘗試生成一張星空圖片')
            f.locator('#send').click()
            expect(f.get_by_text('Generated via ModelServer.', exact=True)).to_be_visible(timeout=25000)
            assert len(image_requests) == 1
            expect(f.locator('.msgrow:not(.self) .attachment-image')).to_have_count(2)
            assert not failures, failures
            # Persistence across reload via encrypted IndexedDB
            page.reload()
            f = page.frame_locator('#chatFrame')
            expect(f.locator('body')).to_have_attribute('data-ready', 'true')
            img_tile = f.locator('.msgrow:not(.self) .attachment-image')
            expect(img_tile).to_have_count(2, timeout=10000)
            img_tile.last.click()
            viewer = f.locator('dialog.civ[open]')
            expect(viewer.locator('.civ-image img[data-ready]')).to_be_visible(timeout=10000)
            viewer.locator('[data-civ="close"]').click()

            assert not errors, errors
            assert not diagnostics, diagnostics
            browser.close()
            print('Imagine x Web Chromium E2E: asset loading, direct single image, Image Viewer, activity UI, and reload persistence passed')
        finally:
            server.terminate()
            server.wait(timeout=10)


if __name__ == '__main__':
    main()
