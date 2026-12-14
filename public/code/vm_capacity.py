#!/usr/bin/env python3
from __future__ import annotations
import os
from acs_client import ACSClient, ACS2FARequired

BASE=os.getenv("ACS_BASE","https://radio.rtymirea.ru")
USER=os.getenv("ACS_USER","")
PASSWORD=os.getenv("ACS_PASS","")

def client():
    if not USER or not PASSWORD:
        raise SystemExit("set ACS_USER and ACS_PASS")
    acs=ACSClient(BASE)
    try:
        acs.login(USER,PASSWORD)
    except ACS2FARequired as e:
        code=input(f"2FA {e.email_hint or ''}: ").strip()
        acs.verify_2fa(e.challenge_id,code)
    return acs

import json

acs=client()
try:
    nodes=acs.raw("GET","/api/v1/node-control/nodes")
    for node in nodes.get("nodes",[]):
        rt=node.get("runtime") or {}
        cap=rt.get("vm_capacity") or {}
        if not cap:
            continue
        print("\n",node.get("id"),node.get("hostname"))
        print(json.dumps({
            "host":cap.get("host"),
            "reserved_for_acs":cap.get("reserved_for_acs"),
            "running_allocated":cap.get("running_allocated"),
            "available":cap.get("available"),
            "template_store":rt.get("template_store"),
            "templates":rt.get("vm_templates"),
        },ensure_ascii=False,indent=2))
finally:
    acs.logout()
