"""Playwright Chromium verification for Explorer LPS integration, WPS/LPS independent scrolling,
flat ROOT management, isolated history, device pairing/lifecycle, 6 languages, palette contrast,
and responsive layout across mobile, tablet, and desktop."""
import json
import os
import re
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect
from explorer_navigation import expand_command_group

ROOT = Path(__file__).resolve().parents[1]


def assert_relay_device_row(dialog, context):
    """The actual permission modal must keep both enrollment controls visible on one row."""
    metrics = dialog.locator(".lps-relay-device-row").evaluate("""e=>{
        const row=e.getBoundingClientRect();
        const field=e.querySelector('select').getBoundingClientRect();
        const button=e.querySelector('button').getBoundingClientRect();
        const modal=e.closest('dialog');
        return {
            noOverflow:modal.scrollWidth<=modal.clientWidth+1&&e.scrollWidth<=e.clientWidth+1,
            singleRow:Math.abs(field.top-button.top)<=1&&Math.abs(field.bottom-button.bottom)<=1,
            fits:field.left>=row.left-1&&field.right<=button.left+1&&button.right<=row.right+1,
            readable:field.width>=70&&button.width>=70&&field.height>=36&&button.height>=36,
        };
    }""")
    assert all(metrics.values()), (context, metrics)


def main():
    with TemporaryDirectory() as temp, sync_playwright() as playwright:
        key, cert = [str(Path(temp) / name) for name in ("key.pem", "cert.pem")]
        subprocess.run(
            ["openssl", "req", "-newkey", "rsa:2048", "-nodes", "-x509", "-days", "1",
             "-subj", "/CN=127.0.0.1", "-keyout", key, "-out", cert],
            check=True, capture_output=True,
        )
        with subprocess.Popen(
            ["node", str(ROOT / "tests/fixtures/oauth-ui.mjs"), key, cert],
            stdout=subprocess.PIPE, text=True,
        ) as server:
            try:
                origin = server.stdout.readline().strip()
                assert origin.startswith("https://127.0.0.1:")
                browser = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE"))
                context = browser.new_context(
                    ignore_https_errors=True, accept_downloads=True,
                    viewport={"width": 1280, "height": 800}, reduced_motion="reduce",
                )
                page = context.new_page()
                errors = []
                page.on("pageerror", lambda err: errors.append(str(err)))

                # Sign in and verify Explorer sidebar entry directly below Web PowerShell.
                page.goto(origin + "/signin")
                page.get_by_role("link", name="Google 登入").click()
                page.wait_for_url(origin + "/cloud/workspace", timeout=8000)

                toggle = page.locator("#explorerToggle")
                toggle.click()
                nav_ids = page.locator("#sidebar nav .navitem").evaluate_all("es=>es.map(e=>e.id)")
                assert nav_ids == ["chatNav", "notesNav", "logNav", "permissionNav", "wpsNav", "lpsNav"], nav_ids
                expect(page.locator("#commandToggle")).to_have_attribute("aria-expanded", "false")
                expand_command_group(page)
                lps_nav = page.locator("#lpsNav")
                expect(lps_nav).to_be_visible()
                expect(lps_nav.locator(".nav-primary")).to_have_text("本地命令功能")
                expect(lps_nav.locator("small")).to_have_text("Local PowerShell")
                assert lps_nav.locator('svg path[d="M8 22h8"]').count() == 1
                wps_box = page.locator("#wpsNav").bounding_box()
                lps_box = lps_nav.bounding_box()
                assert lps_box["y"] >= wps_box["y"] + wps_box["height"] - 1

                # Get actor ID and seed 26 flat ROOT LPS commands + isolated LPS/WPS logs.
                session_out = page.evaluate("async()=> (await (await fetch('/api/v1/auth/session',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:'{}'})).json()).output")
                actor_id = session_out["id"]
                actor_key = json.dumps([session_out.get("kind") or "google", actor_id], separators=(",", ":"))
                page.evaluate("""([actorId, actorKey])=>{
                    const cmds = Array.from({length: 26}, (_, i) => ({
                        id: `root_cmd_${String(i+1).padStart(2,'0')}`,
                        name: `Root Command ${String(i+1).padStart(2,'0')}`,
                        description: i === 0 ? 'Alpha search keyword' : `Local command entry #${i+1}`,
                        permission: i % 3 === 0 ? 'AUTO' : i % 3 === 1 ? 'QUERY' : 'DENY',
                        inherited_from: 'wps file read',
                        ...(i===1?{executable:'node',fixed_args:['-v'],arg_schema:{}}:{}),
                        registered_at: new Date().toISOString(),
                        registered_by: actorKey,
                        revision: 1,
                    }));
                    localStorage.setItem('cluster-o2:lps-commands:' + actorKey, JSON.stringify({
                        schema: 1, revision: 1, commands: cmds,
                    }));
                    const log = globalThis.createUserLog(actorId);
                    log.addEvent({
                        plugin_id: 'lps', operation_id: 'lps-op-1', task_id: 'lps-task-1',
                        category: 'EC', event_type: 'LPS_TASK_END', status: 'SUCCESS', duration_ms: 42,
                        message: 'LPS command completed.',
                        attributes: { source_channel: 'LPS', command: 'root_cmd_01', device_id: 'dev-1', stdout: 'hello-lps' },
                    });
                    log.addEvent({
                        plugin_id: 'lps', operation_id: 'lps-op-2', task_id: 'lps-task-2',
                        category: 'EC', event_type: 'LPS_TASK_END', status: 'ERROR', error_code: 'LPS_EXECUTION_FAILED', duration_ms: 15,
                        message: 'LPS command ended with ERROR',
                        attributes: { source_channel: 'LPS', command: 'root_cmd_02', device_id: 'dev-1', stderr: 'boom' },
                    });
                    log.addEvent({
                        plugin_id: 'command-core', operation_id: 'wps-op-1', task_id: 'wps-task-1',
                        category: 'EC', event_type: 'WPS_TASK_END', status: 'SUCCESS', duration_ms: 10,
                        message: 'WPS command completed.',
                        attributes: { source: 'wps', command: 'wps file read' },
                    });
                }""", [actor_id, actor_key])

                # Open LPS, verify highlight and persistence across reload.
                lps_nav.click()
                expect(lps_nav).to_have_attribute("aria-current", "page")
                expect(page.locator("#lpsWorkspace")).to_be_visible()
                expect(page.locator("#lpsHost .lps-cmd-row")).to_have_count(26)
                page.reload()
                expect(page.locator("#lpsWorkspace")).to_be_visible()
                expect(page.locator("#lpsHost .lps-cmd-row")).to_have_count(26)
                assert page.evaluate("document.body.dataset.workspaceView") == "lps"

                # Collapse sidebar and confirm full width restored.
                expect(page.locator("#sidebar")).to_be_hidden() if page.evaluate("document.body.hasAttribute('data-sidebar-open')") is False else None
                if page.evaluate("document.body.hasAttribute('data-sidebar-open')"):
                    toggle.click()
                collapsed_w = page.locator("#lpsWorkspace").bounding_box()["width"]
                assert collapsed_w >= 1200, collapsed_w

                # Both selected and idle tabs have the blue decoration; mode
                # controls retain their original semantic color and background.
                mode=page.locator('#lpsHost .wps-mode').first
                before_mode=mode.evaluate("e=>[getComputedStyle(e).color,getComputedStyle(e).backgroundImage]")
                page.evaluate("ClusterStyle.apply('starlight',{persist:false})")
                expect(page.locator('#lpsHost .wps-tabs button[aria-pressed=true]')).to_have_css('background-image',re.compile(r'linear-gradient'))
                expect(page.locator('#lpsHost .wps-tabs button[aria-pressed=false]').first).to_have_css('background-image',re.compile(r'linear-gradient'))
                for selected,role in [('true','selected'),('false','control')]:
                    expect(page.locator(f'#lpsHost .wps-tabs button[aria-pressed={selected}]').first).to_have_css(
                        'background-color',page.evaluate(
                        "(role)=>getComputedStyle(document.documentElement).getPropertyValue('--tone-'+role).trim()",role))
                assert mode.evaluate("e=>[getComputedStyle(e).color,getComputedStyle(e).backgroundImage]")==before_mode
                page.evaluate("ClusterStyle.apply('none',{persist:false})")
                # Independent scroll container check on LPS Commands tab (desktop).
                lps_tabs = page.locator("#lpsHost .wps-tabs")
                lps_tools = page.locator('#lpsHost [data-id="normalTools"]')
                lps_frame = page.locator('#lpsHost [data-id="listFrame"]')
                t0 = lps_tabs.bounding_box()["y"]
                b0 = lps_tools.bounding_box()["y"]
                moved = lps_frame.evaluate("""e=>{
                    const max = e.scrollHeight - e.clientHeight;
                    e.scrollTop = Math.max(120, Math.min(max, 300));
                    return { max, top: e.scrollTop };
                }""")
                assert moved["max"] > 50 and moved["top"] > 40, moved
                assert abs(lps_tabs.bounding_box()["y"] - t0) <= 1
                assert abs(lps_tools.bounding_box()["y"] - b0) <= 1

                # Flat ROOT search & filter + independent permission modal + download JSON.
                page.locator('#lpsHost [data-id="search"]').fill("Alpha search")
                expect(page.locator("#lpsHost .lps-cmd-row")).to_have_count(1)
                page.locator('#lpsHost [data-id="search"]').fill("")
                expect(page.locator("#lpsHost .lps-cmd-row")).to_have_count(26)
                page.locator('#lpsHost .lps-cmd-row[data-command="root_cmd_01"] .wps-mode').click()
                perm_dialog = page.locator('#lpsHost [data-id="permDialog"]')
                expect(perm_dialog).to_be_visible()
                perm_dialog.get_by_role("button", name="DENY").click()
                perm_dialog.locator('[data-id="permSave"]').click()
                expect(page.locator('#lpsHost .lps-cmd-row[data-command="root_cmd_01"] .wps-mode')).to_have_text("DENY")
                # Confirm WPS rule store was NOT mutated.
                wps_policy = page.evaluate("""id => localStorage.getItem('cluster-o2:wps-policy:' + id)""", actor_key)
                assert wps_policy is None or '"root_cmd_01"' not in wps_policy

                # Download JSON command catalog.
                with page.expect_download() as dl_info:
                    page.locator('#lpsHost [data-id="download"]').click()
                dl = dl_info.value
                assert dl.suggested_filename == "lps-commands.json"
                exported = json.loads(Path(dl.path()).read_text(encoding="utf-8"))
                assert exported["type"] == "lps-command-registry" and len(exported["commands"]) == 26

                # Right-click multi-select bulk delete.
                page.locator('#lpsHost .lps-cmd-row[data-command="root_cmd_26"]').click(button="right")
                expect(page.locator('#lpsHost [data-id="selectionTools"]')).to_be_visible()
                page.locator('#lpsHost .lps-cmd-row[data-command="root_cmd_25"]').click()
                page.locator('#lpsHost [data-id="deleteSelected"]').click()
                page.locator('#lpsHost [data-id="deleteConfirm"]').click()
                expect(page.locator("#lpsHost .lps-cmd-row")).to_have_count(24)
                expect(page.locator('#lpsHost .lps-cmd-row[data-command="root_cmd_25"]')).to_have_count(0)
                expect(page.locator('#lpsHost .lps-cmd-row[data-command="root_cmd_26"]')).to_have_count(0)
                expect(page.locator('#lpsHost .lps-cmd-row[data-command="root_cmd_02"] .wps-mode')).to_have_text("QUERY")

                # History tab: isolated LPS logs only, search, filter, delete keeps WPS logs intact.
                page.locator('#lpsHost .wps-tabs button[data-tab="logs"]').click()
                expect(page.locator("#lpsHost .wps-record")).to_have_count(2)
                page.locator('#lpsHost [data-id="filter"]').select_option("ERROR")
                expect(page.locator("#lpsHost .wps-record")).to_have_count(1)
                page.locator('#lpsHost [data-id="filter"]').select_option("")
                page.locator("#lpsHost .wps-record summary").first.click()
                expect(page.locator("#lpsHost .wps-record pre").first).to_contain_text("lps-task")
                page.locator('#lpsHost [data-id="deleteHistory"]').click()
                page.locator('#lpsHost [data-id="deleteHistoryConfirm"]').click()
                expect(page.locator("#lpsHost .wps-record")).to_have_count(0)
                remaining_wps = page.evaluate("""id => globalThis.createUserLog(id).read().filter(e=>e.plugin_id==='command-core').length""", actor_id)
                assert remaining_wps == 1

                # Settings tab: MCP URL + no MCP scroll + single-row device head + two-step manual pairing.
                page.locator('#lpsHost .wps-tabs button[data-tab="settings"]').click()
                expect(page.locator('#lpsHost [data-id="mcpurl"]')).to_have_value(origin + "/mcp")
                assert page.locator('#lpsHost [data-id="deviceList"]').evaluate("e=>getComputedStyle(e).overflowY") == "auto"
                mcp_card = page.locator('#lpsHost .lps-card-mcp')
                assert mcp_card.evaluate("e=>getComputedStyle(e).overflowY!=='auto'&&e.scrollHeight<=e.clientHeight+1")
                mcp_top = mcp_card.bounding_box()["y"]

                page.locator('#lpsHost [data-id="bindDevice"]').click()
                pair_dlg = page.locator('#lpsHost [data-id="pairDialog"]')
                expect(pair_dlg).to_be_visible()
                expect(pair_dlg.locator('#lps-duration')).to_have_value("60")
                # Reject invalid custom duration (1441).
                pair_dlg.locator('#lps-duration').select_option("custom")
                pair_dlg.locator('#lps-custom-duration').fill("1441")
                pair_dlg.locator('[data-id="downloadCmd"]').click()
                expect(pair_dlg.locator('[data-id="pairStatus"]')).to_contain_text("LPS_INVALID_DURATION")
                # Valid custom duration 30 -> downloads verified CMD with bootstrap token only (NO bind token!).
                pair_dlg.locator('#lps-custom-duration').fill("30")
                with page.expect_download() as cmd_dl_info:
                    pair_dlg.locator('[data-id="downloadCmd"]').click()
                cmd_dl = cmd_dl_info.value
                assert cmd_dl.suggested_filename == "LPS-Setup-30min.cmd"
                cmd_text = Path(cmd_dl.path()).read_text(encoding="utf-8")
                manifest = context.request.get(origin + "/assets/lps/runtime-manifest.json").json()
                assert manifest["sha256"] in cmd_text
                assert "lps_bind_" not in cmd_text
                boot_line = [ln for ln in cmd_text.splitlines() if 'set "LPS_BOOTSTRAP_TOKEN=' in ln][0]
                bootstrap_token = boot_line.split('set "LPS_BOOTSTRAP_TOKEN=', 1)[1].rstrip('"')
                pid_line = [ln for ln in cmd_text.splitlines() if 'set "LPS_PAIRING_ID=' in ln][0]
                pairing_id = pid_line.split('set "LPS_PAIRING_ID=', 1)[1].rstrip('"')

                # Simulate Windows runtime registering via outbound HTTPS -> must appear as PENDING_BIND (NOT bound/online!).
                bind_token = "lps_bind_" + "a" * 48
                reg_resp = page.evaluate("""async ([pid, btok, bindTok]) => {
                    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(bindTok));
                    const hex = [...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join('');
                    const r = await fetch('/api/v1/lps/device/register', {
                        method: 'POST', headers: {'Content-Type':'application/json'},
                        body: JSON.stringify({pairing_id:pid, bootstrap_token:btok, bind_token_digest:hex, local_port:8765, name:'UI Test PC'}),
                    });
                    return {status:r.status, json:await r.json()};
                }""", [pairing_id, bootstrap_token, bind_token])
                assert reg_resp["status"] == 200 and reg_resp["json"]["output"]["status"] == "PENDING_BIND", reg_resp
                page.locator('#lpsHost [data-id="pairClose"]').click()
                page.locator('#lpsHost [data-id="refreshDevices"]').click()
                device_row = page.locator('#lpsHost .lps-device-row').first
                expect(device_row).to_be_visible()
                expect(device_row.locator(".lps-device-badge")).to_have_text("待綁定")

                # Open Complete Bind -> wrong port & wrong token fail clearly; valid pair binds to ONLINE.
                device_row.get_by_role("button", name="完成綁定").click()
                expect(pair_dlg).to_be_visible()
                pair_dlg.locator('#lps-pair-port').fill("8799")
                pair_dlg.locator('#lps-pair-token').fill(bind_token)
                pair_dlg.locator('[data-id="submitPair"]').click()
                expect(pair_dlg.locator('[data-id="pairStatus"]')).to_contain_text("LPS_PORT_MISMATCH")
                pair_dlg.locator('#lps-pair-port').fill("8765")
                pair_dlg.locator('#lps-pair-token').fill("lps_bind_" + "0" * 48)
                pair_dlg.locator('[data-id="submitPair"]').click()
                expect(pair_dlg.locator('[data-id="pairStatus"]')).to_contain_text("LPS_PAIRING_INVALID")
                pair_dlg.locator('#lps-pair-token').fill(bind_token)
                pair_dlg.locator('[data-id="submitPair"]').click()
                expect(pair_dlg).to_be_hidden()
                expect(device_row.locator(".lps-device-badge")).to_have_text("在線")
                assert abs(mcp_card.bounding_box()["y"] - mcp_top) <= 1

                # Existing permission dialog: owner reviews exact definition and
                # selects an already paired device before authorizing a command.
                # Hidden is earlier than the global modal guard's CLOSED state.
                # Wait for the real closing animation/gesture fence before navigation.
                expect(pair_dlg).to_have_attribute("data-modal-state", "CLOSED")
                commands_tab = page.locator('#lpsHost .wps-tabs button[data-tab="commands"]')
                commands_tab.click()
                expect(commands_tab).to_have_attribute("aria-selected", "true")
                expect(page.locator("#lpsHost .lps-cmd-row")).to_have_count(24)
                expect(page.locator('#lpsHost .lps-cmd-row[data-command="root_cmd_02"] .wps-mode')).to_have_text("QUERY")
                page.locator('#lpsHost .lps-cmd-row[data-command="root_cmd_02"] .wps-mode').click()
                expect(perm_dialog.locator('[data-id="relayDefinition"]')).to_contain_text('"executable": "node"')
                selector = perm_dialog.locator('[data-id="relayDevice"]')
                expect(selector.locator('option')).to_have_count(2)
                # A paired device's name plus UUID exceeds the mobile control's width.
                # Selection and authorization must remain side by side, even at 320px.
                expect(perm_dialog.locator('[data-id="relayEnroll"]')).to_be_disabled()
                for width in (320, 375, 768, 1280):
                    page.set_viewport_size({"width": width, "height": 800})
                    assert_relay_device_row(perm_dialog, ("placeholder", width))
                selector.select_option(index=1)
                expect(perm_dialog.locator('[data-id="relayEnroll"]')).to_be_enabled()
                for width in (320, 375, 768, 1280):
                    page.set_viewport_size({"width": width, "height": 800})
                    assert_relay_device_row(perm_dialog, ("selected device", width))
                device_id = selector.input_value()
                perm_dialog.locator('[data-id="relayEnroll"]').click()
                expect(perm_dialog).to_be_hidden()
                expect(perm_dialog).to_have_attribute("data-modal-state", "CLOSED")
                authority = page.evaluate("""async deviceId => (await (await fetch('/api/v1/lps',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({op:'authority.get',device_id:deviceId,command_id:'root_cmd_02'})})).json()).output""", device_id)
                assert authority["permission"] == "QUERY" and authority["revision"] == 1 and "definition_cipher" not in authority
                page.locator('#lpsHost .lps-cmd-row[data-command="root_cmd_02"] .wps-mode').click()
                perm_dialog.get_by_role("button", name="DENY").click()
                perm_dialog.locator('[data-id="permSave"]').click()
                expect(page.locator('#lpsHost .lps-cmd-row[data-command="root_cmd_02"] .wps-mode')).to_have_text("DENY")
                denied = page.evaluate("""async deviceId => (await (await fetch('/api/v1/lps',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({op:'authority.get',device_id:deviceId,command_id:'root_cmd_02'})})).json()).output""", device_id)
                assert denied["permission"] == "DENY" and denied["generation"] != authority["generation"]
                expect(perm_dialog).to_have_attribute("data-modal-state", "CLOSED")
                page.locator('#lpsHost .wps-tabs button[data-tab="settings"]').click()

                # Account-wide full authority: one explicitly selected paired PC,
                # no implicit grant to pending/other devices, and revoke from UI.
                row = page.locator(f'#lpsHost .lps-device-row[data-device-id="{device_id}"]')
                grant_button = row.get_by_role("button", name="完全授權", exact=True)
                expect(grant_button).to_be_visible()
                page.once("dialog", lambda dialog: dialog.accept())
                grant_button.click()
                expect(row.get_by_role("button", name="撤銷完全授權")).to_be_visible()
                full = page.evaluate("""async()=> (await (await fetch('/api/v1/lps',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"op":"full.status"}'})).json()).output""")
                assert full["device_ids"] == [device_id]
                row.get_by_role("button", name="撤銷完全授權").click()
                expect(grant_button).to_be_visible()
                full = page.evaluate("""async()=> (await (await fetch('/api/v1/lps',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"op":"full.status"}'})).json()).output""")
                assert full["device_ids"] == []

                # Exercise the same trusted approval component used by Chat/WPS.
                # Verify actual content and action geometry, not just existence.
                page.evaluate("""async()=> {
                  const {createWpsApproval}=await import('/assets/wps/panel.mjs');
                  window.testApproval=createWpsApproval({document,language:0});
                  void window.testApproval.authorization({kind:'lps-authority-enroll',onceOnly:true,id:'fixture',actorId:'actor',deadlineMs:60000,request:{command:'lps gh-version',action:'gh-version',mode:'ROOT',args:{device:'fixture-device',device_name:'Test Windows',executable:'gh.exe',argv:['--version'],timeout_sec:30,working_directory:null,definition:{id:'gh-version',executable:'gh.exe',fixed_args:['--version']},permission:'AUTO',non_idempotent:true}}});
                }""")
                approval=page.locator('dialog[data-lps-approval]')
                expect(approval).to_be_visible()
                expect(approval.locator('dl')).to_contain_text('Test Windows')
                expect(approval.locator('dl')).to_contain_text('--version')
                expect(approval.locator('dl')).to_contain_text('AUTO')
                for width in (375, 768, 1280):
                    page.set_viewport_size({"width":width,"height":800})
                    metrics=approval.evaluate("""e=>{const b=e.getBoundingClientRect(),a=e.querySelector('.wps-actions').getBoundingClientRect(),d=e.querySelector('dl').getBoundingClientRect();return {fits:b.width<=innerWidth-20&&b.height<=innerHeight-20,actions:a.bottom<=b.bottom&&a.top>=d.top,rows:[...e.querySelectorAll('dd')].every(x=>x.getBoundingClientRect().height>0&&x.textContent.trim().length>0),scroll:e.querySelector('.wps-auth-scroll').clientHeight>0}}""")
                    assert all(metrics.values()), (width,metrics)
                approval.locator('[data-id="reject"]').click()
                expect(approval).to_be_hidden()
                page.evaluate("()=>window.testApproval.dispose()")
                page.set_viewport_size({"width":1280,"height":800})

                # V10 layout check (PRD-41) across 375px, 768px, 1280px with 6 devices scrolling independently.
                for idx in range(5):
                    iss = page.evaluate("""async i => (await (await fetch('/api/v1/lps',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({op:'pairing.issue',duration_minutes:60,local_port:8800+i,name:'Scroll PC '+i})})).json()).output""", idx)
                    btok = "lps_bind_" + str(idx + 1) * 48
                    page.evaluate("""async ([iss, bt, i]) => {
                        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(bt));
                        const hex = [...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join('');
                        await fetch('/api/v1/lps/device/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pairing_id:iss.pairing_id,bootstrap_token:iss.bootstrap_token,bind_token_digest:hex,local_port:8800+i,name:'Scroll PC '+i})});
                    }""", [iss, btok, idx])
                page.locator('#lpsHost [data-id="refreshDevices"]').click()
                expect(page.locator('#lpsHost .lps-device-row')).to_have_count(6)
                for vp in ({"width": 375, "height": 760}, {"width": 768, "height": 1024}, {"width": 1280, "height": 800}):
                    page.set_viewport_size(vp)
                    head_ok = page.locator('#lpsHost .lps-device-head').evaluate("""e=>{
                        const h = e.querySelector('h3').getBoundingClientRect();
                        const btns = [...e.querySelectorAll('button')].map(b=>b.getBoundingClientRect());
                        const hr = e.getBoundingClientRect();
                        return btns.every(b=>Math.abs((b.top+b.height/2)-(h.top+h.height/2))<=4)
                            && btns[btns.length-1].right <= hr.right + 2
                            && btns[0].left >= h.right - 2;
                    }""")
                    assert head_ok, f"Device head wrapping/overlap at {vp}"
                page.set_viewport_size({"width": 1280, "height": 640})
                mcp_before = mcp_card.bounding_box()["y"]
                head_before = page.locator('#lpsHost .lps-device-head').bounding_box()["y"]
                dev_scroll = page.locator('#lpsHost [data-id="deviceList"]').evaluate("""e=>{
                    const max = e.scrollHeight - e.clientHeight;
                    e.scrollTop = Math.min(200, max);
                    return {max, top:e.scrollTop};
                }""")
                assert dev_scroll["max"] > 0 and dev_scroll["top"] > 0, dev_scroll
                assert abs(mcp_card.bounding_box()["y"] - mcp_before) <= 1
                assert abs(page.locator('#lpsHost .lps-device-head').bounding_box()["y"] - head_before) <= 1
                page.set_viewport_size({"width": 1280, "height": 800})

                # Stop -> Reconnect -> Unbind on the bound device.
                bound_row = page.locator('#lpsHost .lps-device-row[data-status="ONLINE"]').first
                bound_row.get_by_role("button", name="停止").click()
                stopped_row = page.locator('#lpsHost .lps-device-row[data-status="STOPPED"]').first
                expect(stopped_row.locator(".lps-device-badge")).to_have_text("已停止")
                stopped_row.get_by_role("button", name="重連").click()
                expect(page.locator('#lpsHost .lps-device-row[data-status="ONLINE"]').first.locator(".lps-device-badge")).to_have_text("在線")
                page.locator('#lpsHost .lps-device-row[data-status="ONLINE"]').first.get_by_role("button", name="解除綁定").click()
                page.locator('#lpsHost [data-id="unbindConfirmBtn"]').click()
                expect(page.locator('#lpsHost .lps-device-row')).to_have_count(5)

                # Switch to WPS and verify WPS independent scroll container keeps tabs fixed.
                toggle.click()
                expand_command_group(page)
                page.locator("#wpsNav").click()
                toggle.click()
                expect(page.locator("#wpsWorkspace")).to_be_visible()
                page.set_viewport_size({"width": 1280, "height": 500})
                wps_tabs = page.locator("#wpsHost .wps-tabs")
                wps_frame = page.locator('#wpsHost [data-id="treeFrame"]')
                page.evaluate("ClusterStyle.apply('starlight',{persist:false})")
                expect(wps_tabs.locator('button[aria-pressed=true]')).to_have_css('background-image',re.compile(r'linear-gradient'))
                expect(page.locator('#wpsHost .wps-panel section:visible').first).to_have_css('background-image',re.compile(r'linear-gradient'))
                page.evaluate("ClusterStyle.apply('none',{persist:false})")
                assert wps_frame.evaluate("e=>getComputedStyle(e).overflowY") == "auto"
                wt0 = wps_tabs.bounding_box()["y"]
                wm = wps_frame.evaluate("""e=>{
                    e.scrollTop = Math.min(240, e.scrollHeight - e.clientHeight);
                    return { max: e.scrollHeight - e.clientHeight, top: e.scrollTop };
                }""")
                assert wm["max"] > 0 and wm["top"] > 0, wm
                assert abs(wps_tabs.bounding_box()["y"] - wt0) <= 1
                page.set_viewport_size({"width": 1280, "height": 800})

                # Responsive check across mobile (375x760), tablet (768x1024), desktop (1280x800).
                toggle.click()
                expand_command_group(page)
                page.locator("#lpsNav").click()
                if page.evaluate("document.body.hasAttribute('data-sidebar-open')"):
                    toggle.click()
                page.locator('#lpsHost .wps-tabs button[data-tab="commands"]').click()
                for vp in ({"width": 375, "height": 760}, {"width": 768, "height": 1024}, {"width": 1280, "height": 800}):
                    page.set_viewport_size(vp)
                    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"), vp
                    assert page.locator("#lpsHost .wps-tabs").evaluate("e=>e.scrollWidth<=e.clientWidth+1"), vp
                    if vp["width"] <= 768:
                        # Mobile/tablet overlay sidebar opens without overflowing viewport.
                        toggle.click()
                        expect(page.locator("#sidebar")).to_be_visible()
                        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"), ("open", vp)
                        toggle.click()

                # Verify all 6 languages render cleanly without overflow.
                page.set_viewport_size({"width": 375, "height": 760})
                for idx in (1, 2, 3, 4, 5, 0):
                    page.locator("#settingsToggle").click()
                    page.locator("#languageOpen").click()
                    page.locator(f'[data-lang-choice="{idx}"]').click()
                    expected_label = ['本地命令功能', 'Local commands', 'Commandes locales', 'ローカルコマンド', 'Comandos locales', 'स्थानीय कमांड'][idx]
                    expect(page.locator('#lpsWorkspace .workspace-title span')).to_have_text(expected_label)
                    assert page.locator("#lpsHost .wps-tabs").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                    page.locator('#lpsHost .lps-cmd-row[data-command="root_cmd_02"] .wps-mode').click()
                    expect(perm_dialog).to_be_visible()
                    expect(perm_dialog.locator('[data-id="relayEnroll"]')).to_have_text(
                        ['授權至裝置', 'Authorize device', 'Autoriser l’appareil', '端末を許可', 'Autorizar dispositivo', 'डिवाइस अधिकृत करें'][idx]
                    )
                    expect(perm_dialog.locator('[data-id="relayDevice"]')).to_have_attribute(
                        "aria-label", ['選擇裝置', 'Select device', 'Choisir un appareil', '端末を選択', 'Elegir dispositivo', 'डिवाइस चुनें'][idx]
                    )
                    for width in (320, 375):
                        page.set_viewport_size({"width": width, "height": 760})
                        assert_relay_device_row(perm_dialog, ("language", idx, width))
                    perm_dialog.locator('[data-id="permClose"]').click()
                    expect(perm_dialog).to_have_attribute("data-modal-state", "CLOSED")

                # Palette contrast verification on LPS controls across 4 Cluster themes.
                for color in ("#000000", "#f7f4e6", "#8450d8", "#787878"):
                    page.evaluate("c=>ClusterPalette.apply(c)", color)
                    ok = page.locator("#lpsHost .wps-tabs button[aria-pressed='true']").evaluate(r"""el=>{
                        const s = getComputedStyle(el);
                        const lum = c => c.match(/\d+/g).map(Number).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
                        const a = lum(s.color), b = lum(s.backgroundColor);
                        return (Math.max(a,b)+.05)/(Math.min(a,b)+.05) >= 4.5;
                    }""")
                    assert ok, f"Contrast failed for palette {color}"

                # Confirm existing pages remain healthy without page errors.
                for nav_id, main_id in (("#logNav", "#logPage"), ("#notesNav", "#notesWorkspace"), ("#permissionNav", "#permissionWorkspace"), ("#chatNav", "#chatWorkspace")):
                    toggle.click()
                    if nav_id in ("#logNav", "#permissionNav"):
                        expand_command_group(page)
                    page.locator(nav_id).click()
                    if page.evaluate("document.body.hasAttribute('data-sidebar-open')"):
                        toggle.click()
                    expect(page.locator(main_id)).to_be_visible()
                    if nav_id=="#permissionNav":
                        page.evaluate("ClusterStyle.apply('starlight',{persist:false})")
                        expect(page.locator('#permissionWorkspace .permission-panel section:visible').first).to_have_css('background-image',re.compile(r'linear-gradient'))
                        page.evaluate("ClusterStyle.apply('none',{persist:false})")

                # Verify admin mode (/database) hides #lpsNav.
                page.goto(origin + "/database")
                expect(page.locator("#databaseLogin")).to_be_visible()
                expect(page.locator("#commandNavGroup")).to_be_hidden()
                expect(page.locator("#lpsNav")).to_be_hidden()

                assert not errors, errors
                print("LPS_UI_OK")
            finally:
                server.terminate()
                server.wait(timeout=5)


if __name__ == "__main__":
    main()
