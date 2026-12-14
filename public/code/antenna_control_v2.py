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

import json, os, time

POST=os.getenv("ACS_POST","post1")
AZ=float(os.getenv("ACS_AZ","0"))
EL=float(os.getenv("ACS_EL","0"))
SPEED=int(os.getenv("ACS_SPEED","25"))
EXECUTE=os.getenv("ACS_CONFIRM_MOTION","").upper()=="YES"

acs=client()
taken=False
try:
    state=acs.raw("GET",f"/api/v2/control/state?post_id={POST}")
    print(json.dumps(state,ensure_ascii=False,indent=2))
    if not EXECUTE:
        print("\nDRY RUN. Set ACS_CONFIRM_MOTION=YES to take control and send motion.")
        raise SystemExit(0)

    p=state.get("post") or {}
    if p.get("movement_allowed") is False:
        raise SystemExit(p.get("maintenance_message") or "motion blocked by station policy")

    result=acs.raw("POST","/api/v2/control/take",{"post_id":POST,"override":False})
    taken=True
    print("TAKE",json.dumps(result,ensure_ascii=False))

    cmd=acs.raw("POST","/api/v2/control/move",{
        "post_id":POST,
        "targets":{"az":AZ,"el":EL},
        "speed_percent":SPEED,
        "coordinate_domain":"controller",
    })
    print("MOVE",json.dumps(cmd,ensure_ascii=False))
    time.sleep(1)
finally:
    if EXECUTE:
        try: print("STOP",acs.raw("POST","/api/v2/control/stop-all",{"post_id":POST}))
        except Exception as e: print("STOP ERROR",e)
        if taken:
            try: print("RELEASE",acs.raw("POST","/api/v2/control/release",{"post_id":POST}))
            except Exception as e: print("RELEASE ERROR",e)
    try: acs.logout()
    except Exception: pass
