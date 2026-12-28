"""Playwright Chromium E2E for global TOKEN/USD toggle, adaptive units, hybrid cards, CSV export, and /database DB02 sharding UI."""
import csv
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]


def sign_in_workspace(page, origin):
    page.goto(origin + '/signin')
    page.get_by_role('link', name='Google 登入').click()
    page.wait_for_url(origin + '/cloud/workspace')


def open_chat(page):
    page.locator('#explorerToggle').click()
    page.locator('#chatNav').click()
    page.locator('#explorerToggle').click()
    frame = page.frame_locator('#chatFrame')
    expect(frame.locator('body')).to_have_attribute('data-ready', 'true', timeout=15000)
    return frame


def seed_hybrid_usage(page):
    """Seed one priced gpt-4o room + one unpriced custom room + one archived run with hybrid metering."""
    page.evaluate("""async () => {
      const a = (await fetch('/api/v1/auth/session', {method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'}).then(r=>r.json())).output;
      const actor = JSON.stringify([a.kind||'google', a.id]);
      const {openChatStore} = await import('/assets/chat/storage.mjs');
      const {meterUsageRecord, serializeMetering} = await import('/assets/core/metering-engine.mjs');
      const {normalizeConfig} = await import('/assets/core/ai-profile.mjs');
      const ratesResp = await fetch('/api/v1/chat', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({op:'rates', actorId:a.id})});
      const rateTable = (await ratesResp.json()).output;
      const s = await openChatStore(actor);
      const priced = serializeMetering(meterUsageRecord({
        provider:'openai', modelId:'gpt-4o',
        usage:{input_tokens:1000, output_tokens:200, cached_tokens:400},
        requestedAt:'2026-12-28T06:00:00.000Z', rateTable
      }));
      const unpriced = serializeMetering(meterUsageRecord({
        provider:'custom', modelId:'unlisted-local-x',
        usage:{input_tokens:1000, output_tokens:280, cached_tokens:320},
        requestedAt:'2026-12-27T06:00:00.000Z', rateTable
      }));
      const t1 = '2026-12-28T06:00:00.000Z', t2 = '2026-12-27T06:00:00.000Z';
      const r1Id = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
      const run1 = {
        id: '11111111-1111-4111-8111-000000000001', chat: r1Id, state: 1, outcome: 'COMPLETE',
        tokens: 2480, rows: [], usageRounds: [1,2], snapshot: {modelId:'gpt-4o', profileLevel:'L3'},
        metering: {
          attoSum: '45600000000000', hasPriced: true, unpricedTokens: '1280', rawTokens: '2480', pricingStatus: 'PARTIAL'
        }
      };
      const lease = await s.claim(r1Id, {create: true});
      if (!lease) throw Error('Failed to claim seed room');
      try {
        await s.save({
          id: r1Id, customName: 'Hybrid Metering Room', time: t1, draft: '', pending: [], favoriteFiles: [],
          bound: normalizeConfig({model:'web', modelId:'gpt-4o', profileLevel:'L3', revision:1}),
          messages: [
            {role:'user', format:'md', text:'Hi', files:[], time:t1, favorite:false, modelTaskId:run1.id},
            {role:'assistant', format:'md', text:'Hello world', files:[], time:t1, favorite:false, runId:run1.id}
          ],
          usage: [
            [t1, 'gpt-4o', 1000, 200, 400, priced],
            [t2, 'unlisted-local-x', 1000, 280, 320, unpriced],
          ],
          run: run1, archivedRuns: []
        });
      } finally {
        s.release(r1Id);
        s.close();
      }
    }""")


def test_chat_metering_ui(browser, origin):
    ctx = browser.new_context(ignore_https_errors=True, viewport={'width': 375, 'height': 740}, reduced_motion='reduce')
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    sign_in_workspace(page, origin)
    seed_hybrid_usage(page)
    frame = open_chat(page)

    # Open Usage modal via composer menu
    def open_usage():
        frame.locator('#plus').click()
        if not frame.locator('#tools button').filter(has_text='Usage').count() and not frame.locator('#tools button').filter(has_text='用量').count():
            frame.locator('#tools button').filter(has_text='Agent').click()
        btn = frame.locator('#tools button').filter(has_text='用量')
        if not btn.count():
            btn = frame.locator('#tools button').filter(has_text='Usage')
        btn.click()
        expect(frame.locator('#usage')).to_be_visible()

    open_usage()
    # Verify header: title + segmented pill toggle [Token | USD] + close button
    toggle = frame.locator('#meteringUnitToggle')
    expect(toggle).to_be_visible()
    tok_btn = toggle.locator('button[data-unit="TOKEN"]')
    usd_btn = toggle.locator('button[data-unit="USD"]')
    expect(tok_btn).to_have_attribute('aria-pressed', 'true')
    expect(usd_btn).to_have_attribute('aria-pressed', 'false')

    # Measure dialog & 2x2 card sizes in TOKEN mode
    tok_metrics = frame.locator('#usage').evaluate("""d => {
      const dr = d.getBoundingClientRect();
      const cards = [...d.querySelectorAll('#stats > div')].map(c => {
        const r = c.getBoundingClientRect();
        return {w: Math.round(r.width), h: Math.round(r.height)};
      });
      return {dw: Math.round(dr.width), dh: Math.round(dr.height), cards};
    }""")
    assert len(tok_metrics['cards']) == 4
    assert len({c['h'] for c in tok_metrics['cards']}) == 1, tok_metrics

    # Switch to USD mode: dialog & card dimensions must remain identical!
    usd_btn.click()
    expect(usd_btn).to_have_attribute('aria-pressed', 'true')
    # Wait for stats to render USD hybrid cards
    expect(frame.locator('#stats .meter-line-primary').first).to_be_visible(timeout=10000)
    usd_metrics = frame.locator('#usage').evaluate("""d => {
      const dr = d.getBoundingClientRect();
      const cards = [...d.querySelectorAll('#stats > div')].map(c => {
        const r = c.getBoundingClientRect();
        return {w: Math.round(r.width), h: Math.round(r.height)};
      });
      const lines = [...d.querySelectorAll('#stats strong')].map(s => s.querySelectorAll('.meter-line-primary,.meter-line-secondary').length);
      return {dw: Math.round(dr.width), dh: Math.round(dr.height), cards, lines};
    }""")
    assert usd_metrics['dw'] == tok_metrics['dw'] and usd_metrics['dh'] == tok_metrics['dh'], (tok_metrics, usd_metrics)
    assert usd_metrics['cards'] == tok_metrics['cards'], (tok_metrics, usd_metrics)
    # Input (0), Output (1), Cached (2), Total (3) are all hybrid (priced + unpriced) -> fixed 2 lines!
    assert usd_metrics['lines'] == [2, 2, 2, 2], usd_metrics
    assert 'USD' in frame.locator('#stats .meter-line-primary').nth(0).inner_text()
    assert frame.locator('#stats .meter-line-secondary').nth(0).inner_text().startswith('+')

    # Date filter to 2026-12-28 (only priced gpt-4o) -> pure USD = 1 line per card!
    frame.locator('#rangeStart').fill('2026-12-28')
    frame.locator('#rangeEnd').fill('2026-12-28')
    expect(frame.locator('#rangeStatus')).to_contain_text('1')
    pure_lines = frame.locator('#stats strong').evaluate_all("els => els.map(s => s.querySelectorAll('.meter-line-primary,.meter-line-secondary').length)")
    assert pure_lines == [1, 1, 1, 1], pure_lines

    # Verify full-precision CSV export keeps USD/status/revision/unmetered columns
    frame.locator('#rangeReset').click()
    with page.expect_download() as dl:
        frame.locator('#billDownload').click()
    with dl.value.path().open(encoding='utf-8-sig', newline='') as f:
        rows = list(csv.DictReader(f))
    assert len(rows) == 2, rows
    assert 'Metering Status' in rows[0] and 'Total USD' in rows[0] and 'Unmetered Token' in rows[0], rows[0]
    statuses = {r['Model']: r['Metering Status'] for r in rows}
    assert statuses['gpt-4o'] == 'PRICED' and statuses['unlisted-local-x'] == 'UNPRICED', statuses

    # Close Usage modal, reload, verify USD selection persisted across reload!
    frame.locator('#usage [data-close=usage]').click()
    page.reload()
    page.evaluate("""() => { const b = document.querySelector('#chatNav'); if (b) b.click(); }""")
    frame = page.frame_locator('#chatFrame')
    expect(frame.locator('body')).to_have_attribute('data-ready', 'true', timeout=15000)

    # Check single-line run badge in USD mode at 375px & 1280px (never >1 line, has full-value title)
    for width in (375, 1280):
        page.set_viewport_size({'width': width, 'height': 740})
        badge = frame.locator('.runhead small').first
        expect(badge).to_be_visible()
        info = badge.evaluate("""el => {
          const r = el.getBoundingClientRect();
          return {text: el.textContent, title: el.title, h: r.height, lines: el.querySelectorAll('.meter-line-secondary').length};
        }""")
        assert info['lines'] == 0, info
        assert info['h'] <= 28, info
        assert 'USD' in info['title'] and 'Token' in info['title'], info

    # 6 locales & palettes: zero horizontal overflow in Usage modal under USD mode
    open_usage()
    expect(frame.locator('#meteringUnitToggle button[data-unit="USD"]')).to_have_attribute('aria-pressed', 'true')
    for lang in range(6):
        page.evaluate("l => { const s = document.querySelector('#lang'); s.value = String(l); s.dispatchEvent(new Event('change')); }", lang)
        assert frame.locator('#usage').evaluate("d => d.scrollWidth <= d.clientWidth + 1"), lang
    for color in ('#141414', '#f5f5f5', '#d9e7ee', '#100719'):
        page.evaluate("c => { const bg = document.querySelector('#bg'); bg.value = c; bg.dispatchEvent(new Event('input')); }", color)
        expect(frame.locator('#meteringUnitToggle')).to_be_visible()
    page.evaluate("() => { const s = document.querySelector('#lang'); s.value = '0'; s.dispatchEvent(new Event('change')); }")
    frame.locator('#usage [data-close=usage]').click()

    # Quota dialog (#config) stays strictly Token-only even when USD mode is active!
    if frame.locator('#plus').get_attribute('aria-expanded') != 'true':
        frame.locator('#plus').click()
    if not frame.locator('#tools button').filter(has_text='模型配置').count():
        frame.locator('#tools button').filter(has_text='Agent').click()
    frame.locator('#tools button').filter(has_text='模型配置').click()
    expect(frame.locator('#config')).to_be_visible()
    quota_text = frame.locator('#quota').inner_text()
    assert 'USD' not in quota_text, quota_text
    frame.locator('#config [data-close=config]').first.click()

    assert not errors, errors
    ctx.close()


def test_database_sharding_ui(browser, origin):
    ctx = browser.new_context(ignore_https_errors=True, viewport={'width': 1280, 'height': 800}, reduced_motion='reduce')
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(origin + '/database')
    page.locator('#databasePassword').fill('fixture-database-admin-password')
    page.locator('#databaseLoginSubmit').click()
    expect(page.locator('#databaseLogin')).to_be_hidden()

    page.locator('#explorerToggle').click()
    page.locator('#databaseManagementNav').click()
    page.locator('#explorerToggle').click()
    mgmt = page.locator('#databaseWorkspace')
    expect(mgmt).to_be_visible()

    # DB02 State tab: nodes, virtual shards, epochs, active migration progress
    mgmt.locator('.db-tabs button').nth(2).click()
    expect(mgmt).to_contain_text('DB02-01', timeout=10000)
    expect(mgmt).to_contain_text('DB02-02')
    expect(mgmt).to_contain_text('SYNC')
    expect(mgmt.locator('.db-shard-scroll tbody tr')).to_have_count(4)
    expect(mgmt.locator('.db-migration-row')).to_have_count(1)

    # Scheduling tab: shard distribution table
    mgmt.locator('.db-tabs button').nth(1).click()
    expect(mgmt).to_contain_text('DB02-01')
    expect(mgmt).to_contain_text('DB02-02')

    # Charts tab: sharding module
    mgmt.locator('.db-tabs button').last.click()
    mgmt.locator('select[data-db-focus=module]').select_option('sharding')
    expect(mgmt.locator('.db-chart>svg')).to_be_visible(timeout=10000)
    mgmt.locator('select[data-db-focus=metric]').select_option('syncLag')
    expect(mgmt.locator('.db-chart>svg')).to_be_visible(timeout=10000)

    assert not errors, errors
    ctx.close()


def main():
    with TemporaryDirectory() as tmp, sync_playwright() as p:
        key, cert = [str(Path(tmp) / x) for x in ('key.pem', 'cert.pem')]
        subprocess.run(['openssl', 'req', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1', '-subj', '/CN=127.0.0.1', '-keyout', key, '-out', cert], check=True, capture_output=True)
        server = subprocess.Popen(['node', str(ROOT / 'tests/fixtures/oauth-ui.mjs'), key, cert, 'db02-sharding'], stdout=subprocess.PIPE, text=True)
        try:
            origin = server.stdout.readline().strip()
            browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            test_chat_metering_ui(browser, origin)
            test_database_sharding_ui(browser, origin)
            browser.close()
        finally:
            server.terminate()
            server.wait()


if __name__ == '__main__':
    main()
