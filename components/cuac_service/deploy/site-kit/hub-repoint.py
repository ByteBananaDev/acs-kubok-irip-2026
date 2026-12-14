#!/usr/bin/env python3
"""ACS HUB.  Point the embedded Mover at another address of the controller.

Changes exactly two values, ``controller.host`` and ``controller.port``, in the
HUB's persistent field endpoint file (/etc/acs-hub/mover-field.json) and marks
the endpoint as manually configured, so that autodiscovery never replaces it.
Everything else in the file is kept.  A copy of the original is written next
to it first.  The HUB is not restarted and no ACS release file is touched.

    sudo python3 hub-repoint.py            # uses site.env next to this file
    sudo python3 hub-repoint.py --dry-run  # show what would change

Before writing, the new endpoint must answer one 12-byte state request with a
valid 60-byte state reply.  No motion command is ever sent.
"""
import argparse
import glob
import json
import os
import shutil
import socket
import struct
import sys
import time

FIELD = os.environ.get("ACS_HUB_FIELD_CONFIG", "/etc/acs-hub/mover-field.json")
HUB_ROOT = os.environ.get("ACS_HUB_ROOT", "/opt/acs-hub")
START, END = 1234567890, -1234567890


def read_site_env(path):
    values = {}
    with open(path) as handle:
        for line in handle:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                values[key.strip()] = value.strip()
    return values


def probe(host, port, timeout=3.0):
    with socket.create_connection((host, port), timeout=timeout) as sock:
        sock.settimeout(timeout)
        sock.sendall(struct.pack("<3i", START, 12, END))
        data = b""
        while len(data) < 60:
            chunk = sock.recv(60 - len(data))
            if not chunk:
                raise OSError("connection closed after %d of 60 bytes" % len(data))
            data += chunk
    words = struct.unpack("<15i", data)
    if words[0] != START or words[1] != 60 or words[14] != END:
        raise OSError("reply is not a valid 60-byte state")
    return words


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host")
    ap.add_argument("--port", type=int)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    here = os.path.dirname(os.path.abspath(__file__))
    site = {}
    if os.path.isfile(os.path.join(here, "site.env")):
        site = read_site_env(os.path.join(here, "site.env"))
    host = args.host or site.get("CONTROLLER_IP", "")
    port = args.port or int(site.get("CONTROLLER_PORT") or 8888)
    if not host:
        sys.exit("no controller address: fill in CONTROLLER_IP in site.env or pass --host")
    endpoint = "%s:%d" % (host, port)

    if not os.path.isfile(FIELD):
        sys.exit("STOP: %s does not exist - on this HUB the controller endpoint is configured elsewhere; "
                 "nothing was changed" % FIELD)
    with open(FIELD) as handle:
        data = json.load(handle)
    controller = dict(data.get("controller") or {})
    current = "%s:%s" % (controller.get("host"), controller.get("port"))
    managed = bool((data.get("autodiscovery") or {}).get("managed"))
    print("field endpoint file: %s" % FIELD)
    print("  now:    %s   (enabled=%s, set by %s)"
          % (current, data.get("enabled"), "autodiscovery" if managed else "hand"))
    print("  wanted: %s" % endpoint)
    if data.get("schema") != "acs-hub-mover-field-v1" or data.get("enabled") is not True:
        sys.exit("STOP: the field endpoint file is not enabled, so the HUB does not take the controller "
                 "address from it; nothing was changed")

    try:
        words = probe(host, port)
    except OSError as exc:
        sys.exit("STOP: %s does not answer a state request (%s); nothing was changed" % (endpoint, exc))
    print("  %s answers: az %.4f deg, el %.4f deg" % (endpoint, words[6] / 3600.0, words[8] / 3600.0))

    if current == endpoint and not managed:
        print("already set; nothing to change")
    elif args.dry_run:
        print("dry run: nothing was changed")
    else:
        backup = "%s.bak-%s" % (FIELD, time.strftime("%Y%m%dT%H%M%S"))
        shutil.copy2(FIELD, backup)
        controller["host"] = host
        controller["port"] = port
        data["controller"] = controller
        data.pop("autodiscovery", None)          # a hand-set endpoint is authoritative
        status = os.stat(FIELD)
        tmp = FIELD + ".new"
        with open(tmp, "w") as handle:
            json.dump(data, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp, status.st_mode & 0o7777)
        try:
            os.chown(tmp, status.st_uid, status.st_gid)
        except OSError:
            pass
        os.replace(tmp, FIELD)
        print("written; the original is kept as %s" % backup)

    # ACS live control is authorised for one endpoint.  Report, never edit.
    found = sorted(set(glob.glob(os.path.join(HUB_ROOT, "**", "control-activation.json"), recursive=True)))
    for path in found:
        try:
            with open(path) as handle:
                activation = json.load(handle)
        except (OSError, ValueError) as exc:
            print("activation %s: unreadable (%s)" % (path, exc))
            continue
        mark = "matches" if activation.get("endpoint") == endpoint else "DOES NOT MATCH the new endpoint"
        print("activation %s: endpoint %s, enabled=%s - %s"
              % (path, activation.get("endpoint"), activation.get("enabled"), mark))
    if not found:
        print("no control-activation.json found under %s" % HUB_ROOT)
    print()
    print("Restart the HUB for the new endpoint to take effect.")
    print("ACS control activation is bound to the controller endpoint: where it does not match,")
    print("ACS shows state but refuses motion until the activation is issued again for %s." % endpoint)
    return 0


if __name__ == "__main__":
    sys.exit(main())
