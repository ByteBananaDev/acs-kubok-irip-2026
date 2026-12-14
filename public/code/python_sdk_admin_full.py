#!/usr/bin/env python3
from __future__ import annotations

import json
import os
from typing import Any

from acs_sdk import ACS2FARequired, ACSClient, ACSHTTPError

BASE = os.getenv("ACS_BASE", "https://radio.rtymirea.ru")
USER = os.getenv("ACS_USER", "")
PASSWORD = os.getenv("ACS_PASS", "")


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
        dump("health", acs.full_health())
        dump("HA", acs.ha_status())
        dump("permissions", acs.permissions_catalog())
        dump("registered devices", acs.registered_devices())
        dump("nodes", acs.nodes())
        dump("VM requests", acs.vm_requests())
        dump("Wi-Fi", acs.wifi_overview())
        dump("Wi-Fi auth", acs.wifi_auth_status())
        dump("mail", acs.mail_settings())
        dump("backups", acs.backups())
        dump("API keys", acs.api_keys())

        test_email = os.getenv("ACS_TEST_EMAIL", "")
        if test_email:
            dump("test mail", acs.test_mail(test_email))

        new_user = os.getenv("ACS_NEW_USER", "")
        new_email = os.getenv("ACS_NEW_EMAIL", "")
        new_password = os.getenv("ACS_NEW_PASSWORD", "")
        if new_user and new_email and new_password:
            dump("create user", acs.create_user(
                new_user, new_password,
                email=new_email,
                preset=os.getenv("ACS_NEW_PRESET", "viewer"),
                full_name=os.getenv("ACS_NEW_FULL_NAME") or None,
            ))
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
