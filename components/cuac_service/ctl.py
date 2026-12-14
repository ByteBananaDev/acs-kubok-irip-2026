"""Staged deployment tool: ``python3 -m cuac_service.ctl <action>``.

The actions are deliberately separate; none of them chains into the next::

    install            copy this release next to the legacy controller; start nothing
    stage              self-test the installed copy on the simulator (legacy keeps running)
    backup-legacy      copy the legacy controller files with a SHA-256 manifest
    cutover            stop legacy CUAC, start this service READ-ONLY on the real line
    validate-readonly  check a running read-only service (serial, USS, 12 -> 60 bytes)
    rollback           stop this service, restore and start legacy CUAC, verify it
    status             show what is installed and what is running

Nothing here enables motion.  ``cutover`` refuses a configuration that is not
read-only, and there is no action that edits ``real_motion_enabled`` or
creates the activation record.

Every path is taken from the settings below and can be re-rooted with
``--root`` (used by the tests to run the whole procedure in a sandbox).  The
tool supports hosts with systemd and hosts without it (the legacy controller
host starts programs from ``/opt/bootlocal.sh``).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import signal
import socket
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

from . import SERVICE_BUILD, SERVICE_VERSION
from .backends.real_serial import find_legacy_cuac_processes, processes_holding
from .config import Config, ConfigError, default_config_dict
from .uss import faults as fault_names

LEGACY_SHA256 = "5ac0df303bc048cefdac4320f993e0cef23f2b9e260f8dafe34a31ff41fe7657"
LEGACY_FILES = (
    "/home/tc/apps2/bin/cuac",
    "/home/tc/apps2/run.sh",
    "/home/tc/apps2/etc/motion-opu.cfg",
    "/home/tc/apps2/etc/guide-opu.cfg",
    "/opt/bootlocal.sh",
)
LEGACY_BINARY = LEGACY_FILES[0]
LEGACY_START = "/home/tc/apps2/run.sh"
STARTUP_FILES = ("/opt/bootlocal.sh", "/home/tc/apps2/run.sh")
MARK_BEGIN = "# >>> acs-cuac-service (managed, do not edit) >>>"
MARK_END = "# <<< acs-cuac-service <<<"
DISABLED = "# acs-cuac-disabled: "
START_WORD, END_WORD = 1234567890, -1234567890

EMERGENCY_SCRIPT = r"""#!/bin/sh
# EMERGENCY: switch back to the legacy controller.
#
# Plain shell on purpose: it needs neither acs-cuac-service nor its Python, so
# it works even when the new service does not start at all.  It stops the new
# service, puts the original start-up file back and starts the legacy
# controller.  The normal way back is:  acs-cuacctl rollback
#
# Written by "acs-cuacctl install" for this installation.
BACKUP_STARTUP='%(backup_startup)s'
STARTUP='%(startup)s'
LEGACY_START='%(legacy_start)s'
PIDFILE='%(pidfile)s'
PERSIST=%(persist)s

pids_by_cmdline() {
    for d in /proc/[0-9]*; do
        if tr '\000' ' ' < "$d/cmdline" 2>/dev/null | grep -q "$1"; then echo "${d#/proc/}"; fi
    done
}
pids_by_name() {
    for d in /proc/[0-9]*; do
        if [ "$(cat "$d/comm" 2>/dev/null)" = "$1" ]; then echo "${d#/proc/}"; fi
    done
}
# The bracket keeps this pattern from matching the grep that looks for it.
NEW='[c]uac_service run'

echo "EMERGENCY: back to the legacy controller"

# 1. The new service must be gone first: two masters on the drive bus are not allowed.
for pid in $(pids_by_cmdline "$NEW"); do kill "$pid" 2>/dev/null; done
n=0
while [ -n "$(pids_by_cmdline "$NEW")" ] && [ "$n" -lt 10 ]; do sleep 1; n=$((n + 1)); done
for pid in $(pids_by_cmdline "$NEW"); do kill -9 "$pid" 2>/dev/null; done
[ -n "$(pids_by_cmdline "$NEW")" ] && sleep 2
if [ -n "$(pids_by_cmdline "$NEW")" ]; then
    echo "FAILED: acs-cuac-service is still running (pid $(pids_by_cmdline "$NEW" | tr '\n' ' '))."
    echo "        The legacy controller was NOT started.  Run this as root."
    exit 1
fi
rm -f "$PIDFILE"
echo "[ok] acs-cuac-service is not running"

# 2. Start-up as it was before the cutover.
if [ -f "$BACKUP_STARTUP" ]; then
    if cp -p "$BACKUP_STARTUP" "$STARTUP"; then
        echo "[ok] start-up file restored: $STARTUP"
    else
        echo "[!!] could not write $STARTUP - the legacy controller will not start at the next boot"
    fi
else
    echo "[!!] no backup at $BACKUP_STARTUP - start-up file left as it is"
fi

# 3. The legacy controller.
if [ -n "$(pids_by_name cuac)" ]; then
    echo "[ok] legacy controller is already running"
else
    ( cd "$(dirname "$LEGACY_START")" && nohup /bin/sh "$LEGACY_START" > /tmp/cuac-restart.log 2>&1 & )
    n=0
    while [ -z "$(pids_by_name cuac)" ] && [ "$n" -lt 10 ]; do sleep 1; n=$((n + 1)); done
fi
if [ -z "$(pids_by_name cuac)" ]; then
    echo "FAILED: the legacy controller did not start (see /tmp/cuac-restart.log)"
    exit 1
fi
echo "[ok] legacy controller is running (pid $(pids_by_name cuac | tr '\n' ' '))"

# 4. Keep it across a reboot (hosts whose root file system lives in RAM).
if [ "$PERSIST" = 1 ] && command -v filetool.sh > /dev/null 2>&1; then
    filetool.sh -b > /dev/null 2>&1 && echo "[ok] saved with filetool.sh -b"
fi
echo "DONE: the legacy controller is in control again."
"""


class CtlError(RuntimeError):
    pass


def nat_rules_for_port(rules_text: str, port: int) -> List[str]:
    """NAT rules (``iptables -t nat -S`` output) that send this TCP port elsewhere.

    A REDIRECT/DNAT on the service port means clients do not reach the service
    at all, while every local check (which uses the loopback) still passes.
    """
    found: List[str] = []
    for line in rules_text.splitlines():
        words = line.split()
        if not line.startswith("-A") or not ("REDIRECT" in words or "DNAT" in words):
            continue
        for index, word in enumerate(words[:-1]):
            if word in ("--dport", "--dports", "--destination-port"):
                ports = words[index + 1].replace(":", ",").split(",")
                if str(port) in ports:
                    found.append(line.strip())
                    break
    return found


def blocking_rules_for_port(rules_text: str, port: int) -> List[str]:
    """Filter rules (``iptables -S`` output) that refuse or drop this TCP port on INPUT.

    Seen on site: ``-A INPUT -s <HUB> -p tcp --dport 8888 -j REJECT`` left behind by
    an earlier program.  The service runs, every local check passes, and exactly
    the one client that matters gets "connection refused".
    """
    found: List[str] = []
    for line in rules_text.splitlines():
        words = line.split()
        if not line.startswith("-A INPUT") or not ("REJECT" in words or "DROP" in words):
            continue
        for index, word in enumerate(words[:-1]):
            if word in ("--dport", "--dports", "--destination-port"):
                ports = words[index + 1].replace(":", ",").split(",")
                if str(port) in ports:
                    found.append(line.strip())
                    break
    return found


class Ctl:
    def __init__(self, root: str = "/", dry_run: bool = False, out=sys.stdout,
                 legacy_start: str = LEGACY_START, python: Optional[str] = None,
                 prefix: str = "/opt/acs-cuac", etc_dir: str = "/etc/acs-cuac",
                 log_dir: str = "/var/log/acs-cuac"):
        self.root = Path(root)
        self.dry_run = dry_run
        self.out = out
        self.legacy_start = legacy_start
        # Where things live.  The defaults suit a conventional host; on a host
        # whose root file system is volatile they are pointed at a place that
        # survives a reboot (``--prefix`` / ``--etc-dir`` / ``--log-dir``).
        self.layout = {"prefix": prefix, "etc_dir": etc_dir, "log_dir": log_dir}
        self.prefix = self.p(prefix)
        self.etc = self.p(etc_dir)
        self.log_dir = self.p(log_dir)
        # A Python shipped with the release is preferred over the host's.
        bundled = self.prefix / "python" / "bin" / "python3"
        self.python = python or (str(bundled) if bundled.exists() else sys.executable)
        self.config_path = self.etc / "config.json"
        self.pid_file = self.p("/var/run/acs-cuac.pid")
        self.backup_root = self.prefix / "legacy-backup"
        self.proc_root = "/proc"
        self.steps: List[Dict[str, Any]] = []

    # -- helpers ----------------------------------------------------------
    def p(self, absolute: str) -> Path:
        return self.root / absolute.lstrip("/")

    def say(self, text: str) -> None:
        print(text, file=self.out, flush=True)

    def step(self, name: str, ok: bool, detail: str = "") -> None:
        self.steps.append({"step": name, "ok": bool(ok), "detail": detail})
        self.say("[%s] %s%s" % ("ok" if ok else "FAILED", name, (" - " + detail) if detail else ""))
        if not ok:
            raise CtlError("%s: %s" % (name, detail))

    def note(self, text: str) -> None:
        self.say("     " + text)

    @staticmethod
    def sha(path: Path) -> str:
        digest = hashlib.sha256()
        with open(str(path), "rb") as handle:
            for chunk in iter(lambda: handle.read(65536), b""):
                digest.update(chunk)
        return digest.hexdigest()

    def systemd(self) -> bool:
        return self.root == Path("/") and Path("/run/systemd/system").is_dir() and shutil.which("systemctl") is not None

    def load_config(self) -> Config:
        return Config.load(str(self.config_path))

    def current(self) -> Path:
        return self.prefix / "current"

    def env(self) -> Dict[str, str]:
        env = dict(os.environ)
        env["PYTHONPATH"] = str(self.current())
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        return env

    # -- probes -----------------------------------------------------------
    @staticmethod
    def port_open(port: int, host: str = "127.0.0.1", timeout: float = 0.5) -> bool:
        try:
            with socket.create_connection((host, port), timeout=timeout):
                return True
        except OSError:
            return False

    @staticmethod
    def probe_state(port: int, host: str = "127.0.0.1", timeout: float = 3.0) -> bytes:
        """12-byte state request -> 60-byte reply, validated."""
        with socket.create_connection((host, port), timeout=timeout) as sock:
            sock.settimeout(timeout)
            sock.sendall(struct.pack("<3i", START_WORD, 12, END_WORD))
            data = b""
            while len(data) < 60:
                chunk = sock.recv(60 - len(data))
                if not chunk:
                    raise CtlError("connection closed after %d of 60 bytes" % len(data))
                data += chunk
        words = struct.unpack("<15i", data)
        if words[0] != START_WORD or words[1] != 60 or words[14] != END_WORD:
            raise CtlError("reply is not a valid 60-byte state")
        return data

    def diag(self, cfg: Config, path: str) -> Dict[str, Any]:
        url = "http://%s:%d%s" % (cfg.diagnostics.host, cfg.diagnostics.port, path)
        return json.loads(urllib.request.urlopen(url, timeout=3).read())

    def admin(self, cfg: Config, path: str) -> Dict[str, Any]:
        url = "http://%s:%d%s" % (cfg.diagnostics.host, cfg.diagnostics.port, path)
        request = urllib.request.Request(url, data=b"", method="POST")
        try:
            return json.loads(urllib.request.urlopen(request, timeout=3).read())
        except urllib.error.HTTPError as exc:
            raise CtlError("%s: %s" % (path, exc.read().decode("utf-8", "replace").strip()))

    def drives(self, cfg: Config) -> Dict[str, Any]:
        """What each drive reports now, with the fault number named."""
        out: Dict[str, Any] = {}
        for axis, item in self.diag(cfg, "/axes").items():
            state = item["state"]
            fault = item.get("fault")
            out[axis] = {
                "online": state.get("online"),
                "status_word": None if state.get("drive_status_word") is None
                else "0x%04X" % state["drive_status_word"],
                "position_deg": None if state.get("position_raw_arcsec") is None
                else round(state["position_raw_arcsec"] / 3600.0, 4),
                "fault": None if not fault else "%s %s" % (fault["id"], fault["title"]),
                "fault_ru": None if not fault else fault["ru"],
                "blockers": item.get("blockers"),
            }
        return out

    def restart(self, expect_armed: Optional[List[str]] = None) -> Dict[str, Any]:
        """Restart the service on its current configuration and check that it is healthy.

        ``expect_armed``: the axes that must be armed for motion afterwards
        (``[]``: none).  The legacy controller is not involved.
        """
        cfg = self.load_config()
        if self.legacy_processes():
            raise CtlError("the legacy controller is running: this host is not on acs-cuac-service")
        self.say("RESTART: acs-cuac-service (mode %s)" % cfg.service.mode)
        self.step("1 service stopped", self.stop_service() or True)
        self.step("2 serial line released",
                  self.wait_for(lambda: not processes_holding(cfg.serial.device, self.proc_root), 5.0))
        self.start_service()
        health: Dict[str, Any] = {}

        def up() -> bool:
            try:
                health.clear()
                health.update(self.diag(cfg, "/health"))
            except Exception:
                return False
            return bool(health["checks"]["serial_open"]) and all(health["checks"]["axes_online"].values())
        self.step("3 service started, serial line open, drives answer", self.wait_for(up, 15.0),
                  json.dumps(health.get("problems", "diagnostics API not reachable")) if not up() else "")
        drives: Dict[str, Any] = {}

        def no_faults() -> bool:
            try:
                drives.clear()
                drives.update(self.drives(cfg))
            except Exception:
                return False
            return not any(item["fault"] for item in drives.values())
        self.step("4 drives report no fault", self.wait_for(no_faults, 8.0),
                  "; ".join("%s: %s" % (axis, item["fault"]) for axis, item in drives.items() if item["fault"]))
        health.update(self.diag(cfg, "/health"))
        armed = sorted(health.get("armed_axes") or [])
        if expect_armed is not None:
            blockers = (health.get("activation") or {}).get("blockers")
            self.step("5 armed for motion: %s" % (armed or "none"), armed == sorted(expect_armed),
                      "" if armed == sorted(expect_armed)
                      else "expected %s; blockers %s" % (sorted(expect_armed), blockers))
        reply = self.probe_state(cfg.tcp.port)
        self.step("6 12-byte request -> 60-byte state reply", True, reply.hex())
        return {"armed_axes": armed, "mode": health.get("mode"), "drives": drives}

    def reset_faults(self) -> Dict[str, Any]:
        """Operator action: send the start-up words again to drives in fault."""
        cfg = self.load_config()
        if self.service_pid() is None:
            raise CtlError("the service is not running")
        before = self.drives(cfg)
        result = self.admin(cfg, "/admin/reset-faults?operator=acs-cuacctl")
        time.sleep(1.5)
        after = self.drives(cfg)
        report = {"sent": result, "before": {a: before[a]["fault"] for a in before},
                  "after": {a: after[a]["fault"] for a in after}}
        self.say(json.dumps(report, indent=2, ensure_ascii=False))
        return report

    def legacy_processes(self) -> List[Dict[str, Any]]:
        return find_legacy_cuac_processes(self.proc_root)

    def redirect_rules(self, port: int) -> List[str]:
        """NAT rules of this host that divert the service port (empty in a sandbox)."""
        tool = shutil.which("iptables")
        if self.root != Path("/") or tool is None:
            return []
        try:
            result = subprocess.run([tool, "-t", "nat", "-S"], capture_output=True, text=True, timeout=20)
        except (OSError, subprocess.SubprocessError):
            return []
        return nat_rules_for_port(result.stdout, port) if result.returncode == 0 else []

    def blocking_rules(self, port: int) -> List[str]:
        """Filter rules of this host that refuse the service port (empty in a sandbox)."""
        tool = shutil.which("iptables")
        if self.root != Path("/") or tool is None:
            return []
        try:
            result = subprocess.run([tool, "-S"], capture_output=True, text=True, timeout=20)
        except (OSError, subprocess.SubprocessError):
            return []
        return blocking_rules_for_port(result.stdout, port) if result.returncode == 0 else []

    def service_pid(self) -> Optional[int]:
        try:
            pid = int(self.pid_file.read_text().strip())
        except (OSError, ValueError):
            return None
        try:
            os.kill(pid, 0)
        except OSError:
            return None
        return pid

    def wait_for(self, predicate, timeout: float, interval: float = 0.1) -> bool:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if predicate():
                return True
            time.sleep(interval)
        return bool(predicate())

    # -- install ----------------------------------------------------------
    def install(self, source: Optional[str] = None, python_bundle: Optional[str] = None) -> None:
        package = Path(source) if source else Path(__file__).resolve().parent
        version = "%s-b%d" % (SERVICE_VERSION, SERVICE_BUILD)
        release = self.prefix / "releases" / version
        self.say("install %s -> %s" % (package, release))
        if self.dry_run:
            self.note("dry run: nothing copied")
            return
        target = release / "cuac_service"
        if target.exists():
            shutil.rmtree(str(target))
        shutil.copytree(str(package), str(target),
                        ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".pytest_cache"))
        link = self.current()
        tmp = self.prefix / ".current.new"
        if tmp.is_symlink() or tmp.exists():
            tmp.unlink()
        os.symlink(str(Path("releases") / version), str(tmp))
        os.replace(str(tmp), str(link))
        self.step("release installed", True, str(release))
        interpreter = "python3"
        if python_bundle:
            bundle = Path(python_bundle).resolve()
            if not (bundle / "bin" / "python3").exists():
                raise CtlError("%s holds no bin/python3" % bundle)
            target_python = self.prefix / "python"
            if bundle != target_python.resolve():
                staging = self.prefix / ".python.new"
                if staging.exists():
                    shutil.rmtree(str(staging))
                shutil.copytree(str(bundle), str(staging), symlinks=True)
                old_python = self.prefix / ".python.old"
                if old_python.exists():
                    shutil.rmtree(str(old_python))
                if target_python.exists():
                    os.replace(str(target_python), str(old_python))
                os.replace(str(staging), str(target_python))
                if old_python.exists():
                    shutil.rmtree(str(old_python))
            self.python = str(target_python / "bin" / "python3")
            self.step("bundled Python installed", True, self.python)
        if (self.prefix / "python" / "bin" / "python3").exists():
            # Absolute path as it will be on the host (without the sandbox root).
            interpreter = "%s/python/bin/python3" % self.layout["prefix"].rstrip("/")
            if self.root != Path("/"):
                interpreter = str(self.prefix / "python" / "bin" / "python3")
        bin_dir = self.prefix / "bin"
        bin_dir.mkdir(parents=True, exist_ok=True)
        config_path = self.config_path if self.root != Path("/") else Path(self.layout["etc_dir"]) / "config.json"
        layout_args = "--prefix %s --etc-dir %s --log-dir %s" % (
            self.layout["prefix"], self.layout["etc_dir"], self.layout["log_dir"])
        if self.root != Path("/"):
            layout_args = "--root %s %s" % (self.root, layout_args)
        launchers = (
            ("acs-cuac", "ACS_CUAC_CONFIG=%s exec %s -m cuac_service \"$@\"" % (config_path, interpreter)),
            ("acs-cuacctl", "exec %s -m cuac_service.ctl %s \"$@\"" % (interpreter, layout_args)),
        )
        for name, command in launchers:
            script = bin_dir / name
            script.write_text("#!/bin/sh\n# %s launcher (written by acs-cuacctl install)\n"
                              "export PYTHONPATH=%s PYTHONDONTWRITEBYTECODE=1\n%s\n"
                              % (name, self.current(), command))
            script.chmod(0o755)
        self._write_emergency_script(bin_dir)
        self.etc.mkdir(parents=True, exist_ok=True)
        self.log_dir.mkdir(parents=True, exist_ok=True)
        if self.config_path.exists():
            self.step("configuration kept", True, "%s was not overwritten" % self.config_path)
        else:
            data = default_config_dict()
            data["diagnostics"]["log_dir"] = str(self.log_dir)
            data["service"]["activation_file"] = str(self.etc / "real-motion-activation.json")
            self.config_path.write_text(json.dumps(data, indent=2) + "\n")
            self.step("default configuration written", True,
                      "%s (simulator backend, read-only, no motion)" % self.config_path)
        unit_dir = self.p("/etc/systemd/system")
        unit = target / "deploy" / "acs-cuac.service"
        if unit_dir.is_dir() and unit.is_file():
            # The unit must point at this layout and this interpreter.
            text = unit.read_text()
            text = text.replace("/opt/acs-cuac/current", "%s/current" % self.layout["prefix"].rstrip("/"))
            text = text.replace("/etc/acs-cuac/config.json", str(config_path))
            if interpreter != "python3":
                text = text.replace("/usr/bin/env python3", interpreter)
            (unit_dir / "acs-cuac.service").write_text(text)
            self.step("systemd unit installed", True, "not enabled, not started")
        self.note("Nothing was started.  The legacy controller, port 8888 and the serial line are untouched.")

    def _write_emergency_script(self, bin_dir: Path) -> Path:
        """``bin/legacy-on.sh``: the way back that does not depend on this code."""
        rooted = self.root != Path("/")

        def where(absolute: str) -> str:
            return str(self.p(absolute)) if rooted else absolute

        prefix = str(self.prefix) if rooted else self.layout["prefix"].rstrip("/")
        script = bin_dir / "legacy-on.sh"
        script.write_text(EMERGENCY_SCRIPT % {
            "backup_startup": "%s/legacy-backup/latest/opt/bootlocal.sh" % prefix,
            "startup": where("/opt/bootlocal.sh"),
            "legacy_start": where(self.legacy_start),
            "pidfile": str(self.pid_file) if rooted else "/var/run/acs-cuac.pid",
            "persist": "0" if rooted else "1",
        })
        script.chmod(0o755)
        self.step("emergency script written", True, "%s (plain shell, needs no Python)" % script)
        return script

    # -- stage ------------------------------------------------------------
    def stage(self) -> None:
        self.step("installed release present", (self.current() / "cuac_service").is_dir(), str(self.current()))
        try:
            cfg = self.load_config()
        except ConfigError as exc:
            self.step("configuration valid", False, str(exc))
        self.step("configuration valid", True, "mode=%s backend=%s" % (cfg.service.mode, cfg.serial.backend))
        if self.dry_run:
            self.note("dry run: self-test skipped")
            return
        result = subprocess.run([self.python, "-m", "cuac_service", "selftest", "--quiet"], env=self.env(),
                                capture_output=True, text=True, timeout=180)
        self.step("simulator self-test of the installed copy", result.returncode == 0,
                  (result.stdout + result.stderr).strip()[-300:] if result.returncode else "")
        self.note("The self-test used loopback ports and the simulator only.")

    # -- backup -----------------------------------------------------------
    def backup_legacy(self) -> Path:
        stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
        dest = self.backup_root / stamp
        manifest: Dict[str, Any] = {"schema": "acs-cuac-legacy-backup-v1", "created": stamp,
                                    "expected_cuac_sha256": LEGACY_SHA256, "files": {}}
        missing = [path for path in LEGACY_FILES if not self.p(path).is_file()]
        self.step("legacy files present", self.p(LEGACY_BINARY).is_file(),
                  ("missing: " + ", ".join(missing)) if missing else "all five")
        if self.dry_run:
            self.note("dry run: nothing copied")
            return dest
        for path in LEGACY_FILES:
            source = self.p(path)
            if not source.is_file():
                manifest["files"][path] = {"present": False}
                continue
            target = dest / path.lstrip("/")
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(str(source), str(target))
            digest = self.sha(target)
            if digest != self.sha(source):
                raise CtlError("backup of %s does not match its source" % path)
            manifest["files"][path] = {"present": True, "sha256": digest, "size": target.stat().st_size,
                                       "mode": oct(source.stat().st_mode & 0o7777)}
        binary = manifest["files"][LEGACY_BINARY]["sha256"]
        manifest["cuac_matches_expected"] = binary == LEGACY_SHA256
        (dest / "MANIFEST.json").write_text(json.dumps(manifest, indent=2) + "\n")
        latest = self.backup_root / "latest"
        if latest.is_symlink() or latest.exists():
            latest.unlink()
        os.symlink(stamp, str(latest))
        self.step("legacy backup written", True, str(dest))
        if not manifest["cuac_matches_expected"]:
            self.note("WARNING: cuac sha256 %s differs from the analysed binary %s" % (binary, LEGACY_SHA256))
        return dest

    def verify_backup(self) -> Dict[str, Any]:
        latest = self.backup_root / "latest"
        manifest_path = latest / "MANIFEST.json"
        if not manifest_path.is_file():
            raise CtlError("no legacy backup found - run backup-legacy first")
        manifest = json.loads(manifest_path.read_text())
        for path, info in manifest["files"].items():
            if not info.get("present"):
                continue
            copy = latest / path.lstrip("/")
            if not copy.is_file() or self.sha(copy) != info["sha256"]:
                raise CtlError("backup copy of %s is missing or damaged" % path)
        if not manifest["files"].get(LEGACY_BINARY, {}).get("present"):
            raise CtlError("backup holds no legacy cuac binary")
        manifest["_dir"] = str(latest.resolve())
        return manifest

    # -- legacy start-up --------------------------------------------------
    def _disable_legacy_startup(self) -> List[str]:
        changed: List[str] = []
        for path in STARTUP_FILES:
            file = self.p(path)
            if not file.is_file():
                continue
            lines = file.read_text().splitlines()
            out: List[str] = []
            touched = False
            for line in lines:
                stripped = line.strip()
                if (path == "/opt/bootlocal.sh" and not stripped.startswith("#")
                        and ("apps2/run.sh" in stripped or "/cuac" in stripped or stripped.endswith("cuac"))):
                    out.append(DISABLED + line)
                    touched = True
                else:
                    out.append(line)
            if path == "/opt/bootlocal.sh" and MARK_BEGIN not in "\n".join(out):
                out += [MARK_BEGIN, "%s/bin/acs-cuacctl start >/dev/null 2>&1 &" % self.prefix, MARK_END]
                touched = True
            if touched:
                file.write_text("\n".join(out) + "\n")
                changed.append(path)
        return changed

    def _restore_legacy_startup(self, manifest: Dict[str, Any]) -> List[str]:
        restored: List[str] = []
        for path, info in manifest["files"].items():
            if not info.get("present"):
                continue
            copy = Path(manifest["_dir"]) / path.lstrip("/")
            target = self.p(path)
            if target.is_file() and self.sha(target) == info["sha256"]:
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(str(copy), str(target))
            os.chmod(str(target), int(info.get("mode", "0o755"), 8))
            restored.append(path)
        return restored

    def _persist(self) -> None:
        tool = shutil.which("filetool.sh")
        if tool and self.root == Path("/"):
            subprocess.run([tool, "-b"], capture_output=True, timeout=120)
            self.note("persisted with filetool.sh -b")

    # -- service start / stop ---------------------------------------------
    def start_service(self) -> None:
        if self.systemd():
            subprocess.run(["systemctl", "start", "acs-cuac"], check=True, timeout=60)
            return
        if self.service_pid():
            return
        self.log_dir.mkdir(parents=True, exist_ok=True)
        self.pid_file.parent.mkdir(parents=True, exist_ok=True)
        log = open(str(self.log_dir / "service.out"), "ab")
        process = subprocess.Popen([self.python, "-m", "cuac_service", "run", "--config", str(self.config_path)],
                                   env=self.env(), stdout=log, stderr=subprocess.STDOUT,
                                   stdin=subprocess.DEVNULL, start_new_session=True)
        log.close()
        self.pid_file.write_text("%d\n" % process.pid)

    def stop_service(self) -> bool:
        if self.systemd():
            subprocess.run(["systemctl", "stop", "acs-cuac"], timeout=60)
            return True
        pid = self.service_pid()
        if pid is None:
            return False
        os.kill(pid, signal.SIGTERM)
        if not self.wait_for(lambda: self.service_pid() is None or not _alive(pid), 10.0):
            os.kill(pid, signal.SIGKILL)
        try:
            os.waitpid(pid, os.WNOHANG)
        except OSError:
            pass
        try:
            self.pid_file.unlink()
        except OSError:
            pass
        return True

    # -- cutover ----------------------------------------------------------
    def cutover(self, ack_unverified_idle: bool = False) -> None:
        self.say("CUTOVER: legacy CUAC -> acs-cuac-service (read-only, no motion)")
        manifest = None
        try:
            manifest = self.verify_backup()
            self.step("1 legacy backup verified", True, manifest["_dir"])
        except CtlError as exc:
            self.step("1 legacy backup verified", False, str(exc))
        try:
            cfg = self.load_config()
        except ConfigError as exc:
            self.step("2 new configuration valid", False, str(exc))
        problems = []
        if cfg.serial.backend != "real":
            problems.append("serial.backend must be 'real' (is %r)" % cfg.serial.backend)
        if cfg.service.mode != "read_only":
            problems.append("service.mode must be 'read_only' for the cutover")
        if cfg.service.real_motion_enabled:
            problems.append("service.real_motion_enabled must be false for the cutover")
        if any(cfg.axes.get(axis).motion_enabled for axis in ("az", "el")):
            problems.append("axes.*.motion_enabled must be false for the cutover")
        if os.path.exists(cfg.service.activation_file):
            problems.append("an activation record exists (%s) - remove it" % cfg.service.activation_file)
        self.step("2 new configuration valid and read-only", not problems, "; ".join(problems))
        if not cfg.uss.profile_validated_against_capture:
            self.note("uss.profile_validated_against_capture is false: the motion telegrams are not")
            self.note("validated against a live capture.  Sent in read-only mode (zero set-point): start-up")
            self.note("words %s, then 0x%04X to every drive - as the legacy controller does after its start."
                      % (" ".join("0x%04X" % word for word in cfg.uss.startup_control_words) or "none",
                         cfg.uss.control_word_disabled))
            self.step("2b unverified idle telegram acknowledged", ack_unverified_idle,
                      "" if ack_unverified_idle else
                      "compare `print-telegrams` with a capture of the legacy controller, or pass "
                      "--acknowledge-unverified-idle-telegram")
        redirected = self.redirect_rules(cfg.tcp.port)
        for rule in redirected:
            self.note("NAT rule: %s" % rule)
            self.note("remove:   iptables -t nat -D %s" % rule[3:])
        self.step("2c port %d is not diverted by a NAT rule" % cfg.tcp.port, not redirected,
                  "" if not redirected else "clients sent to another port would never reach the service")
        blocked = self.blocking_rules(cfg.tcp.port)
        for rule in blocked:
            self.note("filter rule: %s" % rule)
            self.note("remove:      iptables -D %s" % rule[3:])
        self.step("2d port %d is not refused by a firewall rule" % cfg.tcp.port, not blocked,
                  "" if not blocked else "the clients named in these rules would get 'connection refused'")
        if self.dry_run:
            self.note("dry run: stopping here; nothing was changed")
            return
        result = subprocess.run([self.python, "-m", "cuac_service", "selftest", "--quiet"], env=self.env(),
                                capture_output=True, text=True, timeout=180)
        self.step("3 simulator self-test", result.returncode == 0,
                  (result.stdout + result.stderr).strip()[-300:] if result.returncode else "")
        legacy = self.legacy_processes()
        for process in legacy:
            os.kill(process["pid"], signal.SIGTERM)
        gone = self.wait_for(lambda: not self.legacy_processes(), 8.0)
        if not gone:
            for process in self.legacy_processes():
                os.kill(process["pid"], signal.SIGKILL)
            gone = self.wait_for(lambda: not self.legacy_processes(), 4.0)
        self.step("4 legacy CUAC stopped", gone, "%d process(es)" % len(legacy))
        try:
            free = self.wait_for(lambda: not self.port_open(cfg.tcp.port), 5.0)
            self.step("5 port %d is free" % cfg.tcp.port, free, "" if free else "something still listens")
            holders = processes_holding(cfg.serial.device, self.proc_root)
            self.step("6 only one USS master", not holders,
                      "" if not holders else "%s is still open by pid %s" % (cfg.serial.device, holders))
            changed = self._disable_legacy_startup()
            self.note("legacy start-up disabled in: %s" % (", ".join(changed) or "nothing to change"))
            self.start_service()
            up = self.wait_for(lambda: self.port_open(cfg.tcp.port), 15.0)
            self.step("7 new service started in read-only mode", up, "" if up else "port did not open")
            self._validate(cfg, numbered=True)
        except CtlError:
            self.say("CUTOVER FAILED - rolling back to the legacy controller")
            self.rollback()
            raise
        if self.systemd():
            subprocess.run(["systemctl", "enable", "acs-cuac"], capture_output=True, timeout=60)
        self._persist()
        self.step("13 motion is NOT enabled", True,
                  "real_motion_enabled=false; enabling it is a separate, manual commissioning step")
        self.note("Back to the legacy controller:  %s/bin/acs-cuacctl rollback" % self.layout["prefix"].rstrip("/"))
        self.note("If that does not run:           sh %s/bin/legacy-on.sh" % self.layout["prefix"].rstrip("/"))

    def _validate(self, cfg: Config, numbered: bool = False) -> None:
        def name(number: int, text: str) -> str:
            return ("%d %s" % (number, text)) if numbered else text

        health = None

        def serial_open() -> bool:
            nonlocal health
            try:
                health = self.diag(cfg, "/health")
            except Exception:
                return False
            return bool(health["checks"]["serial_open"])
        self.step(name(8, "serial line open"), self.wait_for(serial_open, 10.0),
                  "" if health else "diagnostics API not reachable")
        self.step(name(8, "service is read-only"),
                  health["mode"] == "read_only" and not health["real_motion_armed"] and not health["armed_axes"],
                  "mode=%s armed=%s" % (health["mode"], health["armed_axes"]))

        def polling() -> bool:
            try:
                return any(self.diag(cfg, "/health")["checks"]["axes_online"].values())
            except Exception:
                return False
        online = self.wait_for(polling, 10.0)
        axes = self.diag(cfg, "/health")["checks"]["axes_online"]
        self.step(name(9, "USS polling answered"), online, json.dumps(axes))

        # A gap in polling puts the drives into fault F01910; the start-up words
        # clear it, as the legacy controller's own start does.  A drive left in
        # fault means this service is not equivalent here: do not stay on it.
        faults: Dict[str, Any] = {}

        def no_faults() -> bool:
            try:
                view = self.diag(cfg, "/axes")
            except Exception:
                return False
            faults.clear()
            for axis, item in view.items():
                state = item["state"]
                if state.get("online") and state.get("drive_fault"):
                    faults[axis] = {"status_word": "0x%04X" % (state.get("drive_status_word") or 0),
                                    "fault_code": state.get("drive_fault_code"),
                                    "fault": fault_names.text(state.get("drive_fault_code") or None)}
            return not faults
        self.step(name(9, "drives report no fault"), self.wait_for(no_faults, 6.0), json.dumps(faults) if faults else "")
        try:
            reply = self.probe_state(cfg.tcp.port)
            self.step(name(10, "12-byte request -> 60-byte state reply"), True, reply.hex())
            again = self.probe_state(cfg.tcp.port)
            self.step(name(11, "repeatable state read (as ACS read_state does)"), len(again) == 60)
        except (OSError, CtlError) as exc:
            self.step(name(10, "12-byte request -> 60-byte state reply"), False, str(exc))
        panel = self.diag(cfg, "/panel")
        self.step(name(12, "front panel state path"), True,
                  "%d panel client(s), %d state-only client(s); mode %s" % (
                      panel["front_panel_client_count"], len(panel["state_only_clients"]),
                      panel["front_panel"]["mode"]))
        metrics = self.diag(cfg, "/metrics")
        self.step(name(12, "no non-idle telegram was attempted"), metrics["uss_tx_guard_blocks"] == 0,
                  "tx_guard_blocks=%s" % metrics["uss_tx_guard_blocks"])

    def validate_readonly(self) -> None:
        self._validate(self.load_config())

    # -- rollback ---------------------------------------------------------
    def rollback(self) -> None:
        self.say("ROLLBACK: acs-cuac-service -> legacy CUAC")
        manifest = self.verify_backup()
        self.step("backup verified", True, manifest["_dir"])
        try:
            cfg = self.load_config()
            port, device = cfg.tcp.port, cfg.serial.device
        except ConfigError:
            port, device = 8888, "/dev/ttyS0"
        if self.dry_run:
            self.note("dry run: nothing was changed")
            return
        stopped = self.stop_service()
        if self.systemd():
            subprocess.run(["systemctl", "disable", "acs-cuac"], capture_output=True, timeout=60)
        self.step("1 new service stopped", self.wait_for(lambda: self.service_pid() is None, 10.0),
                  "was running" if stopped else "was not running")
        released = self.wait_for(lambda: not processes_holding(device, self.proc_root), 5.0)
        self.step("2 serial line released", released)
        restored = self._restore_legacy_startup(manifest)
        self.step("3 legacy start-up restored from the backup", True, ", ".join(restored) or "already original")
        if not self.legacy_processes():
            start = self.p(self.legacy_start)
            if not start.is_file():
                self.step("4 legacy CUAC started", False, "%s not found" % start)
            subprocess.Popen(["/bin/sh", str(start)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             stdin=subprocess.DEVNULL, start_new_session=True, cwd=str(start.parent))
        self.step("4 legacy CUAC started", self.wait_for(lambda: bool(self.legacy_processes()), 10.0))
        self.step("5 port %d answers" % port, self.wait_for(lambda: self.port_open(port), 15.0))
        try:
            reply = self.probe_state(port)
            self.step("6 12-byte request -> 60-byte state reply", True, reply.hex())
        except (OSError, CtlError) as exc:
            self.step("6 12-byte request -> 60-byte state reply", False, str(exc))
        self._persist()

    # -- status -----------------------------------------------------------
    def status(self) -> Dict[str, Any]:
        info: Dict[str, Any] = {
            "installed": (self.current() / "cuac_service").is_dir(),
            "release": os.readlink(str(self.current())) if self.current().is_symlink() else None,
            "config": str(self.config_path) if self.config_path.is_file() else None,
            "service_pid": self.service_pid(),
            "legacy_cuac": self.legacy_processes(),
            "legacy_backup": None,
        }
        try:
            info["legacy_backup"] = self.verify_backup()["_dir"]
        except CtlError as exc:
            info["legacy_backup_problem"] = str(exc)
        if info["config"]:
            try:
                cfg = self.load_config()
                info["mode"] = cfg.service.mode
                info["backend"] = cfg.serial.backend
                info["real_motion_enabled"] = cfg.service.real_motion_enabled
                info["port_open"] = self.port_open(cfg.tcp.port)
                try:
                    info["health"] = self.diag(cfg, "/health")
                except Exception:
                    info["health"] = None
                try:
                    info["drives"] = self.drives(cfg)
                except Exception:
                    info["drives"] = None
            except ConfigError as exc:
                info["config_error"] = str(exc)
        self.say(json.dumps(info, indent=2, default=str, ensure_ascii=False))
        return info


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    try:
        with open("/proc/%d/stat" % pid) as handle:
            return handle.read().split(") ")[-1].split()[0] != "Z"
    except OSError:
        return True


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="acs-cuacctl", description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--root", default="/", help="re-root every path (sandbox / tests)")
    parser.add_argument("--dry-run", action="store_true", help="check and report, change nothing")
    parser.add_argument("--legacy-start", default=LEGACY_START)
    parser.add_argument("--prefix", default="/opt/acs-cuac", help="where releases, launchers and backups live")
    parser.add_argument("--etc-dir", default="/etc/acs-cuac", help="where config.json lives")
    parser.add_argument("--log-dir", default="/var/log/acs-cuac", help="event journal and raw recordings")
    sub = parser.add_subparsers(dest="action")
    install = sub.add_parser("install")
    install.add_argument("--source", help="package directory to install (default: this one)")
    install.add_argument("--python-bundle", help="directory of a self-contained Python to install alongside")
    sub.add_parser("stage")
    sub.add_parser("backup-legacy")
    cutover = sub.add_parser("cutover")
    cutover.add_argument("--acknowledge-unverified-idle-telegram", action="store_true")
    sub.add_parser("validate-readonly")
    sub.add_parser("rollback")
    sub.add_parser("status")
    sub.add_parser("start")
    sub.add_parser("stop")
    sub.add_parser("reset-faults")
    restart = sub.add_parser("restart")
    restart.add_argument("--expect-armed", help="comma separated axes that must be armed afterwards; 'none'")
    args = parser.parse_args(argv)
    if not args.action:
        parser.print_help()
        return 2
    ctl = Ctl(args.root, args.dry_run, legacy_start=args.legacy_start, prefix=args.prefix,
              etc_dir=args.etc_dir, log_dir=args.log_dir)
    try:
        if args.action == "install":
            ctl.install(args.source, args.python_bundle)
        elif args.action == "stage":
            ctl.stage()
        elif args.action == "backup-legacy":
            ctl.backup_legacy()
        elif args.action == "cutover":
            ctl.cutover(args.acknowledge_unverified_idle_telegram)
        elif args.action == "validate-readonly":
            ctl.validate_readonly()
        elif args.action == "rollback":
            ctl.rollback()
        elif args.action == "status":
            ctl.status()
        elif args.action == "start":
            ctl.start_service()
        elif args.action == "stop":
            ctl.stop_service()
        elif args.action == "reset-faults":
            ctl.reset_faults()
        elif args.action == "restart":
            expect = args.expect_armed
            ctl.restart(None if expect is None else [a for a in expect.split(",") if a and a != "none"])
    except (CtlError, ConfigError) as exc:
        print("acs-cuacctl: %s" % exc, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
