#!/usr/bin/env python3
"""ACS service/VPS example.

Expected environment:
  ACS_BASE=https://radio.rtymirea.ru
  ACS_API_KEY_FILE=/etc/acs-client/api.key
  ACS_DEVICE_ID=hub-01
  ACS_POST=post2
"""
from __future__ import annotations

import json
import os
from acs_sdk import ACSClient, ACSHTTPError

DEVICE_ID = os.getenv("ACS_DEVICE_ID", "hub-01")
POST = os.getenv("ACS_POST", "post2")


def dump(name: str, value) -> None:
    print(f"\n== {name}")
    print(json.dumps(value, ensure_ascii=False, indent=2))


def main() -> int:
    acs = ACSClient.from_env(require_api_key=True)
    dump("status", acs.status())
    dump("me", acs.me())
    dump("control posts", acs.control_posts(device_id=DEVICE_ID))
    dump("selected post", acs.control_state(post_id=POST, device_id=DEVICE_ID))
    dump("SDR storage", acs.sdr_storage_status())
    dump("Wi-Fi", acs.wifi_overview())
    dump("nodes", acs.nodes())
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except ACSHTTPError as exc:
        print(f"ACS HTTP {exc.status_code}: {exc.error}")
        print(json.dumps(exc.body, ensure_ascii=False, indent=2))
        raise SystemExit(2)
