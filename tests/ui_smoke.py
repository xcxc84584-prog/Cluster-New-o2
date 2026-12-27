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
                # Both appearance axes are independent, across all nine palettes.
                page.locator("#settingsToggle").click()
                page.locator("#paletteOpen").click()
                expect(page.locator("#appearancePaletteTab")).to_have_attribute("aria-pressed","true")
                expect(page.locator("#palGrid .palitem")).to_have_count(9)
                assert page.locator("link[data-cluster-style-sheet]").count()==0
                assert page.locator("script[data-cluster-style-renderer]").count()==0
                page.locator('[data-preset="0"]').click()
                page.locator("#appearanceStyleTab").click()
                expect(page.locator("#appearanceStyleGrid > *")).to_have_count(9)
                expect(page.locator("#appearanceStyleGrid [data-style-option]")).to_have_count(2)
                expect(page.locator("#appearancePrevious")).to_be_disabled()
                expect(page.locator("#appearanceNext")).to_be_disabled()
                # Hold on an inactive card: edit, not select. Preview is draft-only.
                star=page.locator("#appearanceStyle-starlight")
                star.hover()
                page.mouse.down()
                expect(page.locator("#styleToneDialog")).to_be_visible(timeout=3000)
                page.mouse.up()
                expect(page.locator("html")).to_have_attribute("data-cluster-style","none")
                profile_key="cluster-o2-style-settings-v1"
                assert page.evaluate("(key)=>localStorage.getItem(key)",profile_key) is None
                old=page.locator("#styleTonePreview").evaluate("e=>e.style.getPropertyValue('--tone-highlight')")
                page.locator("#styleTone-hue").fill("90")
                page.wait_for_function("old=>document.querySelector('#styleTonePreview').style.getPropertyValue('--tone-highlight')!==old",arg=old)
                assert page.evaluate("(key)=>localStorage.getItem(key)",profile_key) is None
                page.locator("#styleToneCancel").click()
                expect(page.locator("#styleToneDialog")).to_be_hidden()
                expect(page.locator("html")).to_have_attribute("data-cluster-style","none")
                star.click(button="right")
                expect(page.locator("#styleToneDialog")).to_be_visible()
                page.locator("#styleTone-hue").fill("90")
                page.locator("#styleTone-glow").fill("40")
                page.locator("#styleToneSave").click()
                assert page.evaluate("(key)=>JSON.parse(localStorage.getItem(key)).starlight.hue",profile_key)==90
                star.focus()
                star.press("Shift+F10")
                expect(page.locator("#styleTone-hue")).to_have_value("90")
                page.locator("#styleToneReset").click()
                expect(page.locator("#styleTone-hue")).to_have_value("256")
                page.locator("#styleToneSave").click()
                star.click()
                expect(page.locator("html")).to_have_attribute("data-cluster-style","starlight")
                sky=page.locator("canvas[data-cluster-starlight]")
                expect(sky).to_be_visible()
                assert sky.evaluate("e=>e.getContext('2d').getImageData(0,0,e.width,e.height).data.some((v,i)=>i%4===3&&v>24)")
                # Sample the nebula itself: saturated blue, not the old grey palette accent.
                assert sky.evaluate("""e=>{
                    const vars=getComputedStyle(document.documentElement);
                    const rgb=vars.getPropertyValue('--tone-environment').match(/[0-9]+/g).map(Number);
                    const x=Math.floor(e.width*Number(vars.getPropertyValue('--tone-light-x')));
                    const y=Math.floor(e.height*Number(vars.getPropertyValue('--tone-light-y')));
                    const d=e.getContext('2d').getImageData(x-2,y-2,5,5).data;
                    return rgb[2]>rgb[0]+20 && Array.from({length:25},(_,i)=>i*4).some(i=>
                        d[i+3]===255 && rgb.every((v,j)=>Math.abs(v-d[i+j])<=3))
                }""")
                assert page.locator("#appearanceStyle-starlight .appearance-mini-button").evaluate(
                    r"e=>{const c=getComputedStyle(e).backgroundColor.match(/\d+/g).map(Number);return c[2]>c[0]}")
                # Reduced motion paints once; no global CSS twinkle.
                before=sky.evaluate("e=>e.toDataURL()")
                page.wait_for_timeout(150)
                assert sky.evaluate("e=>e.toDataURL()")==before
                if width==375:
                    page.emulate_media(reduced_motion="no-preference")
                    page.wait_for_function("before=>document.querySelector('canvas[data-cluster-starlight]').toDataURL()!==before",arg=before)
                    page.emulate_media(reduced_motion="reduce")
                expect(page.locator("body")).to_have_css("animation-name","none")
                for index in range(9):
                    page.locator("#appearancePaletteTab").click()
                    page.locator(f'[data-preset="{index}"]').click()
                    page.locator("#appearanceStyleTab").click()
                    expect(page.locator("#appearanceStyle-starlight")).to_have_attribute("aria-pressed","true")
                    assert page.locator("#appearanceStyle-none .swatch").evaluate("""e=>
                        getComputedStyle(e).backgroundColor===getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()""")
                    assert page.locator("#paletteDialog").evaluate("e=>e.scrollWidth<=e.clientWidth")
                    expect(page.locator("#paletteDialog")).to_have_css("background-color",page.evaluate(
                        "()=>getComputedStyle(document.documentElement).getPropertyValue('--tone-floating').trim()"))
                page.locator("#appearancePaletteTab").click()
                page.locator("#customOpen").click()
                for key, value in (("r","34"),("g","68"),("b","102")):
                    page.locator("#"+key).fill(value)
                    page.locator("#"+key).dispatch_event("change")
                page.locator("#appearanceStyleTab").click()
                expect(page.locator("#appearanceStyle-starlight .swatch")).to_have_css("background-color","rgb(34, 68, 102)")
                page.locator("#palClose").click()
                page.reload()
                expect(page.locator("html")).to_have_attribute("data-cluster-style","starlight")
                expect(page.locator("body")).to_have_css("background-color","rgb(34, 68, 102)")
                page.locator("#settingsToggle").click()
                page.locator("#paletteOpen").click()
                page.locator("#appearanceStyleTab").click()
                page.locator("#appearanceStyle-none").click()
                expect(page.locator("html")).to_have_attribute("data-cluster-style","none")
                expect(page.locator("canvas[data-cluster-starlight]")).to_have_count(0)
                expect(page.locator("body")).to_have_css("background-color","rgb(34, 68, 102)")
                assert not errors, errors
                page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    main()
