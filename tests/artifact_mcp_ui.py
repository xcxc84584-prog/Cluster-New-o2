"""Chromium MCP Artifact acceptance with real Worker/OAuth route and fixture database."""
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
MARKDOWN = "# MCP attachment\n\nOriginal bytes α\n"


def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key, cert = [str(Path(temp) / name) for name in ("key.pem", "cert.pem")]
        subprocess.run(["openssl", "req", "-newkey", "rsa:2048", "-nodes", "-x509", "-days", "1",
                        "-subj", "/CN=127.0.0.1", "-keyout", key, "-out", cert],
                       check=True, capture_output=True)
        server = subprocess.Popen(["node", str(ROOT/"tests/fixtures/oauth-ui.mjs"), key, cert],
                                  stdout=subprocess.PIPE, text=True)
        try:
            origin = server.stdout.readline().strip()
            assert origin
            browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE"))
            ctx = browser.new_context(ignore_https_errors=True, accept_downloads=True,
                                      viewport={"width": 1280, "height": 810})
            page = ctx.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.route("**/api/v1/chat", lambda r: r.fulfill(json={"output": {"used":0,"limit":100000}}))
            page.goto(origin+"/signin")
            page.get_by_role("link",name="Google 登入").click()
            page.wait_for_url(origin+"/cloud/workspace")
            page.locator("#navToggle").click(); page.locator("#chatNav").click()
            chat = page.frame_locator("#chatFrame")
            expect(chat.locator("body")).to_have_attribute("data-ready","true")
            chat.locator("#chatName").fill("MCP fixture room"); chat.locator("#chatName").press("Enter")

            def oauth(name):
                callback=origin+"/__fixture/client-callback"
                result=ctx.request.post(origin+"/oauth/register",data={"client_name":name,"redirect_uris":[callback]})
                assert result.status==201
                client=result.json()["client_id"]
                verifier=uuid4().hex+uuid4().hex
                challenge=base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
                popup=ctx.new_page()
                popup.goto(origin+"/oauth/authorize?"+urlencode({"client_id":client,"redirect_uri":callback,
                   "response_type":"code","code_challenge_method":"S256","code_challenge":challenge,
                   "resource":origin+"/mcp","state":"artifact-fixture"}))
                popup.locator("#allow").click()
                popup.wait_for_url(lambda url:url.startswith(callback))
                code=parse_qs(urlsplit(popup.url).query)["code"][0]
                popup.close()
                response=ctx.request.post(origin+"/oauth/token",form={"grant_type":"authorization_code",
                   "client_id":client,"redirect_uri":callback,"code":code,"code_verifier":verifier})
                assert response.ok
                return response.json()["access_token"]

            primary=oauth("MCP Artifact fixture")
            other=oauth("Separate WPS fixture")

            def invoke(token,args,tool="artifact_cli"):
                response=ctx.request.post(origin+"/mcp",headers={"Authorization":"Bearer "+token},
                    data={"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":tool,"arguments":args}})
                payload=response.json()
                if "error" in payload:return {"status":"ERROR","error":payload["error"].get("code")}
                return json.loads(payload["result"]["content"][0]["text"])

            no_grant=invoke(primary,{"command":"artifact md create --name rejected.md"})
            assert no_grant["status"]=="ERROR"
            page.locator("#navToggle").click(); page.locator("#wpsNav").click()
            page.locator(".wps-tabs [data-tab=settings]").click()
            control=lambda key:page.locator(f'[data-id="{key}"]')
            chosen=control("artifactSession").locator("option").filter(has_text="MCP Artifact fixture")
            expect(chosen).to_have_count(1,timeout=10000)
            control("artifactSession").select_option(chosen.get_attribute("value"))
            control("artifactAsk").click()
            expect(control("artifactConsent")).to_contain_text("MCP fixture room")
            control("artifactConsentConfirm").click()
            expect(control("artifactSecret")).to_be_visible(timeout=10000)
            grant=control("artifactGrantValue").input_value()
            assert len(grant)>30
            control("artifactDone").click()
            expect(control("artifactGrantValue")).to_have_value("")
            assert invoke(other,{"grant":grant,"command":"artifact md create --name unauthorized.md"})["status"]=="ERROR"

            def run(command,content=None,request_id=None):
                input={"grant":grant,"command":command,"request_id":request_id or str(uuid4())}
                if content is not None:input["content"]=content
                queued=invoke(primary,input)
                assert queued["status"] in {"QUEUED","CLAIMED","SUCCESS"}, queued
                task=queued["task_id"]
                assert invoke(primary,{"task_id":task},tool="wps")["status"]=="ERROR"
                end=monotonic()+20
                while monotonic()<end:
                    result=invoke(primary,{"grant":grant,"task_id":task})
                    if result["status"] not in {"QUEUED","CLAIMED","WAITING_FOR_PERMISSION","RUNNING"}:
                        assert result["status"]=="SUCCESS", result
                        return task,result
                    page.wait_for_timeout(100)
                raise AssertionError("Valid artifact task did not complete")

            request_id=str(uuid4())
            task,create=run("artifact md create --name Remote.md",request_id=request_id)
            retry,created=run("artifact md create --name Remote.md",request_id=request_id)
            artifact=create["artifact_id"]
            assert retry==task and artifact==created["artifact_id"]
            run(f"artifact md write --id {artifact} --content-ref content_inline",MARKDOWN)
            run(f"artifact md validate --id {artifact}")
            run(f"artifact md commit --id {artifact}")
            run(f"artifact md export --id {artifact} --target chat")

            page.locator("#navToggle").click();page.locator("#chatNav").click()
            card=chat.locator(".msgrow:not(.self) .attachment-card")
            expect(card).to_contain_text("Remote.md")
            with page.expect_download() as downloaded:
                card.get_by_role("button",name="下載").click()
            assert Path(downloaded.value.path()).read_bytes()==MARKDOWN.encode()

            # Changing room removes this tab's grant from its claim set.
            old=chat.locator("body").evaluate("el=>el.ownerDocument.defaultView.clusterArtifactBindingContext().roomId")
            chat.locator("#newChat").click()
            # Room switching finishes only after its encrypted claim/save.
            page.wait_for_function("""old=>{
                const context=document.querySelector('#chatFrame')?.contentWindow?.clusterArtifactBindingContext?.();
                return context && context.roomId!==old;
            }""",arg=old)
            chat.locator("#chatName").fill("Second fixture room");chat.locator("#chatName").press("Enter")
            queued=invoke(primary,{"grant":grant,"command":f"artifact md delete --id {artifact}","request_id":str(uuid4())})
            if queued["status"]=="QUEUED":
                page.wait_for_timeout(1700)
                result=invoke(primary,{"grant":grant,"task_id":queued["task_id"]})
                assert result["status"] in {"QUEUED","ERROR"} and "artifact" not in result
            else:
                assert queued["status"]=="ERROR"
            expect(chat.locator(".attachment-card")).to_have_count(0)
            audit=page.evaluate("()=>Object.keys(localStorage).filter(k=>k.startsWith('cluster-o2:user-log:')).map(k=>localStorage.getItem(k)).join('')")
            assert '"source_channel":"mcp"' in audit and "Original bytes" not in audit and grant not in audit
            assert not errors, errors
            browser.close()
        finally:
            server.terminate();server.wait(timeout=10)


if __name__=="__main__":
    main()
