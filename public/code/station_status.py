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
    me=acs.me()
    print("USER",json.dumps(me,ensure_ascii=False))
    for post in ("post1","post2"):
        st=acs.raw("GET",f"/api/v2/control/state?post_id={post}")
        p=st.get("post") or {}
        print("\n",post,p.get("name"))
        print("maintenance =",p.get("maintenance"))
        print("message     =",p.get("maintenance_message"))
        print("move allowed=",p.get("movement_allowed"))
        print("AZ =",st.get("axes",{}).get("az"))
        print("EL =",st.get("axes",{}).get("el"))
finally:
    acs.logout()
