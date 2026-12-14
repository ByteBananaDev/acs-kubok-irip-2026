"""Local diagnostics API (loopback HTTP, JSON).

The legacy port 8888 keeps its binary contract untouched; everything richer
lives here.  Read endpoints::

    /health  /state  /clients  /ownership  /serial  /uss  /axes  /panel
    /metrics /recent-events  /watchdog  /config  /constants  /legacy-state

Local admin (POST): ``/admin/stop``, ``/admin/inhibit?reason=...``,
``/admin/release-inhibit?reason=...``, ``/admin/kick?connection=...``.
There is deliberately no endpoint that starts motion or enables anything.

The server binds to a loopback address unless the configuration explicitly
allows otherwise.
"""
from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import ThreadingMixIn
from typing import Any, Callable, Dict, Optional, Tuple
from urllib.parse import parse_qs, urlparse


class _ThreadingHTTPServer(ThreadingMixIn, HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class DiagnosticsServer:
    def __init__(self, host: str, port: int, routes: Dict[str, Callable[[Dict[str, str]], Any]],
                 admin: Optional[Dict[str, Callable[[Dict[str, str]], Any]]] = None):
        self.host = host
        self.port = port
        self.routes = routes
        self.admin = admin or {}
        self._server: Optional[_ThreadingHTTPServer] = None
        self._thread: Optional[threading.Thread] = None
        self.bound_port: Optional[int] = None

    def start(self) -> int:
        outer = self

        class Handler(BaseHTTPRequestHandler):
            server_version = "acs-cuac-diagnostics"

            def log_message(self, *args: Any) -> None:  # keep stderr quiet
                return

            def _reply(self, status: int, payload: Any) -> None:
                body = json.dumps(payload, ensure_ascii=False, default=str, indent=1).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)

            def _dispatch(self, table: Dict[str, Callable[[Dict[str, str]], Any]]) -> None:
                parsed = urlparse(self.path)
                path = parsed.path.rstrip("/") or "/"
                query = {key: values[-1] for key, values in parse_qs(parsed.query).items()}
                handler = table.get(path)
                if handler is None:
                    self._reply(404, {"error": "not_found", "path": path,
                                      "endpoints": sorted(outer.routes), "admin": sorted(outer.admin)})
                    return
                try:
                    self._reply(200, handler(query))
                except ValueError as exc:
                    self._reply(400, {"error": str(exc)})
                except Exception as exc:
                    self._reply(500, {"error": repr(exc)})

            def do_GET(self) -> None:  # noqa: N802
                self._dispatch(outer.routes)

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length") or 0)
                if length:
                    self.rfile.read(min(length, 65536))
                self._dispatch(outer.admin)

        self._server = _ThreadingHTTPServer((self.host, self.port), Handler)
        self.bound_port = self._server.server_address[1]
        self._thread = threading.Thread(target=self._server.serve_forever, kwargs={"poll_interval": 0.2},
                                        daemon=True, name="cuac-diagnostics")
        self._thread.start()
        return self.bound_port

    def stop(self) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
            self._server = None
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None
