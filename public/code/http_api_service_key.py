#!/usr/bin/env python3
"""Direct ACS HTTP API example for VPS scripts without installing the SDK."""
from __future__ import annotations

import json
import os
from pathlib import Path
from urllib import request, error

BASE = os.getenv("ACS_BASE", "https://radio.rtymirea.ru").rstrip("/")
KEY_FILE = os.getenv("ACS_API_KEY_FILE", "/etc/acs-client/api.key")
API_KEY = os.getenv("ACS_API_KEY", "").strip() or Path(KEY_FILE).read_text(encoding="utf-8").strip()


def api(method: str, path: str, body=None):
    payload = None if body is None else json.dumps(body).encode()
    headers = {
        "Accept": "application/json",
        "Authorization": f"Bearer {API_KEY}",
        "User-Agent": "acs-vps-script/1.0",
        "X-Request-ID": os.urandom(8).hex(),
    }
    if payload is not None:
        headers["Content-Type"] = "application/json"
    req = request.Request(BASE + path, data=payload, method=method, headers=headers)
    try:
        with request.urlopen(req, timeout=30) as res:
            raw = res.read()
            return json.loads(raw) if raw else {}
    except error.HTTPError as exc:
        raw = exc.read()
        try:
            data = json.loads(raw)
        except Exception:
            data = {"raw": raw.decode(errors="replace")}
        raise RuntimeError(f"{method} {path}: HTTP {exc.code} {data}") from exc


print(json.dumps(api("GET", "/api/status"), ensure_ascii=False, indent=2))
print(json.dumps(api("GET", "/api/v2/control/posts?post_id=post2"), ensure_ascii=False, indent=2))
