"""Explicitly approved real Responses API acceptance, skipped by default."""

import hashlib
import json
import os
from pathlib import Path
from queue import Queue
import re
import secrets
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread

ROOT = Path(__file__).resolve().parents[1]
FLOW = ("create", "write", "append", "validate", "commit", "export")
NAME = "Artifact live acceptance.md"
FIRST = "# Artifact live acceptance\n\n| Key | Value |\n|---|---|\n| Status | OK |\n"
LAST = "\n## Closing\n\nGenerated via the Artifact CLI.\n"
EXPECTED = (FIRST+LAST).encode()


class AcceptanceError(Exception):
    """Message is a fixed stage code, never data from the browser/provider."""


def require(ok, code):
    if not ok:
        raise AcceptanceError(code)


def validate_summary(summary, artifact_events, downloaded):
    expected = ["artifact md "+x for x in FLOW]
    require(summary["version"] == "V23", "WRONG_WORKER_VERSION")
    require(summary["proof"] == list(FLOW), "UNEXPECTED_FIXTURE_CONTRACT")
    require(
        len(FLOW)+1 <= summary["streams"] <= 10 and summary["confirmed"] == summary["streams"],
        "MISSING_TLS_PROVIDER_REQUEST_EVIDENCE",
    )
    provider_events = summary["providerEvents"]
    require(len(provider_events) == summary["streams"], "MISSING_PROVIDER_COMPLETION_AUDIT")
    require(all(x["status"] == "SUCCESS" for x in provider_events), "PROVIDER_STREAM_FAILED")
    results = summary["results"]
    require([x["command"] for x in results] == expected, "ARTIFACT_COMMAND_SEQUENCE")
    require(all(x["status"] == "SUCCESS" and x["artifact_id"] == results[0]["artifact_id"]
                for x in results) and results[0]["artifact_id"], "ARTIFACT_TOOL_RESULT_FAILED")
    commits = results[-2:]
    digest = hashlib.sha256(downloaded).hexdigest()
    require(all(x["version"] == 1 and x["size"] == len(downloaded) and x["sha256"] == digest
                for x in commits), "DOWNLOAD_DIFFERS_FROM_COMMIT")
    ends = [x for x in artifact_events if x["event"] == "ARTIFACT_END"]
    starts = {x["operation"]:x for x in artifact_events if x["event"] == "ARTIFACT_START"}
    require(len(starts) == len(ends) == len(expected), "MISSING_ARTIFACT_AUDIT")
    require([x["command"] for x in ends] == expected, "ARTIFACT_AUDIT_SEQUENCE")
    require(all(x["status"] == "SUCCESS" and x["source"] == "chat" and
                x["id"] == results[0]["artifact_id"] and
                starts.get(x["operation"],{}).get("command") == x["command"] and
                starts.get(x["operation"],{}).get("task") == x["task"] and x["task"]
                for x in ends), "ARTIFACT_AUDIT_MISMATCH")
    return summary["confirmed"]


def run_browser(browser, origin, bootstrap, expect):
    context = browser.new_context(
        ignore_https_errors=True, accept_downloads=True, viewport={"width": 420, "height": 820}
    )
    errors = []
    try:
        session = context.request.post(origin+"/__live/session", headers={"x-fixture-bootstrap": bootstrap})
        require(session.ok and session.json()["version"] == "V23", "SYNTHETIC_SESSION_FAILED")
        page = context.new_page()
        page.on("pageerror", lambda _: errors.append(1))
        page.goto(origin+"/cloud/workspace")
        # Limit this synthetic actor to the authorized Artifact workflow.
        page.evaluate("""async()=>{
          const res=await fetch('/api/v1/auth/session',{method:'POST'});
          const {output:actor}=await res.json();
          if(!res.ok||!actor?.id)throw Error('SYNTHETIC_ACTOR_UNAVAILABLE');
          const {createPolicy}=await import('/assets/command-core/policy.mjs');
          createPolicy({storage:localStorage,actorId:JSON.stringify([actor.kind||'google',actor.id])}).setRule('wps','DENY',true);
        }""")
        page.locator("#explorerToggle").click()
        page.locator("#chatNav").click(); page.locator('#explorerToggle').click()
        page.evaluate('''()=>{const l=document.querySelector("#lang");l.value="1";l.dispatchEvent(new Event("change"))}''')
        frame = page.frame_locator("#chatFrame")
        expect(frame.locator("body")).to_have_attribute("data-ready", "true")
        prompt = (
            "Perform a synthetic attachment acceptance test. Use artifact_cli only, exactly six sequential tool "
            "commands: create, write, append, validate, commit, export. Do not issue WPS or other tools, do not "
            "simulate the calls or add a code fence. Create --name "+json.dumps(NAME)+
            ". Use the artifact_id returned by create for every next command. Write the decoded JSON text "
            "in the structured content argument, with --content-ref content_inline: "+json.dumps(FIRST)+
            ". Then append exactly the decoded JSON text with --content-ref content_inline: "+json.dumps(LAST)+
            ". Preserve all line breaks including each trailing newline. Validate, commit, and export --target chat. "
            "For the other four calls pass content:null. After successful export, briefly confirm."
        )
        frame.locator("#msg").fill(prompt)
        frame.locator("#send").click()
        card=frame.locator(".msgrow:not(.self) .attachment-card").filter(has_text=NAME)
        expect(card).to_have_count(1, timeout=300_000)
        expect(card.locator(".attachment-badge")).to_have_text("MD")
        expect(frame.locator(".runhead")).to_contain_text("Completed", timeout=190_000)
        card.locator("button.attachment-hit").click()
        expect(frame.locator("dialog.mdv")).to_be_visible()
        with page.expect_download() as download:
            frame.locator("#mdv-download").click()
        initial = Path(download.value.path()).read_bytes()
        require(download.value.suggested_filename == NAME and initial == EXPECTED, "UNEXPECTED_DOWNLOAD")
        page.reload()
        expect(card).to_have_count(1, timeout=20_000)
        card.locator("button.attachment-hit").click()
        expect(frame.locator("dialog.mdv")).to_be_visible()
        with page.expect_download() as reloaded:
            frame.locator("#mdv-download").click()
        after=Path(reloaded.value.path()).read_bytes()
        require(reloaded.value.suggested_filename == NAME and after == initial, "INDEXEDDB_RELOAD_MISMATCH")
        expect(frame.locator("#mdv-preview h1")).to_have_text("Artifact live acceptance")
        events=page.evaluate("""()=>{
          const keys=Object.keys(localStorage).filter(k=>k.startsWith('cluster-o2:user-log:'));
          const record=JSON.parse(localStorage.getItem(keys[0])||'null');
          return (record?.events||[]).map(x=>record.bodies[x.body]).filter(e=>e?.plugin_id==='artifact')
            .map(e=>({event:e.event_type,operation:e.operation_id,task:e.task_id,
              command:e.attributes?.command,status:e.status,source:e.attributes?.source_channel,
              id:e.attributes?.artifact_id}));
        }""")
        summary=context.request.get(origin+"/__live/summary")
        require(summary.ok and not errors, "BROWSER_OR_SUMMARY_ERROR")
        return validate_summary(summary.json(), events, after)
    finally:
        context.close()


def main():
    if os.environ.get("O2_RUN_REAL_PROVIDER") != "approved":
        print("SKIP: real-provider acceptance requires explicit operator approval and a dedicated key.")
        return 0
    key = os.environ.pop("O2_LIVE_OPENAI_API_KEY", "")
    model = os.environ.get("O2_LIVE_OPENAI_MODEL","")
    if (
        not key or key.strip() != key or len(key)>1024 or "\r" in key or "\n" in key
        or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", model)
        or not (ROOT/"backend"/"dist"/"workspace.html").is_file()
        or os.environ.get("NODE_TLS_REJECT_UNAUTHORIZED")=="0"
    ):
        print("FAIL: CONFIGURATION (approved project key, model, build, and normal TLS required).", file=sys.stderr)
        return 2
    stage="BROWSER_IMPORT"
    try:
        from playwright.sync_api import expect, sync_playwright
        with TemporaryDirectory(prefix="o2-live-artifact-") as tmp, sync_playwright() as p:
            stage="EPHEMERAL_TLS"
            cert,key_file=(Path(tmp)/n for n in ("cert.pem","key.pem"))
            subprocess.run(["openssl","req","-newkey","rsa:2048","-nodes","-x509","-days","1",
                            "-subj","/CN=127.0.0.1","-keyout",str(key_file),"-out",str(cert)],
                           check=True, stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            stage="SYNTHETIC_WORKER_START"
            bootstrap=secrets.token_hex(32)
            # The key is inherited only through the server process environment, never argv.
            env={**os.environ,"O2_LIVE_BOOTSTRAP":bootstrap,"O2_LIVE_OPENAI_API_KEY":key}
            for setting in ("NODE_OPTIONS","NODE_EXTRA_CA_CERTS","NODE_DEBUG","NODE_DEBUG_NATIVE","DEBUG"):
                env.pop(setting,None)
            server=subprocess.Popen(["node",str(ROOT/"tests/fixtures/live-artifact-worker.mjs"),str(key_file),str(cert)],
                                    env=env,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True)
            try:
                queue=Queue()
                Thread(target=lambda: queue.put(server.stdout.readline().strip()),daemon=True).start()
                origin=queue.get(timeout=20)
                require(re.fullmatch(r"https://127\.0\.0\.1:[1-9][0-9]{0,4}",origin),"SYNTHETIC_WORKER_ORIGIN")
                stage="LIVE_BROWSER_ACCEPTANCE"
                browser=p.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE"))
                try:
                    requests=run_browser(browser,origin,bootstrap,expect)
                finally:
                    browser.close()
            finally:
                if server.poll() is None:
                    server.terminate()
                try:
                    server.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait(timeout=5)
            print(f"PASS: {requests} confirmed Responses requests; six Artifact operations; "
                  "same committed Markdown bytes before and after reload.")
        return 0
    except AcceptanceError as exc:
        print("FAIL: "+str(exc)+".",file=sys.stderr)
    except Exception as exc:
        # Playwright failure detail can include DOM text. Never print it here.
        print(f"FAIL: {stage} ({type(exc).__name__}).",file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
