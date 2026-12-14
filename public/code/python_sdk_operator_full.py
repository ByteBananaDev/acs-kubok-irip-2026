#!/usr/bin/env python3
from __future__ import annotations

import json
import os
from typing import Any

from acs_sdk import ACS2FARequired, ACSClient, ACSHTTPError

BASE = os.getenv("ACS_BASE", "https://radio.rtymirea.ru")
USER = os.getenv("ACS_USER", "")
PASSWORD = os.getenv("ACS_PASS", "")
DEVICE_ID = os.getenv("ACS_DEVICE_ID", "hub-01")


def dump(title: str, value: Any) -> None:
    print(f"\n== {title}")
    print(json.dumps(value, ensure_ascii=False, indent=2))


def login(acs: ACSClient) -> None:
    try:
        acs.login(USER, PASSWORD)
    except ACS2FARequired as challenge:
        code = input(f"2FA {challenge.email_hint or ''}: ").strip()
        acs.verify_2fa(challenge.challenge_id, code)


def main() -> int:
    if not USER or not PASSWORD:
        raise SystemExit("Set ACS_USER and ACS_PASS")

    acs = ACSClient(BASE)
    login(acs)
    try:
        dump("me", acs.me())
        dump("status", acs.status())
        dump("antenna", acs.antenna_state(DEVICE_ID))
        dump("control", acs.antenna_control(DEVICE_ID))
        dump("tracking preview", acs.tracking_preview("sun"))
        dump("scan preview", acs.scanning_preview(
            center_az=180, center_el=35, width=10, height=6, step=2,
        ))
        dump("schedule", acs.schedule_list(device_id=DEVICE_ID, limit=10))
        dump("missions", acs.missions(limit=10))
        dump("cameras", acs.cameras())
        dump("NVR", acs.nvr(DEVICE_ID))
        dump("SDR", acs.sdr_capabilities(DEVICE_ID))
        dump("datasets", acs.datasets(limit=10))

        if os.getenv("ACS_CONFIRM_MOTION", "").upper() == "YES":
            dump("take control", acs.take_control(DEVICE_ID))
            try:
                az = float(os.getenv("ACS_AZ", "0"))
                el = float(os.getenv("ACS_EL", "0"))
                dump("move", acs.move(az=az, el=el, device_id=DEVICE_ID, mode="queued"))
            finally:
                try:
                    dump("stop", acs.stop(DEVICE_ID))
                finally:
                    dump("release", acs.release_control(DEVICE_ID))
        else:
            print("\nMotion skipped. Set ACS_CONFIRM_MOTION=YES and ACS_AZ/ACS_EL to execute.")
    finally:
        acs.logout()
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except ACSHTTPError as exc:
        print(exc)
        print(json.dumps(exc.body, ensure_ascii=False, indent=2))
        raise SystemExit(2)
