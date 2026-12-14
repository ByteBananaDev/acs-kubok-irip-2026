from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import socket


UI = Path(__file__).resolve().parent / "ui"
ROUTES = {
    "/security-ai/": ("text/html; charset=utf-8", (UI / "index.html").read_bytes()),
    "/security-ai/assets/app.js": ("application/javascript", (UI / "app.js").read_bytes()),
    "/security-ai/assets/style.css": ("text/css; charset=utf-8", (UI / "style.css").read_bytes()),
    "/security-ai/assets/archive.js": ("application/javascript", (UI / "archive.js").read_bytes()),
}
CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    "media-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
)


class WebHandler(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(5)
        super().setup()

    def log_message(self, format, *args):
        return

    def do_GET(self):
        self.send_asset(include_body=True)

    def do_HEAD(self):
        self.send_asset(include_body=False)

    def send_asset(self, *, include_body):
        if self.client_address[0] != "10.70.0.1":
            self.send_error(403)
            return
        asset = ROUTES.get(self.path.partition("?")[0])
        if asset is None:
            self.send_error(404)
            return
        mime, body = asset
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("X-ACS-Camera-Source", "acs-vps-ui")
        self.end_headers()
        if include_body:
            self.wfile.write(body)


if __name__ == "__main__":
    if int(os.environ.get("LISTEN_PID", "0")) != os.getpid() or os.environ.get("LISTEN_FDS") != "1":
        raise SystemExit("Expected one listening socket from systemd")
    with ThreadingHTTPServer(("10.70.0.2", 18094), WebHandler, bind_and_activate=False) as server:
        server.socket.close()
        server.socket = socket.socket(fileno=3)
        server.serve_forever()
