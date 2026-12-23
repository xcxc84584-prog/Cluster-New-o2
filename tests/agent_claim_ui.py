"""Real browser same-origin claim arbitration, deterministic time, mock transport.
No external MCP or production SQL request is made."""
import asyncio
import functools
import http.server
import os
from pathlib import Path
import threading
from playwright.async_api import async_playwright

ROOT=Path(__file__).resolve().parents[1]/'backend/dist'

async def main(server):
    async with async_playwright() as p:
        browser=await p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
        context=await browser.new_context()
        pages=await asyncio.gather(*(context.new_page() for _ in range(4)))
        for page in pages:
            await page.route('**/agent-claim-fixture.html',lambda route:route.fulfill(body='<!doctype html><title>Claim test</title>',content_type='text/html'))
        await asyncio.gather(*(page.goto(f'http://127.0.0.1:{server.server_port}/agent-claim-fixture.html') for page in pages))
        await asyncio.gather(*(page.evaluate("""async()=>{
          const {createClaimCoordinator,claimDelayMs}=await import('/assets/agent-bridge.mjs');
          window.now=100000;window.calls=0;window.answer=null;
          window.coordinator=createClaimCoordinator('same-actor',{clock:()=>now});
          window.take=()=>coordinator.claim(async()=>{calls++;await new Promise(r=>setTimeout(r,50));return answer});
          if(claimDelayMs({idle:100})!==10000||claimDelayMs({failures:100})!==30000)throw Error('bounded delay');
          if(!navigator.locks)throw Error('Web Locks unavailable')
        }""") for page in pages))
        async def cycle():
            await asyncio.gather(*(page.evaluate('async()=>{await take()}') for page in pages))
            return sum(await asyncio.gather(*(page.evaluate('calls') for page in pages)))
        assert await cycle()==1  # actual competing Web Lock clients
        assert await cycle()==1  # shared idle hint prevents redundant request
        await asyncio.gather(*(page.evaluate('now+=2001') for page in pages))
        assert await cycle()==2
        await asyncio.gather(*(page.evaluate("now+=3001;answer={id:'claimed'}") for page in pages))
        assert await cycle()==3
        # A successful claim clears the cooldown so another agent session may
        # be claimed immediately; no need to wait for completion of first task.
        assert await cycle()==4
        # Closing one tab leaves no leader lock; one of the other tabs
        # can still claim. A null result establishes a new shared cooldown.
        await pages[0].close()
        survivors=pages[1:]
        before=sum(await asyncio.gather(*(page.evaluate('calls') for page in survivors)))
        await asyncio.gather(*(page.evaluate("async()=>{answer=null;await take()}") for page in survivors))
        assert sum(await asyncio.gather(*(page.evaluate('calls') for page in survivors)))==before+1
        # Distinct account lock and cooldown are independent.
        assert await survivors[0].evaluate("""async()=>{
          const {createClaimCoordinator}=await import('/assets/agent-bridge.mjs');
          if(coordinator.remaining()<=0)throw Error('expected cooldown');
          const other=createClaimCoordinator('distinct-actor',{clock:()=>now});
          let called=0;await other.claim(async()=>{called++;return null});return called===1
        }""")
        # Failure must back off without granting a claim or suppressing
        # authority validation. After deadline, a different tab can retry.
        await survivors[0].evaluate("""async()=>{
          coordinator.clear();let failed=false;
          try{await coordinator.claim(async()=>{throw Error('fixture offline')})}catch(e){failed=e.message==='fixture offline'}
          if(!failed||coordinator.remaining()!==2000)throw Error('failure backoff');
        }""")
        assert await survivors[1].evaluate('coordinator.remaining()')==2000
        await browser.close()
        print('real Chromium: 4 tabs, 1 initial request, 0 duplicate idle requests, actor isolation, active refill',flush=True)

if __name__=='__main__':
    handler=functools.partial(http.server.SimpleHTTPRequestHandler,directory=str(ROOT))
    with http.server.ThreadingHTTPServer(('127.0.0.1',0),handler) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        asyncio.run(main(server))
