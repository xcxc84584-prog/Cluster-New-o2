import json
"""Drive the sign-in button, OAuth return and logout in real Chromium."""
import os
import re
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit, urlencode, parse_qs
import hashlib, base64, time
from playwright.sync_api import sync_playwright, expect
from explorer_navigation import expand_command_group

ROOT = Path(__file__).resolve().parents[1]


def main():
    with TemporaryDirectory() as temp, sync_playwright() as playwright:
        key, cert = [str(Path(temp) / name) for name in ("key.pem", "cert.pem")]
        subprocess.run(["openssl", "req", "-newkey", "rsa:2048", "-nodes", "-x509", "-days", "1",
                        "-subj", "/CN=127.0.0.1", "-keyout", key, "-out", cert],
                       check=True, capture_output=True)
        with subprocess.Popen(["node", str(ROOT/"tests/fixtures/oauth-ui.mjs"), key, cert],
                              stdout=subprocess.PIPE, text=True) as server:
            try:
                origin = server.stdout.readline().strip()
                assert origin.startswith("https://127.0.0.1:")
                browser = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE"))
                context = browser.new_context(ignore_https_errors=True)
                page = context.new_page()

                observed=[]
                errors=[]
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.on("response", lambda response: observed.append((response.status, urlsplit(response.url).path)))
                page.goto(origin + "/signin")
                expect(page).to_have_title("Cluster")
                release=page.locator('meta[name="app-version"]').get_attribute("content")
                assert release
                # Every public appearance asset must be served by both the Worker
                # and the fixture ASSETS allowlist, including the lazy renderer.
                for asset, mime in (("style.js", "javascript"),
                                    ("appearance.css", "text/css"),
                                    ("starlight.css", "text/css"),
                                    ("starlight.js", "javascript")):
                    response = context.request.get(origin + "/assets/" + asset)
                    assert response.status == 200 and mime in response.headers["content-type"], asset
                assert page.evaluate("typeof ClusterStyle === 'object' && typeof ClusterTone === 'object'")
                # Verify the production Worker serves the dedicated preview shell,
                # rather than relying only on the standalone test's mirrored CSP.
                shell = context.request.get(origin + "/assets/chat/html-preview-frame.html")
                assert shell.status == 200 and "text/html" in shell.headers["content-type"]
                csp = shell.headers["content-security-policy"]
                for directive in ("sandbox allow-scripts", "connect-src 'none'",
                                  "frame-src data:", "form-action 'none'", "worker-src 'none'"):
                    assert directive in csp, directive
                assert "allow-same-origin" not in csp
                assert shell.headers.get("x-frame-options") == "SAMEORIGIN"
                login_palette = page.evaluate("ClusterPalette.derive(document.getElementById(\'bg\').value).vars")
                page.get_by_role("link", name="Google 登入").click()
                try:
                    page.wait_for_url(origin + "/cloud/workspace", timeout=8000)
                except Exception as error:
                    raise AssertionError((urlsplit(page.url).path,observed)) from error
                expect(page).to_have_title("Cluster")
                expect(page.locator("header h1")).to_have_count(0)
                assert page.evaluate("ClusterPalette.derive(document.getElementById(\'bg\').value).vars") == login_palette
                expect(page.locator("#systemTab")).to_be_visible()
                expect(page.locator("header [data-portal-host]")).to_have_count(0)
                expect(page.locator("#sidebar .brand-name")).to_have_text("Cluster")
                expect(page.locator("#sidebar .brand-version")).to_have_text(release)
                expect(page.locator('meta[name="app-version"]')).to_have_attribute("content",release)
                assert context.request.get(origin+"/health").json()["version"]==release
                # Exercise the production Worker route as well as its ASSETS binding.
                module = context.request.get(origin+"/assets/collab/native-merge.mjs")
                assert module.status == 200 and "javascript" in module.headers["content-type"]
                assert context.request.get(origin+"/assets/collab/native-merge-private.mjs").status == 404
                compact = context.request.get(origin+"/assets/core/compact-number.mjs")
                assert compact.status == 200 and "javascript" in compact.headers["content-type"]
                assert page.evaluate("""async()=>typeof (await import('/assets/core/compact-number.mjs')).observeCompact==='function'""")
                assert page.evaluate("""async()=>typeof (await import('/assets/wps/index.mjs')).createWps==='function'""")
                expect(page.locator("#permissionNav")).to_have_attribute("aria-label","本地文件 權限與掛載")
                expect(page.locator("#permissionNav .nav-primary")).to_have_text("本地文件")
                expect(page.locator("#permissionNav .nav-secondary")).to_have_text("權限與掛載")
                expect(page.locator("#userTab")).to_have_text("使用者日誌")
                expect(page.locator("#systemTab")).to_have_text("系統日誌")
                expect(page.locator("#profile")).to_contain_text("Browser Fixture")
                expect(page.locator("#rows")).to_contain_text("Workspace opened.")
                page.locator("#explorerToggle").click()
                expand_command_group(page)
                page.locator("#permissionNav").click(); page.locator('#explorerToggle').click()
                expect(page.locator("#permissionWorkspace .permission-panel")).to_be_visible()
                expect(page.locator("#permissionWorkspace [data-role=mount]")).to_have_text("掛載")
                expect(page.locator("#logPage")).to_be_hidden()
                page.reload()
                expect(page.locator("#permissionWorkspace .permission-panel")).to_be_visible()
                expect(page.locator("#logPage")).to_be_hidden()
                page.locator("#explorerToggle").click()
                expand_command_group(page)
                page.locator("#logNav").click(); page.locator('#explorerToggle').click()
                expect(page.locator("#logPage")).to_be_visible()
                page.locator("#explorerToggle").click()
                expand_command_group(page)
                page.locator("#wpsNav").click(); page.locator('#explorerToggle').click()
                panel=page.locator("#wpsHost .wps-panel")
                approval=page.locator(".wps-approval-host [data-id=auth]")
                expect(panel).to_be_visible()
                expect(panel.locator(".wps-mode").first).to_have_text("AUTO")
                panel.locator(".wps-cli summary").click()
                panel.locator("[data-id=input]").fill("wps system status")
                panel.locator("[data-id=run]").click()
                expect(panel.locator("[data-id=output]")).to_contain_text("SUCCESS")
                # Query approval is real: change the root rule, then run and deny.
                panel.locator(".wps-mode").first.click()
                panel.locator("[data-id=choices] button").filter(has_text="QUERY").click()
                panel.locator("[data-id=cascade]").click()
                expect(panel.locator(".wps-mode").first).to_have_text("QUERY")
                panel.locator("[data-id=run]").click()
                expect(approval).to_be_visible()
                expect(approval.locator("[data-id=always]")).to_be_visible()
                approval.locator("[data-id=reject]").click()
                expect(panel.locator("[data-id=output]")).to_contain_text("COMMAND_DENIED")
                # Both Chat tool sources use the same workspace approval.
                panel.locator('[data-command="artifact"] .wps-mode').click()
                panel.locator("[data-id=choices] button").filter(has_text="QUERY").click()
                panel.locator("[data-id=cascade]").click()
                expect(panel.locator('[data-command="artifact"] .wps-mode')).to_have_text("QUERY")

                mounted=page.evaluate("""async()=>{
                    const [mounts, mountStore, perms, permissionStore]=await Promise.all([
                        import('/assets/permission-registry/mounts.mjs'),
                        import('/assets/permission-registry/mount-storage.mjs'),
                        import('/assets/permission-registry/index.mjs'),
                        import('/assets/permission-registry/storage.mjs'),
                    ]);
                    const actor=(await (await fetch('/api/v1/auth/session',{method:'POST'})).json()).output;
                    const actorId=JSON.stringify([actor.kind||'google',actor.id]);
                    const root=await navigator.storage.getDirectory();
                    const file=await root.getFileHandle('wps-browser-fixture.txt',{create:true});
                    const writer=await file.createWritable();
                    await writer.write('Mounted fixture read without WPS views');
                    await writer.close();
                    const store=await mountStore.openMountStorage();
                    const permissions=await permissionStore.openPermissionStorage();
                    const registry=mounts.createMountRegistry({store,actorId});
                    const policy=perms.createPermissionRegistry({store:permissions,actorId});
                    try{
                        const mount=await registry.mount(file);
                        await policy.set(mount.id,{R:'A',W:'-',X:'-',D:'-'});
                        return mount.id;
                    }finally{registry.dispose();policy.dispose();store.close();permissions.close();}
                }""")
                chat_results=[]
                chat_outputs=[]
                def chat_provider(route):
                    body=route.request.post_data_json
                    if body["op"]!="stream":
                        route.fulfill(json={"output":{"limit":100000,"used":0}})
                        return
                    tool=next((m for m in reversed(body["messages"]) if m["role"]=="tool"),None)
                    if tool:
                        result=json.loads(tool["content"])
                        chat_results.append(result.get("status"))
                        chat_outputs.append(result)
                        delta={"content":f"Approval completed {len(chat_results)}"}
                        finish="stop"
                    else:
                        prompt=body["messages"][-1]["content"]
                        artifact="Markdown" in prompt
                        wps_command=f"wps direct file read --resource {mounted}" if "mounted fixture" in prompt else "wps direct system status"
                        function={"name":"artifact_cli" if artifact else "wps",
                                  "arguments":json.dumps({"command":"artifact md create --name Notes.md",
                                                          "content":None} if artifact else {"command":wps_command})}
                        delta={"tool_calls":[{"index":0,"id":"approval-fixture","function":function}]}
                        finish="tool_calls"
                    route.fulfill(content_type="text/event-stream",body="data: "+
                        json.dumps({"choices":[{"delta":delta,"finish_reason":finish}]})+"\n\ndata: [DONE]\n\n")

                page.route("**/api/v1/chat",chat_provider)
                page.locator("#explorerToggle").click()
                page.locator("#chatNav").click(); page.locator('#explorerToggle').click()
                page.reload()
                expect(page.locator("body")).to_have_attribute("data-workspace-view","chat")
                expect(panel).to_have_count(0)
                page.set_viewport_size({"width":375,"height":760})
                chat=page.frame_locator("#chatFrame")
                expect(chat.locator("body")).to_have_attribute("data-ready","true")
                user_url=page.url
                for index,(prompt,cmd,answer) in enumerate([
                    ("Run WPS status","wps direct system status","once"),
                    ("Create a Markdown document","artifact md create","reject"),
                    ("Read the mounted fixture","wps direct file read","once"),
                ],1):
                    chat.locator("#msg").fill(prompt)
                    chat.locator("#send").click()
                    expect(approval).to_be_visible()
                    expect(approval.locator("[data-id=authcmd]")).to_contain_text(cmd)
                    expect(page.locator("body")).to_have_attribute("data-workspace-view","chat")
                    expect(page.locator("#chatFrame")).to_be_visible()
                    expect(page.locator("#wpsWorkspace")).to_be_hidden()
                    expect(panel).to_have_count(0)
                    assert page.url==user_url
                    if answer=="reject":
                        page.keyboard.press("Escape")
                    else:
                        approval.locator("[data-id=once]").click()
                    expect(approval).to_be_hidden()
                    expect(chat.locator(".msgrow:not(.self) .markdown").last).to_have_text(f"Approval completed {index}")
                    expect(page.locator("body")).to_have_attribute("data-workspace-view","chat")
                assert chat_results==["SUCCESS","ERROR","SUCCESS"],chat_results
                assert chat_outputs[0]["result"]["execution"]["runtime"]=="BROWSER_LOCAL"
                assert chat_outputs[2]["result"]["text"]=="Mounted fixture read without WPS views"
                page.unroute("**/api/v1/chat",chat_provider)
                page.locator("#explorerToggle").click()
                expand_command_group(page)
                page.locator("#wpsNav").click(); page.locator('#explorerToggle').click()
                panel.locator(".wps-tabs [data-tab=logs]").click()
                expect(panel.locator("[data-id=logs]")).to_contain_text("wps direct system status")
                expect(panel.locator('[data-id=filter] option[value=DENIED]')).to_have_text("已拒絕")
                assert panel.locator('[data-id=filter] option[value=DENIED]').get_attribute('value') == 'DENIED'
                panel.locator(".wps-tabs [data-tab=settings]").click()
                faq_button=panel.locator('[data-id=faqOpen]')
                faq=panel.locator('[data-id=faqDialog]')
                faq_button.click()
                expect(faq).to_be_visible()
                expect(faq.locator("details")).to_have_count(6)
                capacity=faq.locator('summary[data-word=faqCapacity]')
                capacity.focus()
                capacity.press("Enter")
                expect(faq.locator('[data-word=explain]')).to_contain_text("Streaming")
                expect(faq.locator('[data-word=jsonHelp]')).to_be_visible()
                page.keyboard.press("Escape")
                expect(faq).to_be_hidden()
                expect(faq_button).to_be_focused()
                expect(panel.locator("[data-word=autoAuth]")).to_be_visible()
                assert panel.locator("[data-id=agenttoken]").count()==0
                settings = panel.locator('[data-tab=settings].wps-settings-tab')
                expect(settings.locator('[data-id=mcpurl]')).to_have_value(origin+'/mcp')
                expect(settings.locator('[data-id=mcpurl]')).to_have_attribute("readonly", "")
                expect(settings.locator('[aria-labelledby=wps-parallel-label]')).to_have_value("1")
                expect(settings.locator('[data-id=saveSettings]')).to_be_enabled()
                expect(settings.locator('[data-id=session_minutes]')).to_have_accessible_name(re.compile(r"\(min\)$"))
                expect(settings.locator('[data-id=task_seconds]')).to_have_accessible_name(re.compile(r"\(sec\)$"))
                expect(settings.locator('[data-id=limit]')).to_have_accessible_name(re.compile(r"\(MiB\)$"))
                expect(settings.locator('[aria-labelledby=wps-parallel-label]')).to_have_accessible_name(re.compile(r"\(項任務\)$"))
                for width in (320,375,1280,1920):
                    page.set_viewport_size({"width":width,"height":800})
                    assert settings.evaluate("e=>e.scrollWidth<=e.clientWidth")
                    assert settings.locator(".wps-settings-grid").evaluate(
                        "e=>[...e.querySelectorAll('.wps-setting-entry')].every(x=>x.scrollWidth<=x.clientWidth)")
                    if width>=1280:
                        assert settings.evaluate("e=>e.getBoundingClientRect().width>innerWidth*0.9")
                        assert settings.locator(".wps-settings-grid").evaluate("e=>getComputedStyle(e).gridTemplateColumns.split(' ').length===3")
                page.mouse.move(0, 0)
                page.emulate_media(reduced_motion='reduce')
                for color in ('#000000','#f7f4e6','#8450d8','#787878'):
                    page.evaluate("c=>ClusterPalette.apply(c)",color)
                    assert settings.evaluate(r"""e=>{
                      const [a,b]=e.querySelectorAll('.wps-settings-actions button');
                      const A=getComputedStyle(a), B=getComputedStyle(b);
                      const lum=s=>s.match(/\d+/g).map(Number).map(v=>v/255)
                        .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
                        .reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
                      const x=lum(A.color),y=lum(A.backgroundColor);
                      return A.backgroundColor===B.backgroundColor&&A.color===B.color&&
                        A.borderColor===B.borderColor&&Math.abs(a.offsetWidth-b.offsetWidth)<=1&&
                        (Math.max(x,y)+.05)/(Math.min(x,y)+.05)>=4.5;
                    }""")
                page.evaluate("ClusterPalette.apply(document.getElementById('bg').value)")
                page.emulate_media(reduced_motion="no-preference")
                page.set_viewport_size({"width":375,"height":800})
                for index in (1,2,3,4,5,0):
                    page.locator("#settingsToggle").click()
                    page.locator("#languageOpen").click()
                    page.locator(f'[data-lang-choice="{index}"]').click()
                    expect(settings.locator('[data-id=copyurl]')).to_have_attribute("aria-label", re.compile("MCP URL"))
                    assert settings.evaluate("e=>e.scrollWidth<=e.clientWidth")
                    assert panel.locator(".wps-tabs").evaluate("""e=>{
                        const b=[...e.children].map(n=>n.getBoundingClientRect());
                        return Math.max(...b.map(x=>x.height))-Math.min(...b.map(x=>x.height))<=1&&
                          Math.max(...b.map(x=>x.width))-Math.min(...b.map(x=>x.width))<=1&&e.scrollWidth<=e.clientWidth
                    }""")
                    assert settings.locator(".wps-settings-actions:visible").evaluate_all(
                        "xs=>xs.every(e=>Math.abs(e.children[0].offsetHeight-e.children[1].offsetHeight)<=1)")
                    assert settings.locator(".wps-settings-grid").evaluate("""e=>{
                        const inputs=[...e.querySelectorAll('input')].map(n=>n.getBoundingClientRect().top);
                        return inputs.every((y,i)=>i%2===0||Math.abs(y-inputs[i-1])<=1)
                    }""")
                    expect(panel.locator('[data-id=agentstatus]')).to_have_text(
                        ['尚未授權','Not authorized','Non autorisé','未承認','Sin autorización','अधिकृत नहीं'][index]
                    )
                    page.set_viewport_size({"width":1440,"height":800})
                    assert settings.evaluate("e=>e.scrollWidth<=e.clientWidth")
                    assert settings.locator(".wps-settings-grid").evaluate("""e=>{
                      const y=[...e.querySelectorAll('input')].map(n=>n.getBoundingClientRect().top);
                      return y.every((v,i)=>i%3===0||Math.abs(v-y[i-i%3])<=1);
                    }""")
                    page.set_viewport_size({"width":375,"height":800})
                    faq_button.click()
                    expect(faq.locator("h3")).to_have_text(["常見問題","FAQ","Questions fréquentes","よくある質問","Preguntas frecuentes","सामान्य प्रश्न"][index])
                    assert faq.evaluate("e=>e.scrollWidth<=e.clientWidth")
                    faq.locator('[data-word=faqConnection]').click()
                    expect(faq.locator('[data-word=faqConnectionHelp]')).to_be_visible()
                    faq.locator('[data-word=faqConnection]').click()
                    faq.locator('[data-id=faqDone]').click()
                expect(settings.locator('[data-id=session_minutes]')).to_have_value("60")
                settings.locator('[data-id=session_minutes]').fill("61")
                settings.locator('[data-id=resetSettings]').click()
                expect(settings.locator('[data-id=session_minutes]')).to_have_value("60")
                settings.locator('[data-id=saveSettings]').click()
                expect(panel.locator('[data-id=notice]')).to_contain_text("已儲存")
                page.set_viewport_size({"width":1280,"height":800})
                # OAuth discovery, explicit consent, PKCE and actual browser execution.
                assert context.request.get(origin+"/.well-known/oauth-protected-resource/mcp").json()["resource"]==origin+"/mcp"
                redirect_uri=origin+"/__fixture/client-callback"
                reg=context.request.post(origin+"/oauth/register",data={"client_name":"Browser test","redirect_uris":[redirect_uri]})
                assert reg.status==201
                client_id=reg.json()["client_id"]
                verifier="x"*64
                challenge=base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
                signed_out=playwright.request.new_context(ignore_https_errors=True)
                for locale,heading in (("zh-TW","請先登入"),("en","Sign in first"),("fr","Connectez-vous d’abord"),("ja","先にログインしてください"),("es","Inicia sesión primero"),("hi","पहले साइन इन करें")):
                    html=signed_out.get(origin+"/oauth/authorize",headers={"Accept-Language":locale}).text()
                    assert f'<html lang="{locale}">' in html and heading in html
                signed_out.dispose()
                popup=context.new_page()
                popup.set_extra_http_headers({"Accept-Language":"fr-CA,fr;q=0.9,en;q=0.7"})
                popup.goto(origin+"/oauth/authorize?"+urlencode({"client_id":client_id,"redirect_uri":redirect_uri,"response_type":"code","code_challenge_method":"S256","code_challenge":challenge,"resource":origin+"/mcp","state":"fixture"}))
                expect(popup.locator("#allow")).to_be_enabled()
                expect(popup.locator("html")).to_have_attribute("lang","fr")
                expect(popup.locator("#allow")).to_have_text("Autoriser")
                popup.locator("#allow").click()
                try:
                    popup.wait_for_url(lambda url:url.startswith(redirect_uri),timeout=10000)
                except Exception:
                    raise AssertionError("Consent navigation failed: "+urlsplit(popup.url).path+" "+popup.locator("body").inner_text()[:250])
                code=parse_qs(urlsplit(popup.url).query)["code"][0]
                popup.close()
                response=context.request.post(origin+"/oauth/token",form={"grant_type":"authorization_code","client_id":client_id,"redirect_uri":redirect_uri,"code":code,"code_verifier":verifier})
                assert response.status==200
                token=response.json()["access_token"]
                def rpc(method,params={}):
                    result=context.request.post(origin+"/mcp",headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"},data={"jsonrpc":"2.0","id":1,"method":method,"params":params})
                    assert result.ok, result.status
                    return result.json()["result"]
                assert [x["name"] for x in rpc("tools/list")["tools"]]==["wps"]
                # OAuth pairing must not expose the internal Chat Artifact tool.
                unavailable=context.request.post(origin+"/mcp",headers={"Authorization":"Bearer "+token},
                    data={"jsonrpc":"2.0","id":2,"method":"tools/call","params":{
                    "name":"artifact_cli","arguments":{"command":"artifact md create --name Denied.md"}}})
                assert unavailable.ok and unavailable.json()["error"]["code"]==-32602
                def call(args):
                    return json.loads(rpc("tools/call",{"name":"wps","arguments":args})["content"][0]["text"])
                assert call({"command":"wps s file read --resource fake"})["error"]=="MODE_NOT_IMPLEMENTED"
                # Leave WPS and reload: the authenticated execution channel must resume
                # from the log page, without needing a manual navigation.
                page.locator("#explorerToggle").click()
                expand_command_group(page)
                page.locator("#logNav").click(); page.locator('#explorerToggle').click()
                page.reload()
                expect(page.locator("#logPage")).to_be_visible()
                # Keep the nonzero viewport scroll during a background MCP request.
                log_top=page.locator("#logPage").evaluate("""log=>{
                    log.style.minHeight='180vh';window.scrollTo(0,211);return scrollY;
                }""")
                assert log_top>0
                task=call({"command":"wps d system status"})
                assert task["status"]=="QUEUED"
                expect(approval).to_be_visible()
                expect(approval.locator("[data-id=authinfo]")).to_contain_text("MCP")
                expect(page.locator("#logPage")).to_be_visible()
                expect(page.locator("#wpsWorkspace")).to_be_hidden()
                assert page.evaluate("scrollY")==log_top
                page.mouse.move(4,4)
                page.mouse.wheel(0,500)
                page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))")
                assert page.evaluate("scrollY")==log_top
                assert call({"cancel_task_id":task["task_id"]})["error"]=="TASK_ALREADY_CLAIMED"
                approval.locator("[data-id=once]").click()
                for _ in range(40):
                    result=call({"task_id":task["task_id"]})
                    if result["status"]=="SUCCESS": break
                    page.wait_for_timeout(250)
                assert result["result"]["engine"]=="WPS"
                assert result["timing"]["claimed_at"] and result["timing"]["execution_ms"]>=0
                expect(page.locator("#logPage")).to_be_visible()
                assert page.evaluate("scrollY")==log_top
                page.locator("#logPage").evaluate("log=>{log.style.minHeight=''}")
                # A second OAuth client in the same browser must not replace the first.
                reg2=context.request.post(origin+"/oauth/register",data={"client_name":"Second client","redirect_uris":[redirect_uri]})
                client2=reg2.json()["client_id"]
                popup=context.new_page()
                popup.goto(origin+"/oauth/authorize?"+urlencode({"client_id":client2,"redirect_uri":redirect_uri,"response_type":"code","code_challenge_method":"S256","code_challenge":challenge,"resource":origin+"/mcp","state":"second"}))
                expect(popup.locator("#allow")).to_be_enabled()
                popup.locator("#allow").click()
                popup.wait_for_url(lambda url:url.startswith(redirect_uri),timeout=10000)
                code2=parse_qs(urlsplit(popup.url).query)["code"][0]
                popup.close()
                t2=context.request.post(origin+"/oauth/token",form={"grant_type":"authorization_code","client_id":client2,"redirect_uri":redirect_uri,"code":code2,"code_verifier":verifier})
                assert t2.status==200
                token2=t2.json()["access_token"]
                token1=token
                token=token2
                assert call({"task_id":task["task_id"]})["error"]=="TASK_NOT_FOUND"
                page.locator("#explorerToggle").click()
                expand_command_group(page)
                page.locator("#permissionNav").click(); page.locator('#explorerToggle').click()
                second=call({"command":"wps d system status"})
                expect(approval).to_be_visible()
                approval.locator("[data-id=once]").click()
                for _ in range(40):
                    result=call({"task_id":second["task_id"]})
                    if result["status"]=="SUCCESS": break
                    page.wait_for_timeout(250)
                assert result["status"]=="SUCCESS"
                expect(page.locator("body")).to_have_attribute("data-workspace-view","permissions")
                expect(page.locator("#permissionWorkspace")).to_be_visible()
                page.locator("#explorerToggle").click()
                expand_command_group(page)
                page.locator("#wpsNav").click(); page.locator('#explorerToggle').click()
                token=token1
                assert call({"task_id":task["task_id"]})["status"]=="SUCCESS"
                # Same authenticated MCP endpoint, real claimed browser task,
                # existing command gateway and encrypted Chat artifact store.
                page.locator("#explorerToggle").click()
                page.locator("#chatNav").click(); page.locator('#explorerToggle').click()
                expect(chat.locator("body")).to_have_attribute("data-ready","true")
                def mcp_task(command):
                    queued=call({"command":command})
                    assert queued["status"]=="QUEUED", queued
                    assert 0 < queued["poll_after_ms"] <= 15000
                    next_poll=time.monotonic()+queued["poll_after_ms"]/1000
                    end=time.monotonic()+35
                    current=queued
                    while time.monotonic()<end:
                        if approval.is_visible() and approval.locator('[data-id=once]').is_enabled():
                            approval.locator('[data-id=once]').click()
                        if time.monotonic()>=next_poll:
                            current=call({"task_id":queued["task_id"]})
                            if current["status"] not in ("QUEUED","CLAIMED","WAITING_FOR_PERMISSION","RUNNING"):
                                return current
                            next_poll=time.monotonic()+current.get("poll_after_ms",3000)/1000
                        page.wait_for_timeout(100)
                    raise AssertionError(f"MCP Text task timeout: {command} {current}")
                discovered=mcp_task("wps collab remote-artifact room")
                assert discovered["status"]=="SUCCESS",discovered
                room=discovered["result"]["roomId"]
                def artifact(command,content=None,room_id=room):
                    encoded="" if content is None else " --content-base64 "+base64.b64encode(content.encode()).decode()
                    return mcp_task(f"wps collab remote-artifact run --room {room_id} --command '{command}'"+encoded)
                created=artifact("artifact text create --name MCP-native.txt")
                assert created["status"]=="SUCCESS",created
                art=created["result"]["artifact_id"]
                sample="MCP native fixture: 中文😀"
                assert artifact("artifact text write --id "+art+" --content-ref content_inline",sample)["status"]=="SUCCESS"
                token=token2
                denied=artifact("artifact text append --id "+art+" --content-ref content_inline","wrong session")
                assert denied["error"]=="ARTIFACT_TASK_OWNERSHIP_DENIED",denied
                token=token1
                wrong_room=artifact("artifact text inspect --id "+art,room_id="missing-room")
                assert wrong_room["error"]=="ARTIFACT_ROOM_UNAVAILABLE",wrong_room
                assert artifact("artifact text validate --id "+art)["status"]=="SUCCESS"
                committed=artifact("artifact text commit --id "+art)
                assert committed["status"]=="SUCCESS",committed
                exported=artifact("artifact text export --id "+art+" --target chat")
                assert exported["status"]=="SUCCESS",exported
                assert exported["result"]["sha256"]==hashlib.sha256(sample.encode()).hexdigest()
                card=chat.locator(".attachment-card").filter(has_text="MCP-native.txt")
                expect(card).to_have_count(1)
                card.locator("button.attachment-hit").click()
                viewer=chat.locator("dialog.codev")
                expect(viewer.locator(".cm-content")).to_contain_text(sample,timeout=15000)
                expect(viewer).to_have_attribute("data-modal-state","ACTIVE")
                with page.expect_download() as downloaded:
                    viewer.locator("#codev-download").click()
                assert downloaded.value.suggested_filename=="MCP-native.txt"
                assert Path(downloaded.value.path()).read_bytes()==sample.encode()
                viewer.locator("#codev-close").click()
                expect(viewer).to_be_hidden()
                page.locator("#explorerToggle").click()
                expand_command_group(page)
                page.locator("#wpsNav").click();page.locator("#explorerToggle").click()
                print("OAuth MCP -> claimed browser -> encrypted Text attachment, native bytes, denied wrong room/session passed",flush=True)
                panel.locator(".wps-tabs [data-tab=settings]").click()
                expect(panel.locator("[data-id=agentlist]")).to_contain_text("Browser test")
                expect(panel.locator("[data-id=agentlist]")).to_contain_text("Second client")
                panel.locator("[data-id=revoke]").click()
                expect(panel.locator("[data-id=agentConfirm]")).to_be_visible()
                panel.locator("[data-id=agentApply]").click()
                expect(panel.locator("[data-id=agentstatus]")).to_contain_text("尚未授權")
                assert context.request.post(origin+"/mcp",headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"},data={"jsonrpc":"2.0","id":1,"method":"tools/list"}).status==401
                assert context.request.post(origin+"/mcp",headers={"Authorization":"Bearer "+token2,"Content-Type":"application/json"},data={"jsonrpc":"2.0","id":1,"method":"tools/list"}).status==401
                panel.locator(".wps-tabs [data-tab=tree]").click()
                for width in (375,1280):
                    page.set_viewport_size({"width":width,"height":800})
                    sizes=panel.locator(".wps-four > *").evaluate_all("xs=>xs.map(x=>[x.offsetWidth,x.offsetHeight])")
                    assert len(sizes)==4 and max(x[0] for x in sizes)-min(x[0] for x in sizes)<=1 and len(set(x[1] for x in sizes))==1
                assert page.evaluate("""async()=>{
                  const {createWps}=await import('/assets/wps/index.mjs');
                  const {createCommandCore}=await import('/assets/command-core/index.mjs');
                  const dir=await navigator.storage.getDirectory();
                  const root={kind:'directory',queryPermission:async()=> 'granted',
                    getFileHandle:dir.getFileHandle.bind(dir),getDirectoryHandle:dir.getDirectoryHandle.bind(dir),
                    removeEntry:dir.removeEntry.bind(dir),entries:dir.entries.bind(dir)};
                  const engine=createWps({mounts:{capability:async()=>({handle:root,revision:'opfs-test',kind:'directory'})},permissions:{get:async()=>({R:'A',W:'A',X:'A',D:'A'})}});
                  const core=createCommandCore({actorId:'opfs-browser-test',storage:localStorage,engine,approve:async()=> 'reject',audit:()=>true});
                  const cmd=s=>core.execute(s);
                  const c=await cmd('wps file create --resource opfs --path ci-test.txt');
                  const w=await cmd('wps file write --resource opfs --path ci-test.txt --data "browser bytes"');
                  const r=await cmd('wps file read --resource opfs --path ci-test.txt');
                  const x=await cmd('wps file execute --resource opfs --path ci-test.txt --executor sha256');
                  const d=await cmd('wps file delete --resource opfs --path ci-test.txt --confirm yes');
                  return c.status==='SUCCESS'&&w.status==='SUCCESS'&&r.result?.text==='browser bytes'&&x.result?.sha256?.length===64&&d.status==='SUCCESS';
                }""")
                page.locator("#explorerToggle").click()
                expand_command_group(page)
                page.locator("#logNav").click(); page.locator('#explorerToggle').click()
                page.locator("#systemTab").click()
                expect(page.locator("#rows")).to_contain_text("Google sign-in completed.")
                page.locator("#userTab").click()
                expect(page.locator("#rows")).to_contain_text("System log opened.")
                page.locator("#logTools").click()
                page.locator("#filterAnd").check()
                page.reload()
                page.locator("#logTools").click()
                expect(page.locator("#filterAnd")).to_be_checked()
                page.locator("#filterAnd").uncheck()
                page.locator("#logToolsDone").click()
                assert page.locator('link[rel="icon"]').get_attribute("href")=="/assets/favicon.svg"
                fixture = context.request.get(origin + "/__fixture/audit").json()
                assert ["CHAIN_END", "SUCCESS"] in fixture["events"]
                assert fixture["sessions"] == 1
                page.locator("#settingsToggle").click()
                page.locator("#logout").click()
                page.wait_for_url(origin + "/signin")
                assert context.request.get(origin + "/__fixture/audit").json()["sessions"] == 0
                page.locator('a[href="#guest"]').click()
                page.locator("#guest .primaryAction").click()
                page.wait_for_url(origin + "/cloud/workspace")
                expect(page.locator("#profile")).to_contain_text("visitor(1)")
                page.locator("#systemTab").click()
                expect(page.locator("#rows")).to_contain_text("Visitor signed in.")
                # Log search icons survive translation and keep controls usable on mobile.
                page.set_viewport_size({"width": 360, "height": 800})
                page.locator("#query").fill("Visitor")
                page.locator("#add").click()
                add_dialog = page.locator("#logAddDialog")
                expect(add_dialog).to_be_visible()
                expect(add_dialog.locator(".log-choice .log-icon")).to_have_count(3)
                expect(page.locator("#markColor")).to_be_hidden()
                add_dialog.locator('[value=both]').check()
                expect(page.locator("#markColor")).to_be_visible()
                assert add_dialog.evaluate("e=>e.scrollWidth<=e.clientWidth")
                expect(page.locator("#logAddConfirm")).to_have_text("確認")
                page.locator("#logAddConfirm").click()
                expect(add_dialog).to_be_hidden()
                expect(page.locator("#chips")).to_contain_text("Visitor")
                expect(page.locator("#legend [data-mark]")).to_have_count(1)
                page.locator("#logTools").click()
                tools_dialog = page.locator("#logToolsDialog")
                expect(tools_dialog).to_be_visible()
                assert tools_dialog.evaluate("e=>e.scrollWidth<=e.clientWidth")
                page.locator("#filterAnd").check()
                expect(page.locator("#filterMode")).to_have_text("AND")
                page.locator("#filterAnd").uncheck()
                page.locator("#reset").click()
                expect(tools_dialog).to_be_hidden()
                expect(page.locator("#chips button")).to_have_count(0)
                expect(page.locator("#legend [data-mark]")).to_have_count(1)
                page.locator("#legend [data-delete-mark]").click()
                page.locator("#query").fill("Visitor")
                page.locator("#query").press("Enter")
                expect(page.locator("#chips")).to_contain_text("Visitor")
                page.locator("#chips button").click()
                page.locator("#logTools").click()
                page.keyboard.press("Escape")
                expect(page.locator("#logTools")).to_be_focused()
                # Compact mobile menu includes the user-controlled full-permission switch.
                page.set_viewport_size({"width": 375, "height": 800})
                page.locator("#settingsToggle").click()
                expect(page.locator("#settingsMenu .settingRow")).to_have_count(4)
                toggle=page.get_by_role("switch",name="開放完全權限")
                expect(toggle).to_be_enabled()
                expect(toggle).to_have_attribute("aria-checked","false")
                # Confirmation follows an asynchronous policy read. Use one
                # listener and wait for each transition to settle before clicking
                # again; two once-listeners could handle the same native dialog.
                permission_decisions=[False,True]
                permission_dialogs=[]
                def handle_permission_dialog(dialog):
                    assert dialog.type=="confirm"
                    decision=permission_decisions.pop(0)
                    permission_dialogs.append(decision)
                    if decision:
                        dialog.accept()
                    else:
                        dialog.dismiss()
                page.on("dialog",handle_permission_dialog)
                try:
                    toggle.click()
                    expect(toggle).to_be_enabled()
                    assert permission_dialogs == [False]
                    expect(toggle).to_have_attribute("aria-checked","false")
                    toggle.click()
                    expect(toggle).to_have_attribute("aria-checked","true")
                    expect(toggle).to_be_enabled()
                    assert permission_dialogs == [False,True]
                    toggle.click()
                    expect(toggle).to_have_attribute("aria-checked","false")
                    expect(toggle).to_be_enabled()
                    assert not permission_decisions
                finally:
                    page.remove_listener("dialog",handle_permission_dialog)
                assert page.locator("#settingsMenu").bounding_box()['width'] <= 244
                assert page.locator("#logout").locator("xpath=..").get_attribute("id")=="settingsMenu"
                expect(page.locator("#settingsMenu")).to_have_class("open")
                expect(page.locator("#settingsToggle")).to_have_text("")
                expect(page.locator("#logout #profile")).to_have_text("visitor(1)")
                expect(page.locator("main > section:first-child > #metrics")).to_be_visible()
                expect(page.locator(".log-search #userTab")).to_be_visible()
                expect(page.locator(".log-search #systemTab")).to_be_visible()
                expect(page.locator(".log-search .searchhead #refresh")).to_be_visible()
                page.locator("#languageOpen").click()
                expect(page.locator("#languageDialog")).to_be_visible()
                expect(page.locator("[data-lang-choice]")).to_have_count(6)
                page.locator('[data-lang-choice="1"]').click()
                expect(page.locator("#userTab")).to_have_text("User log")
                expect(page.locator("#systemTab")).to_have_text("System log")
                expect(page.locator("#loadStatus")).to_have_text("Own system logs · Latest 250")
                expect(page.locator("#settingsToggle")).to_have_attribute("aria-label", "Settings")
                labels = [["使用者日誌","系統日誌"],["User log","System log"],["Journal utilisateur","Journal système"],["ユーザーログ","システムログ"],["Registro de usuario","Registro del sistema"],["उपयोगकर्ता लॉग","सिस्टम लॉग"]]
                permission_labels = ['本地文件 權限與掛載','Local files — Permissions & mounts','Fichiers locaux — Droits et montages','ローカルファイル — 権限とマウント','Archivos locales — Permisos y montajes','स्थानीय फ़ाइलें — अनुमतियाँ और माउंट']
                for index, language in [(2,"fr"),(3,"ja"),(4,"es"),(5,"hi"),(0,"zh-TW"),(1,"en")]:
                    page.locator("#settingsToggle").click()
                    page.locator("#languageOpen").click()
                    page.locator(f'[data-lang-choice="{index}"]').click()
                    expect(page.locator("html")).to_have_attribute("lang", language)
                    expect(page.locator("#userTab")).to_have_text(labels[index][0])
                    expect(page.locator("#systemTab")).to_have_text(labels[index][1])
                    assert page.locator(".logscope").evaluate(
                        "e=>Math.abs(e.children[0].offsetHeight-e.children[1].offsetHeight)<=1&&e.scrollWidth<=e.clientWidth")
                    page.locator("#add").click()
                    expect(page.locator("#logAddCancel .log-icon")).to_have_count(1)
                    expect(page.locator("#logAddConfirm .log-icon")).to_have_count(1)
                    assert page.locator("#logAddDialog").evaluate("e=>e.scrollWidth<=e.clientWidth")
                    page.locator("#logAddCancel").click()
                    expect(page.locator("#permissionNav")).to_have_attribute("aria-label",permission_labels[index])
                    expect(page.locator("#sidebar .brand-version")).to_have_text(release)
                    page.locator("#explorerToggle").click()
                    expand_command_group(page)
                    assert page.locator("#permissionNav .nav-copy").evaluate("e=>e.scrollWidth<=e.clientWidth")
                    page.locator("#explorerToggle").click()
                    expect(page).to_have_title("Cluster")
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                page.locator("#explorerToggle").click()
                expect(page.locator("#sidebar")).to_have_class("side open")
                expand_command_group(page)
                page.locator("#logNav").click(); page.locator('#explorerToggle').click()
                expect(page.locator("#explorerToggle")).to_have_attribute("aria-expanded","false")
                page.locator("#refresh").click()
                expect(page.locator("#rows")).to_contain_text("Visitor signed in.")
                page.locator("#settingsToggle").click()
                page.locator("#paletteOpen").click()
                logo=page.locator("#sidebar .portal-mark")
                original=logo.evaluate("e=>getComputedStyle(e).getPropertyValue('--portal-primary')")
                page.locator("#palGrid [data-preset='1']").click()
                changed=logo.evaluate("e=>getComputedStyle(e).getPropertyValue('--portal-primary')")
                # If preset 1 was already active, use the black preset.
                if changed == original:
                    page.locator("#palGrid [data-preset='0']").click()
                    changed=logo.evaluate("e=>getComputedStyle(e).getPropertyValue('--portal-primary')")
                assert changed != original
                assert page.locator('link[rel="icon"]').get_attribute("href")=="/assets/favicon.svg"
                page.locator("#palGrid [data-preset='6']").click()
                page.locator("#palClose").click()
                selected = page.evaluate("ClusterPalette.derive('#f7f4e6').vars")
                expect(page.locator("#systemTab")).to_have_css("background-color", selected["selected"])
                expect(page.locator("#systemTab")).to_have_css("color", selected["selected-fg"])
                assert selected["selected"] not in (selected["fg"], selected["bg"])
                expect(page.locator("#sidebar .brand-name")).to_have_css("color",selected["fg"])
                expect(page.locator("#sidebar .brand-version")).to_have_css("color",selected["muted"])
                page.locator("#explorerToggle").click()
                expand_command_group(page)
                page.locator("#permissionNav").click(); page.locator('#explorerToggle').click()
                expect(page.locator("#permissionNav")).to_have_css("background-color",selected["selected"])
                page.locator("#explorerToggle").click()
                expand_command_group(page)
                page.locator("#logNav").click(); page.locator('#explorerToggle').click()
                page.locator("#settingsToggle").click()
                page.locator("#languageOpen").click()
                expect(page.locator('[data-lang-choice="1"]')).to_have_css("background-color", selected["selected"])
                page.locator("#languageClose").click()
                page.locator("#settingsToggle").click()
                peer=context.new_page()
                peer.goto(origin + "/cloud/workspace")
                expect(peer.locator("#profile")).to_contain_text("visitor(1)")
                page.bring_to_front()
                page.locator("#logout").click()
                page.wait_for_url(origin + "/signin")
                peer.wait_for_url(origin + "/signin",timeout=8000)
                peer.close()
                # Language state is saved; select guest by stable selector.
                page.locator('a[href="#guest"]').click()
                page.locator("#guest .primaryAction").click()
                page.wait_for_url(origin + "/cloud/workspace")
                expect(page.locator("#profile")).to_contain_text("visitor(1)")
                assert not errors, errors
                browser.close()
            finally:
                server.terminate()
                server.wait(timeout=8)


if __name__ == "__main__":
    main()


