"""Local static preview. No parent repository or third-party packages needed."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
import sys

ROOT = Path(__file__).resolve().parent
ROUTE = "/cluster-code/"
TYPES = {".html": "text/html", ".css": "text/css", ".mjs": "text/javascript"}
ASSETS = {"": ROOT / "index.html", "index.html": ROOT / "index.html"}
ASSETS.update({"ui/" + p.name: p for p in (ROOT / "ui").iterdir()
               if p.suffix in (".css", ".mjs") and not p.is_symlink()})


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = urlsplit(self.path).path
        if path in ("/", "/cluster-code", "/cluster%20code", "/cluster%20code/"):
            self.send_response(302)
            self.send_header("Location", ROUTE)
            self.end_headers()
            return
        asset = ASSETS.get(path[len(ROUTE):]) if path.startswith(ROUTE) else None
        if not asset:
            self.send_error(404)
            return
        data = asset.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", TYPES[asset.suffix] + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
