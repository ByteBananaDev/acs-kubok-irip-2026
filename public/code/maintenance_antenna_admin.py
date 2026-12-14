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

import json, os

POST="post2"
EXECUTE=os.getenv("ACS_CONFIRM_MAINTENANCE_MOTION","").upper()=="YES"

acs=client()
taken=False
try:
    me=acs.me()
    st=acs.raw("GET","/api/v2/control/state?post_id=post2")
    post=st.get("post") or {}
    print(json.dumps({"me":me,"post":post,"axes":st.get("axes")},ensure_ascii=False,indent=2))
    required=int(post.get("movement_min_level") or 30)
    level=int(me.get("level") or 0)
    if level < required:
        raise SystemExit(f"server requires level {required}; current level {level}")
    if not EXECUTE:
        print("Maintenance motion is armed for this account but DRY RUN is active.")
        raise SystemExit(0)

    acs.raw("POST","/api/v2/control/take",{"post_id":POST,"override":False})
    taken=True
    # Deliberately no automatic movement target here. For adjustment use the
    # normal control UI or antenna_control_v2.py with ACS_POST=post2.
    print("Control acquired. Use explicit target/jog only while personnel are clear.")
finally:
    if EXECUTE:
        try: acs.raw("POST","/api/v2/control/stop-all",{"post_id":POST})
        except Exception: pass
        if taken:
            try: acs.raw("POST","/api/v2/control/release",{"post_id":POST})
            except Exception: pass
    try: acs.logout()
    except Exception: pass
