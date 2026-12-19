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
            for width in [320, 375, 430, 1280]:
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
                page.locator("#entryDialog").locator("section:not([hidden]) .palhead button").click()
                page.locator('a[href="#guest"]').click()
                expect(page.locator("#guestinfo")).to_have_text("訪客預覽")
                page.locator("#guest").get_by_role("button", name="繼續").click()
                expect(page.locator("#status")).to_contain_text("不建立帳號")
                page.locator("#guest").locator(".palhead button").click()
                page.locator("#settingsToggle").click()
                page.locator("#languageOpen").click()
                page.locator("#languageGrid").get_by_text("English", exact=True).click()
                expect(page.locator('a[href="#login"]')).to_have_text("Sign in with Google")
                for index, lang in enumerate(["zh-TW", "en", "fr", "ja", "es", "hi"]):
                    page.locator("#settingsToggle").click()
                    page.locator("#languageOpen").click()
                    page.locator("#languageGrid button").nth(index).click()
                    expect(page.locator("html")).to_have_attribute("lang", lang)
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                    boxes = [page.locator(f'a[href="#{route}"]').bounding_box() for route in ("login","guest")]
                    assert abs(boxes[0]["width"]-boxes[1]["width"]) <= 1
                    assert boxes[0]["x"]+boxes[0]["width"] <= boxes[1]["x"]+1 or boxes[0]["y"]+boxes[0]["height"] <= boxes[1]["y"]+1
                    page.locator('a[href="#guest"]').click()
                    assert page.locator("#guestLimit").evaluate("e=>e.scrollWidth<=e.clientWidth")
                    page.locator("#guest .palhead button").click()
                assert not errors, errors
                page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    main()
