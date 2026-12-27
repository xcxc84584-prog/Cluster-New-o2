"""Playwright E2E tests for Chat V18 composer, live injection, pause/resume, progress bar, and starlight rim."""
import base64
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/j0sAAAAASUVORK5CYII="
)

FIXTURE = r"""(() => {
 const state = {
  failRoomWrite: false,
  toolGate: null,
  toolCalls: 0,
  modelRequests: [],
  mode: 'single',
  releaseTool: null,
  pauseMode: false,
 };
 window.v18Fixture = state;
 const originalFetch = window.fetch.bind(window);
 const origPut = IDBObjectStore.prototype.put;
 IDBObjectStore.prototype.put = function(...args) {
  if (this.name === 'rooms' && window.top.v18Fixture.failRoomWrite) {
   const req = { error: new DOMException('Simulated storage error', 'QuotaExceededError'), onerror: null, onsuccess: null };
   throw new DOMException('Simulated storage error', 'QuotaExceededError');
  }
  return origPut.apply(this, args);
 };

 // Wait for a controllable gate inside tool execution via global fetch interception?
 // Tools hit /api/v1/wps or client-side core; we intercept /api/v1/chat to control model rounds.
 const sse = events => events.map(e => 'data: ' + (typeof e === 'string' ? e : JSON.stringify(e)) + '\n\n').join('');
 window.fetch = async (input, init) => {
  if (typeof input !== 'string' || !input.endsWith('/api/v1/chat')) return originalFetch(input, init);
  const body = JSON.parse(init.body);
  if (body.op === 'quota') return Response.json({ output: { used: 0, limit: 100000, modelId: 'v18-fixture' } });
  if (body.op === 'verify') return Response.json({ output: { ok: true, modelId: body.modelId || 'v18-fixture' } });
  if (body.op === 'cancel') return Response.json({ output: { cancelled: true } });
  if (body.op !== 'stream') return originalFetch(input, init);

  state.modelRequests.push({
   taskId: body.taskId,
   round: body.round,
   messages: body.messages,
   contexts: body.contexts,
  });

  if (state.mode === 'tool_inject' && body.round === 1) {
   // Return 2 tool calls; the first executes a slow command (controlled via gate below).
   const c1 = { index: 0, id: 'call_v18_1', function: { name: 'wps', arguments: JSON.stringify({ command: 'wps direct system status' }) } };
   const c2 = { index: 1, id: 'call_v18_2', function: { name: 'wps', arguments: JSON.stringify({ command: 'wps direct mount list' }) } };
   const payload = sse([
    { choices: [{ delta: { tool_calls: [c1, c2] }, finish_reason: 'tool_calls' }], providerItems: [
     { type: 'function_call', id: 'fc_1', call_id: 'call_v18_1', name: 'wps', arguments: c1.function.arguments },
     { type: 'function_call', id: 'fc_2', call_id: 'call_v18_2', name: 'wps', arguments: c2.function.arguments },
    ] },
    { usage: { prompt_tokens: 20, completion_tokens: 10 }, choices: [] },
    '[DONE]',
   ]);
   return new Response(payload, { headers: { 'Content-Type': 'text/event-stream' } });
  }

  if (state.mode === 'tool_inject' && body.round === 2) {
   const outs = body.messages.filter(m => m.role === 'tool');
   const lastUser = [...body.messages].reverse().find(m => m.role === 'user');
   const text = 'Round 2 adopted: ' + (lastUser ? (typeof lastUser.content === 'string' ? lastUser.content : JSON.stringify(lastUser.content)) : 'none') + ' | outs=' + outs.length;
   const enc = new TextEncoder();
   const stream = new ReadableStream({
    start(ctrl) {
     ctrl.enqueue(enc.encode(sse([{ choices: [{ delta: { content: text }, finish_reason: 'stop' }] }])));
     setTimeout(() => {
      ctrl.enqueue(enc.encode(sse([{ usage: { prompt_tokens: 25, completion_tokens: 12 }, choices: [] }, '[DONE]'])));
      ctrl.close();
     }, 80);
    },
   });
   return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  }

  if (state.mode === 'pause_resume' && body.round === 1) {
   const c1 = { index: 0, id: 'call_p1', function: { name: 'wps', arguments: JSON.stringify({ command: 'wps direct system status' }) } };
   const c2 = { index: 1, id: 'call_p2', function: { name: 'wps', arguments: JSON.stringify({ command: 'wps direct mount list' }) } };
   return new Response(sse([
    { choices: [{ delta: { tool_calls: [c1, c2] }, finish_reason: 'tool_calls' }], providerItems: [
     { type: 'function_call', id: 'fcp_1', call_id: 'call_p1', name: 'wps', arguments: c1.function.arguments },
     { type: 'function_call', id: 'fcp_2', call_id: 'call_p2', name: 'wps', arguments: c2.function.arguments },
    ] },
    { usage: { prompt_tokens: 15, completion_tokens: 8 }, choices: [] },
    '[DONE]',
   ]), { headers: { 'Content-Type': 'text/event-stream' } });
  }

  if (state.mode === 'pause_resume' && body.round === 2) {
   return new Response(sse([
    { choices: [{ delta: { content: 'Resumed task completed' }, finish_reason: 'stop' }] },
    { usage: { prompt_tokens: 18, completion_tokens: 9 }, choices: [] },
    '[DONE]',
   ]), { headers: { 'Content-Type': 'text/event-stream' } });
  }

  if (state.mode === 'slow_text') {
   const enc = new TextEncoder();
   const stream = new ReadableStream({
    start(ctrl) {
     ctrl.enqueue(enc.encode(sse([{ choices: [{ delta: { content: 'Working...' } }] }])));
     state.finishSlowText = () => {
      ctrl.enqueue(enc.encode(sse([{ choices: [{ delta: { content: ' Done.' }, finish_reason: 'stop' }] }, { usage: { prompt_tokens: 10, completion_tokens: 5 }, choices: [] }, '[DONE]'])));
      ctrl.close();
     };
     init.signal?.addEventListener('abort', () => { try { ctrl.error(init.signal.reason); } catch {} }, { once: true });
    },
   });
   return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  }

  if (state.mode === 'dynamic_live_adopt' && body.round === 1) {
   const c1 = { index: 0, id: 'call_ad_1', function: { name: 'wps', arguments: JSON.stringify({ command: 'wps direct system status' }) } };
   const c2 = { index: 1, id: 'call_ad_2', function: { name: 'wps', arguments: JSON.stringify({ command: 'wps direct mount list' }) } };
   return new Response(sse([
    { choices: [{ delta: { tool_calls: [c1, c2] }, finish_reason: 'tool_calls' }], providerItems: [
     { type: 'function_call', id: 'fc_ad_1', call_id: 'call_ad_1', name: 'wps', arguments: c1.function.arguments },
     { type: 'function_call', id: 'fc_ad_2', call_id: 'call_ad_2', name: 'wps', arguments: c2.function.arguments },
    ] },
    { usage: { prompt_tokens: 10, completion_tokens: 5 }, choices: [] },
    '[DONE]',
   ]), { headers: { 'Content-Type': 'text/event-stream' } });
  }

  if (state.mode === 'dynamic_live_adopt' && body.round === 2) {
   const enc = new TextEncoder();
   const stream = new ReadableStream({
    start(ctrl) {
     ctrl.enqueue(enc.encode(sse([{ choices: [{ delta: { content: 'Advancing...' } }] }])));
     state.finishAdoptR2 = () => {
      const c3 = { index: 0, id: 'call_ad_3', function: { name: 'wps', arguments: JSON.stringify({ command: 'wps direct system status' }) } };
      ctrl.enqueue(enc.encode(sse([
       { choices: [{ delta: { tool_calls: [c3] }, finish_reason: 'tool_calls' }], providerItems: [
        { type: 'function_call', id: 'fc_ad_3', call_id: 'call_ad_3', name: 'wps', arguments: c3.function.arguments },
       ] },
       { usage: { prompt_tokens: 10, completion_tokens: 5 }, choices: [] },
       '[DONE]',
      ])));
      ctrl.close();
     };
    },
   });
   return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  }

  if (state.mode === 'dynamic_live_adopt' && body.round === 3) {
   const enc = new TextEncoder();
   const stream = new ReadableStream({
    start(ctrl) {
     ctrl.enqueue(enc.encode(sse([{ choices: [{ delta: { content: 'Evaluating...' } }] }])));
     setTimeout(() => {
      const c4 = { index: 0, id: 'call_ad_4', function: { name: 'wps', arguments: JSON.stringify({ command: 'wps direct mount list' }) } };
      ctrl.enqueue(enc.encode(sse([
       { choices: [{ delta: { tool_calls: [c4] }, finish_reason: 'tool_calls' }], providerItems: [
        { type: 'function_call', id: 'fc_ad_4', call_id: 'call_ad_4', name: 'wps', arguments: c4.function.arguments },
       ] },
       { usage: { prompt_tokens: 10, completion_tokens: 5 }, choices: [] },
       '[DONE]',
      ])));
      ctrl.close();
     }, 400);
    },
   });
   return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  }

  if (state.mode === 'dynamic_live_adopt' && body.round === 4) {
   const enc = new TextEncoder();
   const stream = new ReadableStream({
    start(ctrl) {
     ctrl.enqueue(enc.encode(sse([{ choices: [{ delta: { content: 'Recalibrating...' } }] }])));
     state.finishAdoptR4 = () => {
      ctrl.enqueue(enc.encode(sse([
       { choices: [{ delta: { content: ' Adopted and complete.' }, finish_reason: 'stop' }] },
       { usage: { prompt_tokens: 12, completion_tokens: 6 }, choices: [] },
       '[DONE]',
      ])));
      ctrl.close();
     };
    },
   });
   return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  }

  if (state.mode === 'dynamic_rework' && body.round === 1) {
   const c1 = { index: 0, id: 'call_rw_1', function: { name: 'wps', arguments: JSON.stringify({ command: 'wps direct system status' }) } };
   return new Response(sse([
    { choices: [{ delta: { tool_calls: [c1] }, finish_reason: 'tool_calls' }], providerItems: [
     { type: 'function_call', id: 'fc_rw_1', call_id: 'call_rw_1', name: 'wps', arguments: c1.function.arguments },
    ] },
    { usage: { prompt_tokens: 10, completion_tokens: 5 }, choices: [] },
    '[DONE]',
   ]), { headers: { 'Content-Type': 'text/event-stream' } });
  }

  if (state.mode === 'dynamic_rework' && body.round === 2) {
   const enc = new TextEncoder();
   const stream = new ReadableStream({
    start(ctrl) {
     ctrl.enqueue(enc.encode(sse([{ choices: [{ delta: { content: 'Checking...' } }] }])));
     setTimeout(() => {
      const c2 = { index: 0, id: 'call_rw_2', function: { name: 'wps', arguments: JSON.stringify({ command: 'wps direct validate fixture' }) } };
      ctrl.enqueue(enc.encode(sse([
       { choices: [{ delta: { tool_calls: [c2] }, finish_reason: 'tool_calls' }], providerItems: [
        { type: 'function_call', id: 'fc_rw_2', call_id: 'call_rw_2', name: 'wps', arguments: c2.function.arguments },
       ] },
       { usage: { prompt_tokens: 10, completion_tokens: 5 }, choices: [] },
       '[DONE]',
      ])));
      ctrl.close();
     }, 500);
    },
   });
   return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  }

  if (state.mode === 'dynamic_rework' && body.round === 3) {
   const enc = new TextEncoder();
   const stream = new ReadableStream({
    start(ctrl) {
     ctrl.enqueue(enc.encode(sse([{ choices: [{ delta: { content: 'Reworking...' } }] }])));
     state.finishReworkR2 = () => {
      ctrl.enqueue(enc.encode(sse([
       { choices: [{ delta: { content: ' Fixed.' }, finish_reason: 'stop' }] },
       { usage: { prompt_tokens: 10, completion_tokens: 5 }, choices: [] },
       '[DONE]',
      ])));
      ctrl.close();
     };
    },
   });
   return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  }

  return new Response(sse([
   { choices: [{ delta: { content: 'Fixture OK' }, finish_reason: 'stop' }] },
   { usage: { prompt_tokens: 10, completion_tokens: 5 }, choices: [] },
   '[DONE]',
  ]), { headers: { 'Content-Type': 'text/event-stream' } });
 };
})();"""

CONTRAST_JS = r"""(fg, bg) => {
 const parse = c => {
  const m = c.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
  if (!m) return null;
  return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
 };
 const lum = ({r, g, b}) => {
  const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
 };
 const a = parse(fg), b = parse(bg);
 if (!a || !b || b.a < 0.99) return 0;
 const l1 = lum(a), l2 = lum(b);
 return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}"""


def open_chat(page, origin):
    page.goto(origin + "/signin")
    page.get_by_role("link", name="Google 登入").click()
    page.wait_for_url(origin + "/cloud/workspace")
    page.locator("#explorerToggle").click()
    page.locator("#chatNav").click()
    page.locator("#explorerToggle").click()
    f = page.frame_locator("#chatFrame")
    expect(f.locator("body")).to_have_attribute("data-ready", "true")
    return f


def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key, cert = [str(Path(temp) / x) for x in ("key.pem", "cert.pem")]
        png_path = Path(temp) / "sample.png"
        md_path = Path(temp) / "notes.md"
        png_path.write_bytes(PNG_1X1)
        md_path.write_text("# Hello V18\n", encoding="utf-8")
        subprocess.run(
            ["openssl", "req", "-newkey", "rsa:2048", "-nodes", "-x509", "-days", "1",
             "-subj", "/CN=127.0.0.1", "-keyout", key, "-out", cert],
            check=True,
            capture_output=True,
        )
        server = subprocess.Popen(
            ["node", str(ROOT / "tests/fixtures/oauth-ui.mjs"), key, cert],
            stdout=subprocess.PIPE,
            text=True,
        )
        try:
            origin = server.stdout.readline().strip()
            browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE"))
            context = browser.new_context(
                ignore_https_errors=True,
                viewport={"width": 375, "height": 667},
                is_mobile=True,
                has_touch=True,
            )
            context.add_init_script(FIXTURE)
            page = context.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            f = open_chat(page, origin)

            # 1. Unified composer structure, responsive viewports, auto-height & internal scroll.
            for vp in ({"width": 375, "height": 667}, {"width": 768, "height": 1024}, {"width": 1280, "height": 800}):
                page.set_viewport_size(vp)
                page.wait_for_timeout(80)
                metrics = f.locator("body").evaluate("""() => {
                  const card = document.getElementById('composerCard');
                  const pending = document.getElementById('pending');
                  const compose = card.querySelector('.compose');
                  const plus = document.getElementById('plus').getBoundingClientRect();
                  const send = document.getElementById('send').getBoundingClientRect();
                  const msg = document.getElementById('msg').getBoundingClientRect();
                  return {
                    pendingInside: card.contains(pending),
                    composeInside: card.contains(compose),
                    noHScroll: document.body.scrollWidth <= window.innerWidth,
                    composeNoScroll: compose.scrollWidth === compose.clientWidth,
                    msgBetween: msg.left >= plus.right && msg.right <= send.left,
                    bottomAligned: Math.abs(plus.bottom - send.bottom) <= 1,
                    noParticles: document.querySelectorAll('canvas.starfield,.particle,.bubble,.starfield').length === 0,
                  };
                }""")
                assert all(metrics.values()), f"viewport {vp} failed: {metrics}"

            page.set_viewport_size({"width": 375, "height": 667})
            # Auto-grow and internal scroll after max height.
            f.locator("#msg").fill("\n".join(f"Line {i} sample text" for i in range(18)))
            # The composer measures its auto-height on requestAnimationFrame.
            # Wait for the actual overflow mode before sampling layout metrics.
            expect(f.locator("#msg")).to_have_css("overflow-y", "auto")
            scroll_info = f.locator("#msg").evaluate("""el => {
              const card = document.getElementById('composerCard');
              const plus = document.getElementById('plus').getBoundingClientRect();
              const send = document.getElementById('send').getBoundingClientRect();
              const cardRect = card.getBoundingClientRect();
              return {
                overflowY: getComputedStyle(el).overflowY,
                scrollable: el.scrollHeight > el.clientHeight,
                plusPinnedBottom: Math.abs(cardRect.bottom - plus.bottom) <= 12,
                sendPinnedBottom: Math.abs(cardRect.bottom - send.bottom) <= 12,
              };
            }""")
            assert scroll_info["overflowY"] == "auto" and scroll_info["scrollable"], scroll_info
            assert scroll_info["plusPinnedBottom"] and scroll_info["sendPinnedBottom"], scroll_info
            f.locator("#msg").fill("")
            print("V18 S1: unified composer, responsive viewports, auto-height, pinned buttons OK")

            # 2. Multi-attachment inside composer card (Cluster native stacked .attachment-group) + pure-attachment send.
            f.locator("#attachInput").set_input_files([str(png_path), str(md_path)])
            expect(f.locator("#composerCard #pending .attachment-group")).to_have_count(1)
            expect(f.locator("#composerCard #pending .attachment-group")).to_contain_text("2")
            # Send pure attachments (no text) on web mode (saved locally).
            f.locator("#send").click()
            expect(f.locator("#composerCard #pending")).to_be_empty()
            expect(f.locator(".msgrow.self .attachment-group").first).to_be_visible()
            print("V18 S1/S2: attachments inside card & pure-attachment send OK")

            # 3. Dynamic Send/Stop switching + live injection during slow stream/tool + 100% completion hide.
            # Bind a mock BYOK key in local room state? We already intercept /api/v1/chat for op=verify & op=stream,
            # so let's configure Web model (already default) or test slow_text live switching!
            page.evaluate("() => { v18Fixture.mode = 'slow_text'; }")
            f.locator("#msg").fill("Start task")
            f.locator("#send").click()
            expect(f.locator("#send")).to_have_attribute("data-mode", "stop")
            expect(f.locator("#taskProgressWrap")).to_be_visible()
            # Zero text above bar; integer % only inside bar.
            bar_check = f.locator("#taskProgressWrap").evaluate("""wrap => {
              const bar = document.getElementById('taskProgressBar');
              const pct = document.getElementById('taskProgressPct');
              const card = document.getElementById('composerCard');
              return {
                wrapTextEqualsPct: wrap.textContent.trim() === pct.textContent.trim(),
                pctMatches: /^\\d+%$/.test(pct.textContent.trim()),
                pctNum: parseInt(pct.textContent, 10),
                starlight: card.dataset.starlight,
              };
            }""")
            assert bar_check["wrapTextEqualsPct"] and bar_check["pctMatches"], bar_check
            assert bar_check["pctNum"] <= 99 and bar_check["starlight"] == "running", bar_check
            for width in (375,768,1280,1920):
                page.set_viewport_size({"width":width,"height":800})
                fit=f.locator("#composerRim").evaluate("""async svg=>{
                  await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
                  const card=document.getElementById('composerCard').getBoundingClientRect();
                  const line=svg.querySelector('.rim-comet').getBoundingClientRect();
                  return {left:Math.abs(line.left-card.left),top:Math.abs(line.top-card.top),right:Math.abs(line.right-card.right),bottom:Math.abs(line.bottom-card.bottom)};
                }""")
                assert max(fit.values())<=2, (width,fit)
            page.set_viewport_size({"width":375,"height":667})

            # Typing immediately switches Stop -> Send (live inject).
            f.locator("#msg").fill("Additional live requirement")
            expect(f.locator("#send")).to_have_attribute("data-mode", "send")
            expect(f.locator("#send")).to_have_attribute("data-live-inject", "true")

            # Check palette contrast on #taskProgressPct across light/dark/custom themes while bar is visible.
            palettes = [
                {"bg": "#f8f7e9", "fg": "#3d352d", "panel": "#f0eee0", "hover": "#e5e2d0", "selected": "#d8d3be", "control-border": "#908675", "accent": "#2d6a8e"},
                {"bg": "#15171e", "fg": "#f2f4f8", "panel": "#1f2330", "hover": "#2b3042", "selected": "#38405a", "control-border": "#606a85", "accent": "#7aa2f7"},
                {"bg": "#fff3e6", "fg": "#2b1d12", "panel": "#ffe8d1", "hover": "#f5d6b8", "selected": "#e8c29e", "control-border": "#997050", "accent": "#c05621"},
            ]
            for pal in palettes:
                ratio = f.locator("body").evaluate("""(body, pal) => {
                  const win = body.ownerDocument.defaultView;
                  win.clusterChatTheme('zh', pal);
                  const pct = body.ownerDocument.getElementById('taskProgressPct');
                  const cs = win.getComputedStyle(pct);
                  const toRgba = c => {
                    const m = c.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([0-9.]+))?\\)/);
                    return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]] : [255,255,255,1];
                  };
                  const parseAny = c => {
                    const canvas = body.ownerDocument.createElement('canvas');
                    canvas.width = canvas.height = 1;
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = getComputedStyle(body).backgroundColor;
                    ctx.fillRect(0, 0, 1, 1);
                    ctx.fillStyle = c;
                    ctx.fillRect(0, 0, 1, 1);
                    const d = ctx.getImageData(0, 0, 1, 1).data;
                    return [d[0], d[1], d[2]];
                  };
                  const lum = ([r, g, b]) => {
                    const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
                    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
                  };
                  const l1 = lum(toRgba(cs.color));
                  const l2 = lum(parseAny(cs.backgroundColor));
                  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
                }""", pal)
                assert ratio >= 4.5, f"progress pct contrast too low for {pal}: {ratio}"

            # Queue live follow-up; draft clears, button switches back to stop, progress does NOT drop.
            pct_before = int(f.locator("#taskProgressPct").inner_text().rstrip("%"))
            f.locator("#send").click()
            expect(f.locator("#msg")).to_have_value("")
            expect(f.locator("#send")).to_have_attribute("data-mode", "stop")
            expect(f.locator(".msgrow.self").last).to_have_attribute("data-live-status", "PENDING")
            pct_after = int(f.locator("#taskProgressPct").inner_text().rstrip("%"))
            assert pct_after >= pct_before, f"progress dropped on live injection: {pct_before} -> {pct_after}"

            # Complete initial text round; queued live follow-up auto-continues into round 2 and finishes!
            page.evaluate("() => { v18Fixture.mode = 'single'; v18Fixture.finishSlowText?.(); }")
            expect(f.locator(".msgrow:not(.self) .markdown").last).to_have_text("Fixture OK")
            expect(f.locator("#taskProgressWrap")).to_be_hidden()
            has_starlight = f.locator("#composerCard").evaluate("el => el.hasAttribute('data-starlight')")
            assert not has_starlight, "starlight rim must be removed after task completes"
            reqs = page.evaluate("() => v18Fixture.modelRequests.length")
            assert reqs == 2, f"expected continuation round for late live injection, got {reqs}"
            print("V18 S2/S3/S4/S5/S6: dynamic switch, live injection, palette contrast, completion hide OK")

            # 4. Mobile visualViewport keyboard-open check keeps composer visible.
            kb_ok = f.locator("body").evaluate("""() => {
              const doc = document;
              const body = doc.body;
              body.setAttribute('data-keyboard-open', 'true');
              doc.documentElement.style.setProperty('--chat-vh', '380px');
              const card = doc.getElementById('composerCard').getBoundingClientRect();
              const send = doc.getElementById('send').getBoundingClientRect();
              const plus = doc.getElementById('plus').getBoundingClientRect();
              const ok = card.bottom <= 381 && send.bottom <= 381 && plus.bottom <= 381 && send.top >= 0;
              body.removeAttribute('data-keyboard-open');
              doc.documentElement.style.removeProperty('--chat-vh');
              return ok;
            }""")
            assert kb_ok, "composer must remain visible when mobile software keyboard shrinks viewport"
            print("V18 S1: mobile keyboard viewport adaptation OK")

            # 5. Library view hides #composerShell cleanly.
            f.locator("#plus").click()
            f.locator("#tools button").filter(has_text="聊天室").click()
            f.locator("#tools button").filter(has_text="圖片庫").click()
            expect(f.locator("#composerShell")).to_be_hidden()
            f.locator("#tools button").filter(has_text="聊天室").click()
            expect(f.locator("#composerShell")).to_be_visible()

            # 6. Prefers-reduced-motion disables starlight SVG rim animation cleanly.
            page.emulate_media(reduced_motion="reduce")
            page.evaluate("() => { v18Fixture.mode = 'slow_text'; }")
            f.locator("#msg").fill("Reduced motion check")
            f.locator("#send").click()
            expect(f.locator("#taskProgressWrap")).to_be_visible()
            rim_display = f.locator("#composerRim").evaluate("el => getComputedStyle(el).display")
            assert rim_display == "none", f"expected rim hidden under reduced motion, got {rim_display}"
            f.locator("#send").click()  # Stop task cleanly.
            expect(f.locator("#taskProgressWrap")).to_be_hidden()
            print("V18 S5/S6: library hide & reduced-motion OK")

            # 7. Reload restores PAUSED checkpoint with frozen progress bar & starlight.
            page.evaluate("""async () => {
              const actor = (await (await fetch('/api/v1/auth/session', { method: 'POST' })).json()).output;
              const { openChatStore } = await import('/assets/chat/storage.mjs');
              const s = await openChatStore(JSON.stringify([actor.kind || 'google', actor.id]));
              const id = 'v18-paused-fixture', now = Date.now(), iso = new Date(now).toISOString();
              try {
                await s.claim(id, { create: true });
                await s.save({
                  id, time: iso, customName: 'Paused Fixture', bound: { model: 'web', revision: 0, profileLevel: 'L3' },
                  messages: [{ role: 'user', text: 'Paused prompt', time: iso, files: [], favorite: false, modelTaskId: '11111111-1111-4111-8111-111111111111' }],
                  run: {
                    id: '11111111-1111-4111-8111-111111111111', chat: id, state: 2, tokens: 30, usageRounds: [1], rows: [],
                    configRevision: 0,
                    snapshot: { profileVersion: 'v1', modelMode: 'web', modelId: 'v18-fixture', profileLevel: 'L3', createdAt: iso, effectiveLimits: { taskMs: 600000, modelMs: 120000, rounds: 10, tools: 20, history: 40, requestBytes: 1000000 } },
                    checkpoint: { status: 'PAUSED', history: [{ role: 'user', content: 'Paused prompt' }], contexts: [], meter: { rounds: 1, tools: 1 } },
                    progress: { status: 'PAUSED', p0: 57, v: 0, display: 57, anchorAt: now, phase: 'PAUSED', round: 1, toolIndex: 0, toolTotal: 2, updatedAt: now },
                    liveQueue: [],
                  },
                  archivedRuns: [], pending: [], favoriteFiles: [], draft: '',
                });
              } finally { s.close(); }
              sessionStorage.clear();
              sessionStorage.setItem('cluster-o2:chat-tab-room:' + JSON.stringify([actor.kind || 'google', actor.id]), id);
            }""")
            page.reload()
            f = page.frame_locator("#chatFrame")
            expect(f.locator("body")).to_have_attribute("data-ready", "true")
            expect(f.locator("#taskProgressWrap")).to_be_visible()
            expect(f.locator("#taskProgressWrap")).to_have_attribute("data-state", "paused")
            expect(f.locator("#taskProgressPct")).to_have_text("57%")
            expect(f.locator("#composerCard")).to_have_attribute("data-starlight", "paused")
            expect(f.locator("[data-cancel-paused='true']")).to_be_visible()
            # Ensure PAUSED progress does not creep while idle.
            page.wait_for_timeout(600)
            expect(f.locator("#taskProgressPct")).to_have_text("57%")
            # Cancel paused fixture cleanly and verify bar hides.
            f.locator("[data-cancel-paused='true']").click()
            expect(f.locator("#taskProgressWrap")).to_be_hidden()
            print("V18 S4: PAUSED progress freeze, reload restore, and cancel OK")

            # 7b. Dynamic recalibration (PR-08): adopted live follow-up retreat, validation rework retreat,
            # long stall ceiling (< 50%, never 99%), and zero extra /api/v1/chat requests during animation.
            page.emulate_media(reduced_motion="no-preference")
            f.locator("body").evaluate("""() => {
              const doc = document;
              const log = { dirs: [], pcts: [] };
              window.__dynLog = log;
              const wrap = doc.getElementById('taskProgressWrap');
              const pct = doc.getElementById('taskProgressPct');
              const record = () => {
                if (wrap.dataset.direction) log.dirs.push(wrap.dataset.direction);
                const v = parseInt(pct.textContent, 10);
                if (Number.isFinite(v)) log.pcts.push(v);
              };
              const mo = new MutationObserver(record);
              mo.observe(wrap, { attributes: true, attributeFilter: ['data-direction', 'data-state'] });
              mo.observe(pct, { childList: true, characterData: true, subtree: true });
              window.__dynObserver = mo;
            }""")

            # 7b-1. Long stall stays bounded well below 99% and sends zero extra API calls while animating.
            reqs_before = page.evaluate("() => v18Fixture.modelRequests.length")
            page.evaluate("() => { v18Fixture.mode = 'slow_text'; }")
            f.locator("#msg").fill("Long stall check")
            f.locator("#send").click()
            expect(f.locator("#taskProgressWrap")).to_be_visible()
            page.wait_for_timeout(1200)
            stall_pct = int(f.locator("#taskProgressPct").inner_text().rstrip("%"))
            assert stall_pct < 45, f"long stall crept too high: {stall_pct}%"
            assert page.evaluate("() => v18Fixture.modelRequests.length") == reqs_before + 1
            page.evaluate("() => { v18Fixture.mode = 'single'; v18Fixture.finishSlowText?.(); }")
            expect(f.locator("#taskProgressWrap")).to_be_hidden()

            # 7b-2. Validation rework (REVIEW_REQUIRED / validate error) smoothly retreats and reverses starlight.
            f.locator("body").evaluate("() => { window.__dynLog.dirs.length = 0; window.__dynLog.pcts.length = 0; }")
            page.evaluate("() => { v18Fixture.mode = 'dynamic_rework'; }")
            f.locator("#msg").fill("Run and validate rework")
            f.locator("#send").click()
            page.wait_for_function("() => typeof v18Fixture.finishReworkR2 === 'function'")
            page.wait_for_timeout(750)
            rw_log = f.locator("body").evaluate("() => ({ dirs: window.__dynLog.dirs.slice(), pcts: window.__dynLog.pcts.slice() })")
            assert "reverse" in rw_log["dirs"], f"expected reverse starlight on rework, got {rw_log}"
            page.evaluate("() => { v18Fixture.finishReworkR2?.(); }")
            expect(f.locator("#taskProgressWrap")).to_be_hidden()

            # 7b-3. Adopted live requirement smoothly retreats and reverses starlight, then completes to hide.
            f.locator("body").evaluate("() => { window.__dynLog.dirs.length = 0; window.__dynLog.pcts.length = 0; }")
            page.evaluate("() => { v18Fixture.mode = 'dynamic_live_adopt'; }")
            f.locator("#msg").fill("Start adopt test")
            f.locator("#send").click()
            page.wait_for_function("() => typeof v18Fixture.finishAdoptR2 === 'function'")
            page.wait_for_timeout(350)
            pct_pre_queue = int(f.locator("#taskProgressPct").inner_text().rstrip("%"))
            f.locator("#msg").fill("New adopted scope requirement")
            f.locator("#send").click()
            expect(f.locator(".msgrow.self").last).to_have_attribute("data-live-status", "PENDING")
            pct_post_queue = int(f.locator("#taskProgressPct").inner_text().rstrip("%"))
            assert pct_post_queue >= pct_pre_queue, f"unadopted queue dropped pct: {pct_pre_queue} -> {pct_post_queue}"
            page.evaluate("() => { v18Fixture.finishAdoptR2?.(); }")
            page.wait_for_function("() => typeof v18Fixture.finishAdoptR4 === 'function'")
            page.wait_for_timeout(750)
            ad_log = f.locator("body").evaluate("() => ({ dirs: window.__dynLog.dirs.slice(), pcts: window.__dynLog.pcts.slice() })")
            assert "reverse" in ad_log["dirs"], f"expected reverse starlight on live requirement adoption, got {ad_log}"
            page.evaluate("() => { v18Fixture.finishAdoptR4?.(); }")
            expect(f.locator("#taskProgressWrap")).to_be_hidden()
            f.locator("body").evaluate("() => { window.__dynObserver?.disconnect(); }")
            print("Dynamic Progress PR-08: stall cap, rework retreat, live adoption retreat OK")

            # 8. Send failure retains draft & pending attachments (runs last since IDB failure flags storageFailed).
            f.locator("#msg").fill("Keep me on failure")
            f.locator("#attachInput").set_input_files([str(md_path)])
            expect(f.locator("#composerCard #pending .attachment-card")).to_have_count(1)
            page.evaluate("() => { v18Fixture.failRoomWrite = true; }")
            f.locator("#send").click()
            expect(f.locator("#notice")).not_to_be_empty()
            expect(f.locator("#msg")).to_have_value("Keep me on failure")
            expect(f.locator("#composerCard #pending .attachment-card")).to_have_count(1)
            page.evaluate("() => { v18Fixture.failRoomWrite = false; }")
            print("V18 S2: send failure draft + attachment retention OK")

            assert not errors, f"unexpected page errors: {errors}"
            browser.close()
        finally:
            server.terminate()
            server.wait(timeout=5)


if __name__ == "__main__":
    main()
