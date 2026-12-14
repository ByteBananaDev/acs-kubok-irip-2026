#!/usr/bin/env python3
from __future__ import annotations

import argparse
import copy
import getpass
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlparse

CONFIG = Path('/etc/acs-hub/hub.json')
WORKER_ENV = Path('/etc/acs-worker/worker.env')
WG_STATUS = Path('/run/acs-hub/wireguard-status.json')
AUDIT_FILE = Path('/var/lib/acs-hub/wgtransport-audit.jsonl')
ROOT = Path(__file__).resolve().parent
AGENT = ROOT / 'node_control' / 'acs_node_agent.py'


def run(args, check=False, timeout=None):
    p = subprocess.run(
        args,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
    )
    if check and p.returncode != 0:
        raise RuntimeError((p.stderr or p.stdout or 'command_failed').strip())
    return p


def atomic_json(path, obj, mode=0o600):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    os.chmod(tmp, mode)
    os.replace(tmp, path)
    os.chmod(path, mode)


def atomic_text(path, text, mode=0o600):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(text, encoding='utf-8')
    os.chmod(tmp, mode)
    os.replace(tmp, path)
    os.chmod(path, mode)


def append_audit(event, **fields):
    row = {'ts': int(time.time()), 'event': str(event), **fields}
    AUDIT_FILE.parent.mkdir(parents=True, exist_ok=True)
    with AUDIT_FILE.open('a', encoding='utf-8') as fh:
        fh.write(json.dumps(row, ensure_ascii=False, separators=(',', ':')) + '\n')
    os.chmod(AUDIT_FILE, 0o600)


def load_agent(path=AGENT):
    path = Path(path)
    if not path.is_file():
        raise RuntimeError('node_agent_missing:' + str(path))
    spec = importlib.util.spec_from_file_location('acs_wgsecurity_agent', path)
    if not spec or not spec.loader:
        raise RuntimeError('node_agent_import_failed')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def root_authorize(cfg, password_reader=getpass.getpass, package_root=ROOT):
    package_root = Path(package_root).resolve()
    if str(package_root) not in sys.path:
        sys.path.insert(0, str(package_root))

    from acs_hub.replica import Replica
    from acs_hub.key_verifier import KeyVerifier

    device_id = str(cfg.get('device_id') or cfg.get('node_id') or '').strip()
    if not device_id:
        raise RuntimeError('hub_device_id_missing')

    auth_hub = SimpleNamespace(
        cfg=SimpleNamespace(device_id=device_id),
        replica=Replica(),
    )
    verifier = KeyVerifier(auth_hub)

    password_a = password_reader('ROOT USB A password: ')
    password_b = password_reader('ROOT USB B password: ')
    try:
        session, error = verifier.open_root(password_a, password_b)
    finally:
        password_a = None
        password_b = None

    if error or session is None:
        raise RuntimeError('root_usb_authorization_failed:' + str(error or 'unknown'))
    if getattr(session, 'level', None) != 'ROOT':
        raise RuntimeError('root_usb_level_invalid')

    key_ids = [str(x) for x in (getattr(session, 'key_ids', None) or []) if x]
    pair_id = str(getattr(session, 'pair_id', None) or '')
    if len(key_ids) != 2 or len(set(key_ids)) != 2:
        raise RuntimeError('two_distinct_root_keys_required')
    if not pair_id:
        raise RuntimeError('root_pair_id_required')

    present = set(str(x) for x in verifier.present_key_ids())
    if not set(key_ids).issubset(present):
        raise RuntimeError('root_usb_media_not_present')

    return verifier, session


def require_root_media(verifier, session):
    expected = set(str(x) for x in (getattr(session, 'key_ids', None) or []) if x)
    present = set(str(x) for x in verifier.present_key_ids())
    if len(expected) != 2 or not expected.issubset(present):
        raise RuntimeError('root_usb_media_not_present')
    return sorted(expected)


def candidate_config(cfg, args):
    out = copy.deepcopy(cfg)
    out['vps_url'] = args.vps_url.rstrip('/')
    out['wireguard'] = {
        'required': True,
        'interface': args.interface,
        'handshake_max_age_sec': max(30, int(args.handshake_max_age_sec)),
        # End-to-end route+TCP is the required service check. Kernel handshake
        # telemetry is optional because the hardened Node Agent intentionally
        # does not retain the kernel network-administration capability.
        'require_handshake': False,
        'probe_timeout_sec': max(1.0, float(args.probe_timeout_sec)),
    }
    return out


def patch_worker_env(vps_url, path=WORKER_ENV):
    path = Path(path)
    if not path.is_file():
        return False
    lines = path.read_text(encoding='utf-8').splitlines()
    out = []
    replaced = False
    for line in lines:
        if line.startswith('ACS_WORKER_VPS_URL='):
            out.append('ACS_WORKER_VPS_URL=' + vps_url)
            replaced = True
        else:
            out.append(line)
    if not replaced:
        out.append('ACS_WORKER_VPS_URL=' + vps_url)
    atomic_text(path, '\n'.join(out) + '\n', 0o600)
    return True


def validate_args(args):
    parsed = urlparse(args.vps_url)
    if parsed.scheme not in ('http', 'https') or not parsed.hostname:
        raise RuntimeError('invalid_vps_url')
    if not args.interface or '/' in args.interface or ' ' in args.interface:
        raise RuntimeError('invalid_wireguard_interface')
    wg_conf = Path('/etc/wireguard') / (args.interface + '.conf')
    if not wg_conf.is_file():
        raise RuntimeError('wireguard_config_missing:' + str(wg_conf))
    if not shutil.which('systemctl'):
        raise RuntimeError('systemctl_required')
    if not CONFIG.is_file():
        raise RuntimeError('hub_node_control_config_missing:' + str(CONFIG))
    return wg_conf


def enable_wireguard_interface(interface):
    unit = 'wg-quick@' + interface + '.service'
    p = run(['systemctl', 'enable', '--now', unit], timeout=60)
    if p.returncode != 0:
        raise RuntimeError('wireguard_start_failed:' + (p.stderr or p.stdout or str(p.returncode)))
    return unit


def preflight(agent, cfg):
    status = agent.wireguard_snapshot(cfg, write_status=False)
    if not status.get('ok'):
        details = ','.join(status.get('errors') or ['unknown'])
        raise RuntimeError('wireguard_preflight_failed:' + details)
    return status


def wait_agent_health(started_at, timeout_sec=25):
    deadline = time.time() + timeout_sec
    while time.time() < deadline:
        try:
            row = json.loads(WG_STATUS.read_text(encoding='utf-8'))
            if int(row.get('checked_at') or 0) >= int(started_at) and row.get('ok') is True:
                return row
        except Exception:
            pass
        time.sleep(1)
    raise RuntimeError('node_agent_wireguard_health_timeout')


def backup_file(path, suffix):
    path = Path(path)
    if not path.is_file():
        return None
    backup = path.with_name(path.name + suffix)
    shutil.copy2(path, backup)
    return backup


def restore_file(backup, target):
    if backup and Path(backup).is_file():
        shutil.copy2(backup, target)


def main():
    ap = argparse.ArgumentParser(
        description='Enable ACS HUB WG-only transport with physical ROOT USB A+B authorization'
    )
    ap.add_argument('--interface', default='wg-acs')
    ap.add_argument(
        '--vps-url',
        required=True,
        help='Private VPS URL routed through WireGuard, e.g. http://10.50.0.1:39999',
    )
    ap.add_argument('--handshake-max-age-sec', type=int, default=180)
    ap.add_argument('--probe-timeout-sec', type=float, default=3.0)
    ap.add_argument('--no-restart', action='store_true')
    args = ap.parse_args()

    if os.geteuid() != 0:
        raise SystemExit('Run as root')

    try:
        validate_args(args)
        cfg = json.loads(CONFIG.read_text(encoding='utf-8'))
        proposed = candidate_config(cfg, args)

        # SECURITY B76: no persistent network/VPS setting changes are allowed
        # before the existing ROOT_A + ROOT_B physical-key flow succeeds.
        verifier, session = root_authorize(cfg)
        key_ids = require_root_media(verifier, session)

        enable_wireguard_interface(args.interface)
        agent = load_agent()
        before = preflight(agent, proposed)

        # Re-scan immediately before commit so removing either key invalidates
        # the authorization just like the normal B48 configuration guard.
        key_ids = require_root_media(verifier, session)

        stamp = '.pre-wgsecurity1-' + str(int(time.time()))
        config_backup = backup_file(CONFIG, stamp)
        worker_backup = backup_file(WORKER_ENV, stamp)

        try:
            atomic_json(CONFIG, proposed, 0o600)
            patch_worker_env(proposed['vps_url'])
            append_audit(
                'wgtransport_enable',
                node_id=str(proposed.get('node_id') or proposed.get('device_id') or ''),
                interface=args.interface,
                vps_url=proposed['vps_url'],
                root_pair_id=str(getattr(session, 'pair_id', '') or ''),
                root_key_ids=key_ids,
                route_device=before.get('route_device'),
            )

            started_at = int(time.time())
            if not args.no_restart:
                for unit in ('acs-hub.service', 'acs-worker.service', 'acs-hub-node-agent.service'):
                    state = run(['systemctl', 'is-active', unit])
                    if state.returncode == 0 or unit == 'acs-hub-node-agent.service':
                        run(['systemctl', 'restart', unit], check=True, timeout=90)

                # This verifies the long-running hardened Node Agent, not only
                # the unrestricted interactive root shell.
                wait_agent_health(started_at)
            else:
                final = preflight(agent, proposed)
                if not final.get('ok'):
                    raise RuntimeError('wireguard_post_commit_check_failed')
        except Exception:
            restore_file(config_backup, CONFIG)
            restore_file(worker_backup, WORKER_ENV)
            append_audit(
                'wgtransport_rollback',
                interface=args.interface,
                reason='post_commit_validation_failed',
            )
            if not args.no_restart:
                run(['systemctl', 'restart', 'acs-hub-node-agent.service'], timeout=90)
            raise

        print('WGSECURITY1 ENABLED')
        print('interface:', args.interface)
        print('vps_url:', proposed['vps_url'])
        print('route_device:', before.get('route_device'))
        print('root_pair_id:', str(getattr(session, 'pair_id', '') or ''))
        print('backup:', config_backup)
    except Exception as exc:
        print('WGSECURITY1 FAILED:', str(exc), file=sys.stderr)
        raise SystemExit(2)


if __name__ == '__main__':
    main()
