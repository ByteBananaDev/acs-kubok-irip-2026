#!/usr/bin/env python3
"""
ACS HTTP API full workflow without SDK, only requests.

Запуск:
  python3 -m venv .venv
  source .venv/bin/activate
  pip install requests
  ACS_BASE="https://radio.rtymirea.ru" ACS_USER="admin" ACS_PASS="admin" python http_api_python_requests_full.py
"""

from __future__ import annotations

import json
import os
import sys
from typing import Any

import requests

BASE = os.getenv("ACS_BASE", "https://radio.rtymirea.ru").rstrip("/")
USER = os.getenv("ACS_USER", "admin")
PASS = os.getenv("ACS_PASS", "admin")
DEVICE_ID = os.getenv("ACS_DEVICE_ID", "hub-01")
CAMERA_URL = os.getenv("ACS_CAMERA_URL", "")
CAMERA_HUB = os.getenv("ACS_CAMERA_HUB", "hub-01")

session = requests.Session()
session.headers.update({"User-Agent": "acs-http-api-example/1.6.1"})


def dump(title: str, data: Any) -> None:
    print(f"\n== {title}")
    print(json.dumps(data, ensure_ascii=False, indent=2))


def api(method: str, path: str, *, json_body: dict[str, Any] | None = None, params: dict[str, Any] | None = None) -> dict[str, Any]:
    res = session.request(method, f"{BASE}{path}", json=json_body, params=params, timeout=15)
    try:
        data = res.json()
    except ValueError:
        data = {"raw": res.text}
    if not res.ok:
        raise RuntimeError(f"{method} {path} -> HTTP {res.status_code}: {data}")
    return data


def login() -> None:
    data = api("POST", "/api/login", json_body={"username": USER, "password": PASS})
    dump("login", data)
    if data.get("twofa_required"):
        print("2FA required. challenge_id=", data["challenge_id"])
        code = input("Введите код из письма/лога: ").strip()
        data = api("POST", "/api/login/verify", json_body={"challenge_id": data["challenge_id"], "code": code})
        dump("2FA verify", data)


def main() -> int:
    login()

    dump("current user", api("GET", "/api/me"))
    dump("status", api("GET", "/api/status"))
    dump("antenna state", api("GET", "/api/v1/antenna/state", params={"device_id": DEVICE_ID}))

    dump("move antenna", api(
        "POST",
        "/api/v1/antenna/move",
        params={"device_id": DEVICE_ID},
        json_body={"az": 120, "el": 35, "mode": "queued"},
    ))

    dump("queue", api("GET", "/api/v1/antenna/queue", params={"device_id": DEVICE_ID}))
    dump("tracking preview", api("GET", "/api/v1/tracking/preview", params={"target_type": "sun"}))
    dump("scan preview", api("GET", "/api/v1/scanning/preview", params={
        "center_az": 180, "center_el": 35, "width": 10, "height": 6, "step": 2,
    }))
    dump("devices", api("GET", "/api/devices/"))
    if CAMERA_URL:
        dump("update camera", api("PATCH", "/api/cameras/", json_body={"cameras": [{
            "id": "cam-1",
            "hub_id": CAMERA_HUB,
            "title": "Камера антенны",
            "enabled": True,
            "mode": "mjpeg",
            "url": CAMERA_URL,
            "note": "настроено из Python requests",
        }]}))
    dump("cameras", api("GET", "/api/cameras/"))
    dump("logout", api("POST", "/api/logout"))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        raise SystemExit(1)
