#!/usr/bin/env python3
"""B435 AGENT2: put the ACS agent (load, temperatures, fans, its own updates) on the VPS host itself, through its own
Fleet service - no SSH. Run as root by tools/acs_vps_after_update_b435.sh after an update; does nothing when an
agent is already there. The HUB gives the same Linux installer it runs over SSH; the agent then updates from Fleet.
"""
import argparse
import json
import os
import re
import socket
import subprocess
import sys
from pathlib import Path

AGENT_CFG = Path("/etc/acs-agent/agent.json")
FLEET_CFGS = ("/etc/acs-vps/fleet-wg.json", "/etc/acs-vps/fleet.json")


def addresses():
    try:
        out = subprocess.run(["ip", "-o", "-4", "addr", "show"], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    return [a for a in re.findall(r"inet (\d+\.\d+\.\d+\.\d+)/", out) if not a.startswith("127.")][:16]


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--root", required=True, help="the ACS release folder (fleet_service.py)")
    ap.add_argument("--agent-config", default=str(AGENT_CFG))
    a = ap.parse_args(argv)
    if Path(a.agent_config).is_file():
        print("ACS_AGENT=present")
        return 0
    cfg = next((p for p in FLEET_CFGS if Path(p).is_file()), None)
    if not cfg:
        print("ACS_AGENT=no_fleet_config")
        return 1
    sys.path.insert(0, a.root)
    import fleet_service as f  # noqa: E402 - this release's own Fleet code
    f.load_cfg(cfg)
    host = f.CFG.get("listen_host") or "10.70.0.2"
    port = f.CFG.get("listen_port") or 40101
    base = "http://%s:%s/internal/fleet/v1" % (host, port)
    name = socket.gethostname()
    res = f.agent_enroll("vps-" + re.sub(r"[^A-Za-z0-9._-]+", "-", name)[:60],
                         {"os": "linux", "name": "VPS (%s)" % name, "hostname": name, "addresses": addresses(), "fleet_url": base}, None)
    script = res.get("install_sh")
    if not script:
        print("ACS_AGENT=no_installer")
        return 1
    r = subprocess.run(["bash", "-s"], input=script, capture_output=True, text=True, timeout=300)
    out = (r.stdout or "") + (r.stderr or "")
    print(out[-2000:])
    if "ACS_AGENT_INSTALLED" not in out:
        print("ACS_AGENT=install_failed")
        return 1
    print("ACS_AGENT=installed host=%s hub=%s" % (res.get("host"), json.dumps(res.get("hub_urls"))))
    return 0


if __name__ == "__main__":
    sys.exit(main())
