"""Exercise the built V13 Pages entry against a real Chromium browser."""
import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import threading
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(
        SimpleHTTPRequestHandler, directory=ROOT / "pages-dist"))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE"))
            for width in [320, 375, 1280]:
                page = browser.new_page(viewport={"width": width, "height": 800}, reduced_motion="reduce")
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.goto(f"http://127.0.0.1:{server.server_port}/")
                expect(page.locator("[data-portal-host] svg")).to_be_visible()
                assert page.locator(".portal-core").evaluate("el => getComputedStyle(el).animationName") == "none"
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                page.locator('a[href="#login"]').click()
                expect(page.locator("#loginHint")).to_contain_text("尚未連線")
                assert page.locator('input[type="password"], a[href="#register"]').count() == 0
                page.locator("#entryDialog").get_by_role("button", name="關閉").click()
                page.locator('a[href="#guest"]').click()
                expect(page.locator("#guestinfo")).to_have_text("訪客預覽")
                page.locator("#guest").get_by_role("button", name="繼續").click()
                expect(page.locator("#status")).to_contain_text("不建立帳號")
                page.locator("#guest").get_by_role("button", name="關閉").click()
                page.locator("#settingsToggle").click()
                page.locator("#languageOpen").click()
                page.locator("#languageGrid").get_by_text("English", exact=True).click()
                expect(page.locator('a[href="#login"]')).to_have_text("Sign in with Google")
                labels=["Google 登入","Sign in with Google","Se connecter avec Google","Google でログイン","Iniciar sesión con Google","Google से साइन इन करें"]
                close=["關閉","Close","Fermer","閉じる","Cerrar","बंद करें"]
                bounds=page.locator(".actions").bounding_box()
                for index in (2,3,4,5,0,1):
                    page.locator("#settingsToggle").click()
                    page.locator("#languageOpen").click()
                    page.locator("#languageGrid button").nth(index).click()
                    expect(page.locator('a[href="#login"]')).to_have_text(labels[index])
                    assert abs(page.locator(".actions").bounding_box()['width']-bounds['width'])<=1
                    assert page.locator(".actions").evaluate("""e=>{
                       const [a,b]=[...e.children].map(n=>n.getBoundingClientRect());
                       return Math.abs(a.height-b.height)<=1&&e.scrollWidth<=e.clientWidth
                    }""")
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                    page.locator('a[href="#guest"]').click()
                    page.locator('#guest').get_by_role("button",name=close[index]).click()
                assert not errors, errors
                page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    main()
