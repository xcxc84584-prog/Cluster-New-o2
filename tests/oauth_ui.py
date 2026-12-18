"""Drive the sign-in button, OAuth return and logout in real Chromium."""
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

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
                page.on("response", lambda response: observed.append((response.status, urlsplit(response.url).path)))
                page.goto(origin + "/signin")
                page.get_by_role("link", name="Google 登入").click()
                try:
                    page.wait_for_url(origin + "/cloud/workspace", timeout=8000)
                except Exception as error:
                    raise AssertionError((urlsplit(page.url).path,observed)) from error
                expect(page.locator("#profile")).to_contain_text("Browser Fixture")
                fixture = context.request.get(origin + "/__fixture/audit").json()
                assert ["CHAIN_END", "SUCCESS"] in fixture["events"]
                assert fixture["sessions"] == 1
                page.locator("#logout").click()
                page.wait_for_url(origin + "/signin")
                assert context.request.get(origin + "/__fixture/audit").json()["sessions"] == 0
                browser.close()
            finally:
                server.terminate()
                server.wait(timeout=8)


if __name__ == "__main__":
    main()
