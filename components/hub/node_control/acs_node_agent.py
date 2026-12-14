#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import shutil
import sqlite3
import socket
import ssl
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

PROTOCOL = 'ACS-NODE-CONTROL-2.0'
CONFIG_FILE = Path('/etc/acs-hub/hub.json')
STATE_FILE = Path('/var/lib/acs-hub/node-control.json')
SERVICE_MAP_FILE = Path('/etc/acs-hub/node-control-services.json')
VM_ROOT = Path(os.environ.get('ACS_HUB_VM_ROOT', '/var/lib/acs-hub/vm')).resolve()
_VM_DATA_DEFAULT = str(VM_ROOT / 'data') if os.environ.get('ACS_HUB_VM_ROOT') else '/data/acs-hub/vm-data'
VM_DATA_ROOT = Path(os.environ.get('ACS_HUB_VM_DATA_ROOT', _VM_DATA_DEFAULT)).resolve()
VM_TEMPLATE_ROOT = Path(os.environ.get('ACS_HUB_VM_TEMPLATE_ROOT', str(VM_ROOT / 'templates'))).resolve()
VM_ISO_ROOT = Path(os.environ.get('ACS_HUB_VM_ISO_ROOT', str(VM_ROOT / 'iso'))).resolve()
VM_TEMPLATE_ROLE = 'cache'
VM_BUILTIN_PINNED_TEMPLATES = (
    'ubuntu-24.04-server.qcow2',
    'ubuntu-26.04-server.qcow2',
    'debian-13-server.qcow2',
    'fedora-44-server.qcow2',
    'rocky-9-server.qcow2',
    'almalinux-10-server.qcow2',
)
VM_WINDOWS_MEDIA = {
    'windows11-enterprise-ltsc-2024-eval-x64.iso': 'Windows 11 Enterprise LTSC 2024 Evaluation',
    'windows-server-2025-eval-x64.iso': 'Windows Server 2025 Evaluation',
    'virtio-win.iso': 'Windows VirtIO drivers',
}
SYNC_NOW_MARKER = Path('/run/acs-hub/sync-now')
WIREGUARD_STATUS_FILE = Path('/run/acs-hub/wireguard-status.json')
INTERVAL_SEC = max(5, int(os.environ.get('ACS_NODE_CONTROL_INTERVAL_SEC', '10')))
MAX_FS_ENTRIES = 250

DEFAULT_SERVICES = {
    'hub': 'acs-hub.service',
    'research': 'acs-hub-researchd.service',
    'worker': 'acs-worker.service',
    'sandbox': 'acs-worker-sandboxd.service',
    'mover': 'acs-mover.service',
    'rx': 'acs-rx.service',
    'dataset-sync': 'acs-dataset-sync.service',
    'stream': 'acs-stream-bus.service',
    'updater': 'acs-hub-update.service',
}
UNIT_RE = re.compile(r'acs-[A-Za-z0-9_.@-]+[.]service')
PROTECTED_SERVICE_UNITS = {'acs-hub-node-agent.service'}
VM_NAME_RE = re.compile(r'^[A-Za-z0-9._-]{2,48}$')
TEMPLATE_RE = re.compile(r'^[A-Za-z0-9._-]{1,80}$')

def load_json(path: Path, fallback=None):
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except Exception:
        return {} if fallback is None else fallback

def atomic_json(path: Path, obj, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    os.chmod(tmp, mode)
    os.replace(tmp, path)
    try:
        os.chmod(path, mode)
    except Exception:
        pass

def atomic_text(path: Path, text: str, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(text, encoding='utf-8')
    os.chmod(tmp, mode)
    os.replace(tmp, path)
    os.chmod(path, mode)

def run(args, timeout=30):
    p = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=timeout)
    return p.returncode, p.stdout.strip(), p.stderr.strip()

def wireguard_settings(cfg):
    raw = cfg.get('wireguard') if isinstance(cfg.get('wireguard'), dict) else {}
    return {
        'configured': bool(raw),
        'required': bool(raw.get('required', False)),
        'interface': str(raw.get('interface') or 'wg-acs').strip(),
        'handshake_max_age_sec': max(30, int(raw.get('handshake_max_age_sec') or 180)),
        'require_handshake': bool(raw.get('require_handshake', False)),
        'probe_timeout_sec': max(1.0, float(raw.get('probe_timeout_sec') or 3.0)),
    }

def _route_device(host):
    if not shutil.which('ip'):
        return None, 'ip_command_missing'
    try:
        infos = socket.getaddrinfo(str(host), None, socket.AF_UNSPEC, socket.SOCK_STREAM)
        target = infos[0][4][0] if infos else str(host)
    except Exception as exc:
        return None, 'dns_failed:' + str(exc)
    rc, out, err = run(['ip', 'route', 'get', str(target)], timeout=5)
    if rc != 0:
        return None, err or out or 'route_lookup_failed'
    parts = out.split()
    try:
        idx = parts.index('dev')
        return parts[idx + 1], None
    except Exception:
        return None, 'route_device_missing'

def _wireguard_handshake(interface):
    if not shutil.which('wg'):
        return None, 'wg_command_missing'
    rc, out, err = run(['wg', 'show', interface, 'latest-handshakes'], timeout=5)
    if rc != 0:
        return None, err or out or 'wg_show_failed'
    latest = 0
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 2:
            try:
                latest = max(latest, int(parts[-1]))
            except Exception:
                pass
    return latest, None

def wireguard_snapshot(cfg, *, write_status=True):
    settings = wireguard_settings(cfg)
    result = {
        **settings,
        'ok': not settings['required'],
        'interface_present': False,
        'interface_up': False,
        'route_device': None,
        'route_via_interface': False,
        'vps_host': None,
        'vps_port': None,
        'tcp_ok': False,
        'latest_handshake_at': None,
        'handshake_age_sec': None,
        'handshake_available': False,
        'handshake_ok': None,
        'checked_at': int(time.time()),
        'errors': [],
        'warnings': [],
    }
    if not settings['configured']:
        if settings['required']:
            result['errors'].append('wireguard_config_missing')
        if write_status:
            atomic_json(WIREGUARD_STATUS_FILE, result, 0o644)
        return result

    interface = settings['interface']
    if not interface:
        result['errors'].append('wireguard_interface_missing')
    elif not shutil.which('ip'):
        result['errors'].append('ip_command_missing')
    else:
        rc, out, err = run(['ip', '-j', 'link', 'show', 'dev', interface], timeout=5)
        if rc == 0:
            result['interface_present'] = True
            try:
                rows = json.loads(out or '[]')
                flags = set(rows[0].get('flags') or []) if rows else set()
                oper = str(rows[0].get('operstate') or '').upper() if rows else ''
                result['interface_up'] = ('UP' in flags) or oper in ('UP', 'UNKNOWN')
            except Exception:
                result['interface_up'] = True
        else:
            result['errors'].append('wireguard_interface_missing:' + (err or interface))

    base = str(cfg.get('vps_url') or '').strip()
    try:
        parsed = urllib.parse.urlparse(base)
        host = parsed.hostname
        port = parsed.port or (443 if parsed.scheme == 'https' else 80)
    except Exception:
        host = None
        port = None
    result['vps_host'] = host
    result['vps_port'] = port
    if not host or not port:
        result['errors'].append('vps_url_invalid')
    else:
        route_dev, route_error = _route_device(host)
        result['route_device'] = route_dev
        result['route_via_interface'] = bool(route_dev and route_dev == interface)
        if route_error:
            result['errors'].append('route:' + str(route_error))
        elif not result['route_via_interface']:
            result['errors'].append('route_not_wireguard:' + str(route_dev or 'none'))

        if result['route_via_interface']:
            try:
                with socket.create_connection((host, int(port)), timeout=settings['probe_timeout_sec']):
                    result['tcp_ok'] = True
            except Exception as exc:
                result['errors'].append('vps_tcp:' + str(exc))

    latest, hs_error = _wireguard_handshake(interface)
    if hs_error:
        message = 'handshake:' + hs_error
        if settings['require_handshake']:
            result['errors'].append(message)
        else:
            result['warnings'].append(message)
    else:
        result['handshake_available'] = True
        if latest:
            age = max(0, int(time.time()) - int(latest))
            result['latest_handshake_at'] = int(latest)
            result['handshake_age_sec'] = age
            result['handshake_ok'] = age <= settings['handshake_max_age_sec']
            if not result['handshake_ok']:
                message = 'handshake_stale:' + str(age)
                if settings['require_handshake']:
                    result['errors'].append(message)
                else:
                    result['warnings'].append(message)
        else:
            result['handshake_ok'] = False
            if settings['require_handshake']:
                result['errors'].append('handshake_missing')
            else:
                result['warnings'].append('handshake_missing')

    transport_ok = bool(
        result['interface_present']
        and result['interface_up']
        and result['route_via_interface']
        and result['tcp_ok']
    )
    if settings['require_handshake']:
        transport_ok = transport_ok and result['handshake_ok'] is True
    result['ok'] = transport_ok
    if write_status:
        try:
            atomic_json(WIREGUARD_STATUS_FILE, result, 0o644)
        except Exception:
            pass
    return result

def require_wireguard_transport(cfg):
    status = wireguard_snapshot(cfg)
    if wireguard_settings(cfg)['required'] and not status.get('ok'):
        raise RuntimeError('wireguard_transport_unavailable:' + ','.join(status.get('errors') or ['unknown']))
    return status

def service_map():
    out = dict(DEFAULT_SERVICES)
    raw = load_json(SERVICE_MAP_FILE, {})
    if isinstance(raw, dict):
        for alias, unit in raw.items():
            alias = str(alias or '').strip()
            unit = str(unit or '').strip()
            if re.fullmatch(r'[A-Za-z0-9._:-]{1,80}', alias) and UNIT_RE.fullmatch(unit) and unit not in PROTECTED_SERVICE_UNITS:
                out[alias] = unit
    return out

def resolve_service(component):
    comp = str(component or '').strip()
    services = service_map()
    if comp in services:
        unit = services[comp]
        if unit in PROTECTED_SERVICE_UNITS:
            raise ValueError('protected_service_not_controllable')
        return unit
    raise ValueError('service_not_allowlisted')

def unit_state(unit):
    if unit not in set(service_map().values()):
        raise ValueError('unit_not_allowlisted')
    rc, out, err = run([
        'systemctl', 'show', unit,
        '--property=LoadState',
        '--property=ActiveState',
        '--property=SubState',
        '--value',
    ], timeout=10)
    vals = out.splitlines()
    while len(vals) < 3:
        vals.append('')
    return {
        'unit': unit,
        'load_state': vals[0] or ('not-found' if rc else 'unknown'),
        'active_state': vals[1] or 'unknown',
        'sub_state': vals[2] or 'unknown',
        'query_rc': rc,
        'query_error': err or None,
    }

def process_state(unit):
    if unit not in set(service_map().values()):
        raise ValueError('unit_not_allowlisted')
    rc, out, err = run([
        'systemctl', 'show', unit,
        '--property=LoadState,ActiveState,SubState,MainPID,MemoryCurrent,CPUUsageNSec,NRestarts,ExecMainStatus',
    ], timeout=10)
    values = {}
    for line in out.splitlines():
        if '=' in line:
            k, v = line.split('=', 1)
            values[k] = v
    def number(name):
        try: return int(values.get(name) or 0)
        except Exception: return 0
    return {
        'unit': unit,
        'load_state': values.get('LoadState') or ('not-found' if rc else 'unknown'),
        'active_state': values.get('ActiveState') or 'unknown',
        'sub_state': values.get('SubState') or 'unknown',
        'pid': number('MainPID'),
        'memory_bytes': number('MemoryCurrent'),
        'cpu_nsec': number('CPUUsageNSec'),
        'restarts': number('NRestarts'),
        'exit_status': number('ExecMainStatus'),
        'query_rc': rc,
        'query_error': err or None,
    }

def process_inventory():
    out = {}
    for alias, unit in sorted(service_map().items()):
        try:
            out[alias] = process_state(unit)
        except Exception as exc:
            out[alias] = {'unit': unit, 'active_state': 'unknown', 'error': str(exc)}
    return out

def unit_loaded(unit):
    try:
        return unit_state(unit).get('load_state') == 'loaded'
    except Exception:
        return False

def parse_env_file(path):
    out = {}
    try:
        for raw in Path(path).read_text(encoding='utf-8').splitlines():
            line = raw.strip()
            if not line or line.startswith('#') or '=' not in line:
                continue
            key, value = line.split('=', 1)
            out[key.strip()] = value.strip()
    except Exception:
        return {}
    return out

def memory_total_mb():
    try:
        for line in Path('/proc/meminfo').read_text().splitlines():
            if line.startswith('MemTotal:'):
                return int(line.split()[1]) // 1024
    except Exception:
        pass
    return None

def memory_available_mb():
    try:
        for line in Path('/proc/meminfo').read_text().splitlines():
            if line.startswith('MemAvailable:'):
                return int(line.split()[1]) // 1024
    except Exception:
        pass
    return None

def gpu_inventory():
    if shutil.which('nvidia-smi'):
        rc, out, _ = run([
            'nvidia-smi',
            '--query-gpu=index,name,memory.total',
            '--format=csv,noheader,nounits',
        ], timeout=10)
        if rc == 0:
            devices = []
            for line in out.splitlines():
                parts = [p.strip() for p in line.split(',')]
                if len(parts) >= 3:
                    try:
                        mem = int(float(parts[2]))
                    except Exception:
                        mem = None
                    devices.append({'index': parts[0], 'name': parts[1], 'memory_total_mb': mem})
            return {'vendor': 'nvidia', 'count': len(devices), 'devices': devices}
    return {'count': 0, 'devices': []}

def resource_snapshot():
    root = Path('/data/acs-hub')
    try:
        root.mkdir(parents=True, exist_ok=True)
        du = shutil.disk_usage(root)
        disk = {'path': str(root), 'total_bytes': du.total, 'used_bytes': du.used, 'free_bytes': du.free}
    except Exception:
        disk = {}
    return {
        'cpu_logical': os.cpu_count() or 1,
        'memory_total_mb': memory_total_mb(),
        'memory_available_mb': memory_available_mb(),
        'disk': disk,
        'gpu': gpu_inventory(),
    }

def stream_bus_snapshot():
    status = load_json(Path(os.environ.get('ACS_STREAM_STATUS_FILE', '/run/acs-stream-bus/status.json')), {})
    env = parse_env_file('/etc/acs-stream-bus.env')
    def _port(name, default):
        try:
            value = int(env.get(name) or os.environ.get(name) or default)
        except Exception:
            value = default
        return value if 1 <= value <= 65535 else default
    input_port = _port('ACS_STREAM_INPUT_PORT', 7355)
    output_port = _port('ACS_STREAM_OUTPUT_PORT', 7356)
    bind = str(env.get('ACS_STREAM_BIND') or os.environ.get('ACS_STREAM_BIND') or '0.0.0.0')
    out = {
        'service': 'acs-stream-bus',
        'active': bool(status),
        'bind': bind,
        'input_port': input_port,
        'output_port': output_port,
        'protocol': 'raw-tcp',
        'fanout': True,
        'vm_host': '192.168.122.1',
        'vm_endpoint': f'192.168.122.1:{output_port}',
        'producer_endpoint': f'{bind}:{input_port}',
        'consumer_endpoint': f'{bind}:{output_port}',
    }
    if isinstance(status, dict):
        for key in ('producer_connected','producer_peer','subscriber_count','bytes_in','bytes_out','dropped_clients','started_at','updated_at'):
            if key in status:
                out[key] = status.get(key)
    return out

def storage_inventory(cfg):
    current = {
        'hot_root': cfg.get('hot_root'),
        'dataset_root': cfg.get('dataset_root'),
        'research_result_root': cfg.get('research_result_root'),
        'sync_policy': cfg.get('sync_policy', 'daily'),
        'retention_after_verified_sync_hours': cfg.get('retention_after_verified_sync_hours', 48),
        'min_free_gb': cfg.get('min_free_gb', 20),
        'sync_pressure_free_gb': cfg.get('sync_pressure_free_gb', 40),
    }
    mounts = []
    if shutil.which('lsblk'):
        rc, out, _ = run(['lsblk', '-J', '-b', '-o', 'NAME,KNAME,TYPE,SIZE,FSTYPE,MOUNTPOINTS,MODEL,SERIAL,ROTA'], timeout=10)
        if rc == 0:
            try:
                tree = json.loads(out)
                def walk(items):
                    for item in items or []:
                        mps = item.get('mountpoints') or []
                        if isinstance(mps, str):
                            mps = [mps]
                        for mp in mps:
                            if mp:
                                try:
                                    du = shutil.disk_usage(mp)
                                    free = du.free
                                    used = du.used
                                except Exception:
                                    free = used = None
                                mounts.append({
                                    'name': item.get('name'),
                                    'kname': item.get('kname'),
                                    'type': item.get('type'),
                                    'size': item.get('size'),
                                    'fstype': item.get('fstype'),
                                    'mountpoint': mp,
                                    'model': item.get('model'),
                                    'serial': item.get('serial'),
                                    'rotational': item.get('rota'),
                                    'free_bytes': free,
                                    'used_bytes': used,
                                })
                        walk(item.get('children'))
                walk(tree.get('blockdevices'))
            except Exception:
                mounts = []
    return {'current': current, 'mounts': mounts}

def data_flow_snapshot(cfg):
    states = {}
    db_path = Path(str(cfg.get('dataset_db') or '/var/lib/acs-hub/datasets.db'))
    if db_path.is_file():
        try:
            db = sqlite3.connect(str(db_path))
            db.row_factory = sqlite3.Row
            for row in db.execute("SELECT state,COUNT(*) AS n,COALESCE(SUM(size),0) AS bytes FROM datasets GROUP BY state"):
                states[str(row['state'])] = {'count': int(row['n']), 'bytes': int(row['bytes'])}
            db.close()
        except Exception:
            states = {}
    research_root = Path(str(cfg.get('research_result_root') or '/data/acs-hub/workspaces/research-processors/results'))
    research_pending = 0
    research_synced = 0
    if research_root.is_dir():
        try:
            for d in research_root.iterdir():
                if not d.is_dir() or d.is_symlink() or not (d / '.acs-runtime.json').is_file():
                    continue
                if (d / '.acs-synced').is_file():
                    research_synced += 1
                else:
                    research_pending += 1
        except OSError:
            pass
    dataset_target = str(cfg.get('dataset_target') or 'vps')
    research_target = str(cfg.get('research_target') or 'vps')
    return {
        'dataset_target': dataset_target,
        'research_target': research_target,
        'vps_url': str(cfg.get('vps_url') or ''),
        'sync_policy': str(cfg.get('sync_policy') or 'daily'),
        'retention_after_verified_sync_hours': int(cfg.get('retention_after_verified_sync_hours') or 48),
        'dataset_states': states,
        'research': {'pending_jobs': research_pending, 'synced_jobs': research_synced},
        'routes': [
            {'name': 'dataset', 'from': str(cfg.get('dataset_root') or ''), 'to': 'VPS datasets' if dataset_target == 'vps' else 'local-only', 'enabled': dataset_target == 'vps'},
            {'name': 'research', 'from': str(cfg.get('research_result_root') or ''), 'to': 'VPS research' if research_target == 'vps' else 'local-only', 'enabled': research_target == 'vps'},
        ],
    }

def hub_safe(cfg):
    status_path = Path(cfg.get('status_file', '/run/acs-hub/status.json'))
    status = load_json(status_path, {})
    if not status:
        return False, 'hub_status_missing'
    if not bool(status.get('update_safe')):
        return False, 'hub_update_safe_false'
    for key in ('recording', 'packing', 'critical_mover_action'):
        if status.get(key):
            return False, 'hub_busy:' + key
    return True, None

def research_registration():
    env = parse_env_file('/etc/acs-hub/research.env')
    host = str(env.get('ACS_RESEARCHD_HOST') or '').strip()
    port = str(env.get('ACS_RESEARCHD_PORT') or '40120').strip()
    token = str(env.get('ACS_RESEARCH_PROCESSOR_TOKEN') or '').strip()
    role = str(env.get('ACS_RESEARCH_NODE_ROLE') or 'edge').strip()
    if not host or host in ('0.0.0.0', '127.0.0.1', 'localhost', '::1') or len(token) < 32:
        return None
    try:
        port_num = int(port)
    except Exception:
        return None
    if not 1 <= port_num <= 65535:
        return None
    return {'url': f'http://{host}:{port_num}', 'token': token, 'transport': 'wireguard', 'node_role': role}

def docker_image_present(name):
    if not shutil.which('docker'):
        return False
    rc, _, _ = run(['docker', 'image', 'inspect', name], timeout=20)
    return rc == 0

def configure_lab_worker(cfg, desired):
    boot = desired.get('worker_bootstrap') if isinstance(desired.get('worker_bootstrap'), dict) else {}
    worker_id = str(boot.get('worker_id') or '').strip()
    worker_token = str(boot.get('worker_token') or '').strip()
    if not re.fullmatch(r'[A-Za-z0-9._:-]{1,120}', worker_id):
        return False, 'worker_bootstrap_id_invalid'
    if len(worker_token) < 32:
        return False, 'worker_bootstrap_token_missing'
    if not Path('/opt/acs-worker/current/RUN_WORKER.sh').is_file():
        return False, 'worker_runtime_not_installed'
    if not Path('/opt/acs-worker/current/RUN_SANDBOXD.sh').is_file():
        return False, 'worker_sandbox_runtime_not_installed'

    existing = parse_env_file('/etc/acs-worker/worker.env')
    sandbox_token = str(existing.get('ACS_SANDBOX_TOKEN') or '')
    if len(sandbox_token) < 32:
        sandbox_token = secrets.token_urlsafe(48)
    resources = resource_snapshot()
    cpu_total = max(1, int(resources.get('cpu_logical') or 1))
    mem_total = max(1024, int(resources.get('memory_total_mb') or 1024))
    gpu_count = max(0, int((resources.get('gpu') or {}).get('count') or 0))
    cpu_pool = max(1, cpu_total - 2)
    mem_pool = max(1024, mem_total - min(4096, max(1024, mem_total // 4)))
    env = {
        'ACS_WORKER_VPS_URL': str(cfg.get('vps_url') or '').rstrip('/'),
        'ACS_WORKER_ID': worker_id,
        'ACS_WORKER_TOKEN': worker_token,
        'ACS_WORKER_DATA_DIR': '/var/lib/acs-worker',
        'ACS_WORKER_CACHE_MAX_GB': str(existing.get('ACS_WORKER_CACHE_MAX_GB') or '100'),
        'ACS_WORKER_MIN_FREE_GB': str(existing.get('ACS_WORKER_MIN_FREE_GB') or '10'),
        'ACS_WORKER_PART_MAX_AGE_HOURS': '24',
        'ACS_WORKER_TRANSFER_CHUNK_MB': '16',
        'ACS_WORKER_POLL_SEC': '3',
        'ACS_WORKER_MAX_CONCURRENT_JOBS': '1',
        'ACS_WORKER_HEARTBEAT_SEC': '15',
        'ACS_WORKER_RESULT_RETRY_SEC': '86400',
        'ACS_WORKER_STATUS_FILE': '/run/acs-worker/status.json',
        'ACS_SANDBOX_URL': 'http://127.0.0.1:40110',
        'ACS_SANDBOX_TOKEN': sandbox_token,
        'ACS_SANDBOX_DIR': '/var/lib/acs-worker/sandbox',
        'ACS_SANDBOX_INPUT_ROOT': '/var/lib/acs-worker/staging',
        'ACS_DATASET_DIR': '/var/lib/acs-worker/staging',
        'ACS_SANDBOX_TOTAL_CPU': str(cpu_pool),
        'ACS_SANDBOX_TOTAL_MEMORY_MB': str(mem_pool),
        'ACS_SANDBOX_TOTAL_GPU_COUNT': str(gpu_count),
        'ACS_SANDBOX_MAX_CPU': str(cpu_pool),
        'ACS_SANDBOX_MAX_MEMORY_MB': str(mem_pool),
        'ACS_SANDBOX_MAX_GPU_COUNT': str(gpu_count),
        'ACS_SANDBOX_MAX_TIMEOUT_SEC': '21600',
        'ACS_SANDBOX_MAX_RESULT_GB': '50',
        'ACS_SANDBOX_MIN_FREE_GB': '10',
        'ACS_SANDBOX_DISK_WATCH_INTERVAL_SEC': '1',
    }
    if not env['ACS_WORKER_VPS_URL']:
        return False, 'worker_vps_url_missing'
    atomic_text(Path('/etc/acs-worker/worker.env'), ''.join(f'{k}={v}\n' for k, v in env.items()), 0o600)
    images = ('acs-sandbox-python:1.7.7.2', 'acs-sandbox-c:1.7.7.2')
    if not all(docker_image_present(name) for name in images):
        build = Path('/opt/acs-worker/current/sandboxd/build_images.sh')
        if not build.is_file():
            return False, 'worker_image_builder_missing'
        rc, out, err = run(['bash', str(build)], timeout=1800)
        if rc != 0:
            return False, 'worker_image_build_failed:' + (err or out or str(rc))
    return True, None

def service_action(component, action):
    unit = resolve_service(component)
    if action not in ('start', 'stop', 'restart'):
        raise ValueError('service_action_invalid')
    state = unit_state(unit)
    if state.get('load_state') != 'loaded':
        raise ValueError('service_unit_missing:' + unit)
    rc, out, err = run(['systemctl', action, unit], timeout=90)
    if rc != 0:
        raise RuntimeError(err or out or 'systemctl_' + action + '_failed')
    return {'component': component, 'unit': unit, 'action': action, 'state': unit_state(unit)}

def desired_service_apply(cfg, desired, state):
    services = desired.get('services') if isinstance(desired.get('services'), dict) else {}
    if not services:
        return True, None, {}
    wants_worker = any(str(k) in ('worker', 'sandbox') and str(v) == 'running' for k, v in services.items())
    if wants_worker:
        ok, error = configure_lab_worker(cfg, desired)
        if not ok:
            return False, error, {}
    results = {}
    for component, wanted in services.items():
        if wanted not in ('running', 'stopped'):
            return False, 'service_state_invalid:' + str(component), results
        try:
            unit = resolve_service(component)
        except Exception as exc:
            return False, str(exc), results
        current = unit_state(unit)
        if current.get('load_state') != 'loaded':
            if wanted == 'stopped':
                results[component] = {'ok': True, 'changed': False, 'reason': 'unit_not_installed'}
                continue
            return False, 'service_unit_missing:' + unit, results
        active = current.get('active_state') == 'active'
        if (wanted == 'running' and active) or (wanted == 'stopped' and not active):
            results[component] = {'ok': True, 'changed': False}
            continue
        if wanted == 'stopped':
            safe, reason = hub_safe(cfg)
            if not safe:
                return False, reason, results
        action = 'start' if wanted == 'running' else 'stop'
        try:
            results[component] = {'ok': True, 'changed': True, **service_action(component, action)}
        except Exception as exc:
            results[component] = {'ok': False, 'error': str(exc)}
            return False, str(exc), results
    return True, None, results

def allowed_path_roots(cfg):
    roots = []
    for key in ('hot_root', 'dataset_root', 'research_result_root'):
        raw = cfg.get(key)
        if raw:
            try:
                roots.append(Path(raw).resolve())
            except Exception:
                pass
    roots.append(VM_ROOT.resolve())
    roots.append(VM_DATA_ROOT.resolve())
    uniq = []
    for r in roots:
        if r not in uniq:
            uniq.append(r)
    return uniq

def safe_managed_path(cfg, raw, allow_root=True):
    if not raw:
        raise ValueError('path_required')
    p = Path(str(raw)).expanduser().resolve()
    for root in allowed_path_roots(cfg):
        try:
            rel = p.relative_to(root)
            if not allow_root and str(rel) == '.':
                raise ValueError('managed_root_operation_forbidden')
            return p
        except ValueError:
            continue
    raise ValueError('path_outside_managed_roots')

def safe_storage_root(raw):
    if not raw:
        raise ValueError('storage_path_required')
    p = Path(str(raw)).expanduser().resolve()
    allowed = [Path('/data'), Path('/mnt'), Path('/srv'), Path('/var/lib/acs-hub')]
    if not any(p == root or root in p.parents for root in allowed):
        raise ValueError('storage_path_outside_allowed_mounts')
    return p

def fs_list(cfg, raw):
    p = safe_managed_path(cfg, raw or cfg.get('dataset_root'))
    if not p.exists():
        raise FileNotFoundError(str(p))
    if not p.is_dir():
        st = p.stat()
        return {'path': str(p), 'entries': [{'name': p.name, 'path': str(p), 'type': 'file', 'size': st.st_size, 'mtime': int(st.st_mtime)}]}
    entries = []
    for child in sorted(p.iterdir(), key=lambda x: x.name.lower())[:MAX_FS_ENTRIES]:
        try:
            st = child.lstat()
            entries.append({
                'name': child.name,
                'path': str(child),
                'type': 'symlink' if child.is_symlink() else 'dir' if child.is_dir() else 'file',
                'size': st.st_size,
                'mtime': int(st.st_mtime),
            })
        except OSError:
            continue
    return {'path': str(p), 'entries': entries, 'truncated': len(entries) >= MAX_FS_ENTRIES}

def apply_storage_policy(cfg, policy):
    if not isinstance(policy, dict) or not policy:
        return {'changed': False, 'config': storage_inventory(cfg).get('current', {})}
    new_cfg = dict(cfg)
    for key in ('hot_root', 'dataset_root', 'research_result_root'):
        if key in policy:
            p = safe_storage_root(policy[key])
            p.mkdir(parents=True, exist_ok=True)
            new_cfg[key] = str(p)
    if 'sync_policy' in policy:
        sync = str(policy['sync_policy'])
        if sync not in ('manual', 'immediate', 'daily', 'weekly'):
            raise ValueError('sync_policy_invalid')
        new_cfg['sync_policy'] = sync
    for key in ('retention_after_verified_sync_hours', 'min_free_gb', 'sync_pressure_free_gb'):
        if key in policy:
            value = float(policy[key])
            if value < 0:
                raise ValueError('storage_policy_number_invalid')
            new_cfg[key] = int(value) if value.is_integer() else value
    changed = any(new_cfg.get(k) != cfg.get(k) for k in (
        'hot_root', 'dataset_root', 'research_result_root', 'sync_policy',
        'retention_after_verified_sync_hours', 'min_free_gb', 'sync_pressure_free_gb'
    ))
    if not changed:
        return {'changed': False, 'config': storage_inventory(cfg).get('current', {})}
    safe, reason = hub_safe(cfg)
    if not safe:
        raise RuntimeError(reason)
    atomic_json(CONFIG_FILE, new_cfg, 0o600)
    cfg.clear()
    cfg.update(new_cfg)
    if unit_loaded(resolve_service('hub')):
        rc, out, err = run(['systemctl', 'restart', resolve_service('hub')], timeout=90)
        if rc != 0:
            raise RuntimeError(err or out or 'hub_restart_failed_after_storage_change')
    return {'changed': True, 'config': storage_inventory(cfg).get('current', {})}

def apply_data_flow_policy(cfg, policy):
    if not isinstance(policy, dict) or not policy:
        return {'changed': False, 'data_flow': data_flow_snapshot(cfg)}
    new_cfg = dict(cfg)
    for key in ('dataset_target', 'research_target'):
        if key in policy:
            value = str(policy[key])
            if value not in ('vps', 'local'):
                raise ValueError('data_flow_target_invalid')
            new_cfg[key] = value
    if 'sync_policy' in policy:
        value = str(policy['sync_policy'])
        if value not in ('manual', 'immediate', 'daily', 'weekly'):
            raise ValueError('sync_policy_invalid')
        new_cfg['sync_policy'] = value
    if 'retention_after_verified_sync_hours' in policy:
        value = float(policy['retention_after_verified_sync_hours'])
        if value < 0:
            raise ValueError('data_flow_retention_invalid')
        new_cfg['retention_after_verified_sync_hours'] = int(value) if value.is_integer() else value
    keys = ('dataset_target','research_target','sync_policy','retention_after_verified_sync_hours')
    changed = any(new_cfg.get(k) != cfg.get(k) for k in keys)
    if not changed:
        return {'changed': False, 'data_flow': data_flow_snapshot(cfg)}
    safe, reason = hub_safe(cfg)
    if not safe:
        raise RuntimeError(reason)
    atomic_json(CONFIG_FILE, new_cfg, 0o600)
    cfg.clear()
    cfg.update(new_cfg)
    if unit_loaded(resolve_service('hub')):
        rc, out, err = run(['systemctl', 'restart', resolve_service('hub')], timeout=90)
        if rc != 0:
            raise RuntimeError(err or out or 'hub_restart_failed_after_data_flow_change')
    return {'changed': True, 'data_flow': data_flow_snapshot(cfg)}

def vm_tools_ready():
    return all(shutil.which(x) for x in ('virsh', 'virt-install', 'qemu-img'))

VM_PRESETS = {
    'minimal': {
        'id': 'minimal',
        'label': 'Минимальная VM',
        'description': 'Минимум ресурсов для консольных утилит, тестов и небольших служб.',
        'template': 'ubuntu-24.04-server',
        'allowed_templates': ['ubuntu-24.04-server'],
        'vcpus': 1,
        'memory_mb': 1024,
        'disk_gb': 12,
        'data_disk_gb': 20,
        'graphical': False,
        'desktop': None,
        'packages': ['qemu-guest-agent', 'netcat-openbsd'],
    },
    'server': {
        'id': 'server',
        'label': 'Сервер',
        'description': 'Универсальная VM без графического интерфейса; локальный диск рассчитан на рабочие данные и кэш.',
        'template': 'ubuntu-24.04-server',
        'allowed_templates': ['ubuntu-24.04-server'],
        'vcpus': 2,
        'memory_mb': 2048,
        'disk_gb': 20,
        'data_disk_gb': 40,
        'graphical': False,
        'desktop': None,
        'packages': ['qemu-guest-agent', 'python3-numpy', 'netcat-openbsd'],
    },
    'desktop-lite': {
        'id': 'desktop-lite',
        'label': 'Лёгкий рабочий стол',
        'description': 'XFCE с небольшим потреблением памяти и компактным локальным рабочим диском.',
        'template': 'ubuntu-24.04-server',
        'allowed_templates': ['ubuntu-24.04-server'],
        'vcpus': 2,
        'memory_mb': 4096,
        'disk_gb': 25,
        'data_disk_gb': 40,
        'graphical': True,
        'desktop': 'xfce',
        'packages': [
            'qemu-guest-agent', 'python3-numpy', 'netcat-openbsd',
            'xfce4', 'lightdm', 'lightdm-gtk-greeter',
            'dbus-x11', 'x11-xserver-utils', 'xfce4-terminal', 'thunar',
        ],
    },
    'desktop': {
        'id': 'desktop',
        'label': 'Рабочая станция',
        'description': 'Полноценная графическая VM с локальным рабочим пространством; входные и выходные данные хранятся отдельно.',
        'template': 'ubuntu-24.04-server',
        'allowed_templates': ['ubuntu-24.04-server'],
        'vcpus': 4,
        'memory_mb': 8192,
        'disk_gb': 35,
        'data_disk_gb': 60,
        'graphical': True,
        'desktop': 'xfce',
        'packages': [
            'qemu-guest-agent', 'python3-numpy', 'netcat-openbsd',
            'xfce4', 'xfce4-goodies', 'lightdm',
            'lightdm-gtk-greeter', 'dbus-x11', 'x11-xserver-utils',
            'xfce4-terminal', 'thunar', 'mousepad', 'ristretto',
        ],
    },
    'radio': {
        'id': 'radio',
        'label': 'GNU Radio',
        'description': 'Графическая VM для SDR и GNU Radio; локальный DATA-диск — под временные IQ-данные, кэш и проекты.',
        'template': 'ubuntu-24.04-server',
        'allowed_templates': ['ubuntu-24.04-server'],
        'vcpus': 4,
        'memory_mb': 8192,
        'disk_gb': 40,
        'data_disk_gb': 80,
        'graphical': True,
        'desktop': 'xfce',
        'packages': [
            'qemu-guest-agent', 'gnuradio', 'python3-numpy', 'netcat-openbsd',
            'xfce4', 'xfce4-goodies', 'lightdm', 'lightdm-gtk-greeter',
            'dbus-x11', 'x11-xserver-utils', 'xfce4-terminal', 'thunar',
        ],
    },
    'developer': {
        'id': 'developer',
        'label': 'Разработка',
        'description': 'Рабочая станция с Git, Python, C/C++, CMake и локальным местом под сборки и проекты.',
        'template': 'ubuntu-24.04-server',
        'allowed_templates': ['ubuntu-24.04-server'],
        'vcpus': 6,
        'memory_mb': 12288,
        'disk_gb': 40,
        'data_disk_gb': 60,
        'graphical': True,
        'desktop': 'xfce',
        'packages': [
            'qemu-guest-agent', 'python3-numpy', 'netcat-openbsd',
            'xfce4', 'xfce4-goodies', 'lightdm',
            'lightdm-gtk-greeter', 'dbus-x11', 'x11-xserver-utils',
            'xfce4-terminal', 'thunar', 'mousepad', 'git', 'build-essential',
            'python3-venv', 'python3-pip', 'cmake', 'ninja-build',
        ],
    },
    'workstation-large': {
        'id': 'workstation-large',
        'label': 'Большая рабочая станция',
        'description': 'Усиленный профиль с увеличенным локальным рабочим диском без старого резервирования на 500 ГБ.',
        'template': 'ubuntu-24.04-server',
        'allowed_templates': ['ubuntu-24.04-server'],
        'vcpus': 8,
        'memory_mb': 16384,
        'disk_gb': 50,
        'data_disk_gb': 100,
        'graphical': True,
        'desktop': 'xfce',
        'packages': [
            'qemu-guest-agent', 'python3-numpy', 'netcat-openbsd',
            'xfce4', 'xfce4-goodies', 'lightdm',
            'lightdm-gtk-greeter', 'dbus-x11', 'x11-xserver-utils',
            'xfce4-terminal', 'thunar', 'mousepad',
        ],
    },
    'custom': {
        'id': 'custom',
        'label': 'Настроить вручную',
        'description': 'Выберите ОС, графическую оболочку и дополнительные компоненты самостоятельно.',
        'template': 'ubuntu-24.04-server',
        'vcpus': 2,
        'memory_mb': 4096,
        'disk_gb': 25,
        'data_disk_gb': 40,
        'graphical': False,
        'desktop': 'none',
        'packages': [],
        'custom': True,
    },
}

VM_CUSTOMIZATION = {
    'ubuntu-24.04-server': {
        'label': 'Ubuntu 24.04 LTS',
        'family': 'apt',
        'desktops': {
            'none': {'label': 'Без графики', 'packages': [], 'display_manager': None},
            'gnome': {'label': 'GNOME', 'packages': ['ubuntu-desktop-minimal'], 'display_manager': 'gdm'},
            'xfce': {'label': 'XFCE', 'packages': ['xubuntu-desktop-minimal'], 'display_manager': 'lightdm'},
            'kde': {'label': 'KDE Plasma', 'packages': ['kubuntu-desktop'], 'display_manager': 'sddm'},
            'lxqt': {'label': 'LXQt', 'packages': ['lubuntu-desktop'], 'display_manager': 'sddm'},
            'mate': {'label': 'MATE', 'packages': ['ubuntu-mate-desktop'], 'display_manager': 'lightdm'},
            'cinnamon': {'label': 'Cinnamon', 'packages': ['cinnamon-desktop-environment', 'lightdm'], 'display_manager': 'lightdm'},
        },
        'components': ['base-tools','git','dev-tools','python-science','containers','gnuradio'],
    },
    'ubuntu-26.04-server': {
        'label': 'Ubuntu 26.04 LTS',
        'family': 'apt',
        'desktops': {
            'none': {'label': 'Без графики', 'packages': [], 'display_manager': None},
            'gnome': {'label': 'GNOME', 'packages': ['ubuntu-desktop-minimal'], 'display_manager': 'gdm'},
            'xfce': {'label': 'XFCE', 'packages': ['xubuntu-desktop-minimal'], 'display_manager': 'lightdm'},
            'kde': {'label': 'KDE Plasma', 'packages': ['kubuntu-desktop'], 'display_manager': 'sddm'},
            'lxqt': {'label': 'LXQt', 'packages': ['lubuntu-desktop'], 'display_manager': 'sddm'},
            'mate': {'label': 'MATE', 'packages': ['mate-desktop-environment-core', 'lightdm'], 'display_manager': 'lightdm'},
            'cinnamon': {'label': 'Cinnamon', 'packages': ['cinnamon-desktop-environment', 'lightdm'], 'display_manager': 'lightdm'},
        },
        'components': ['base-tools','git','dev-tools','python-science','containers','gnuradio'],
    },
    'debian-13-server': {
        'label': 'Debian 13',
        'family': 'apt',
        'desktops': {
            'none': {'label': 'Без графики', 'packages': [], 'display_manager': None},
            'gnome': {'label': 'GNOME', 'packages': ['task-gnome-desktop'], 'display_manager': 'gdm'},
            'xfce': {'label': 'XFCE', 'packages': ['task-xfce-desktop', 'lightdm'], 'display_manager': 'lightdm'},
            'kde': {'label': 'KDE Plasma', 'packages': ['task-kde-desktop', 'sddm'], 'display_manager': 'sddm'},
            'lxqt': {'label': 'LXQt', 'packages': ['task-lxqt-desktop', 'sddm'], 'display_manager': 'sddm'},
            'mate': {'label': 'MATE', 'packages': ['task-mate-desktop', 'lightdm'], 'display_manager': 'lightdm'},
            'cinnamon': {'label': 'Cinnamon', 'packages': ['task-cinnamon-desktop', 'lightdm'], 'display_manager': 'lightdm'},
        },
        'components': ['base-tools','git','dev-tools','python-science','containers','gnuradio'],
    },
    'fedora-44-server': {
        'label': 'Fedora 44',
        'family': 'dnf',
        'desktop_install': 'environment',
        'desktops': {
            'none': {'label': 'Без графики', 'group': None, 'display_manager': None},
            'gnome': {'label': 'GNOME', 'group': 'workstation-product-environment', 'display_manager': 'gdm'},
            'xfce': {'label': 'XFCE', 'group': 'xfce-desktop-environment', 'display_manager': 'lightdm'},
            'kde': {'label': 'KDE Plasma', 'group': 'kde-desktop-environment', 'display_manager': 'sddm'},
            'lxqt': {'label': 'LXQt', 'group': 'lxqt-desktop-environment', 'display_manager': 'sddm'},
            'mate': {'label': 'MATE', 'group': 'mate-desktop-environment', 'display_manager': 'lightdm'},
            'cinnamon': {'label': 'Cinnamon', 'group': 'cinnamon-desktop-environment', 'display_manager': 'lightdm'},
        },
        'components': ['base-tools','git','dev-tools','python-science','containers','gnuradio'],
    },
    'rocky-9-server': {
        'label': 'Rocky Linux 9',
        'family': 'dnf',
        'desktops': {
            'none': {'label': 'Без графики', 'group': None, 'display_manager': None},
            'gnome': {'label': 'GNOME', 'group': 'Server with GUI', 'display_manager': 'gdm'},
            'xfce': {'label': 'XFCE', 'group': 'Xfce', 'display_manager': 'lightdm', 'epel': True},
        },
        'components': ['base-tools','git','dev-tools','python-science','containers'],
    },
    'almalinux-10-server': {
        'label': 'AlmaLinux 10',
        'family': 'dnf',
        'desktops': {
            'none': {'label': 'Без графики', 'group': None, 'display_manager': None},
            'gnome': {'label': 'GNOME', 'group': 'Server with GUI', 'display_manager': 'gdm'},
            'kde': {'label': 'KDE Plasma', 'group': 'KDE Plasma Workspaces', 'display_manager': 'sddm', 'epel': True},
        },
        'components': ['base-tools','git','dev-tools','python-science','containers'],
    },
}

VM_COMPONENT_LABELS = {
    'base-tools': 'Базовые утилиты',
    'git': 'Git',
    'dev-tools': 'Средства разработки',
    'python-science': 'Python Scientific',
    'containers': 'Контейнеры',
    'gnuradio': 'GNU Radio',
}

VM_COMPONENT_PACKAGES = {
    'apt': {
        'base-tools': ['curl','wget','unzip','ca-certificates'],
        'git': ['git'],
        'dev-tools': ['build-essential','cmake','ninja-build','python3-venv','python3-pip'],
        'python-science': ['python3-numpy','python3-scipy','python3-matplotlib'],
        'containers': ['docker.io'],
        'gnuradio': ['gnuradio'],
    },
    'dnf': {
        'base-tools': ['curl','wget','htop','unzip','ca-certificates'],
        'git': ['git'],
        'dev-tools': ['gcc','gcc-c++','make','cmake','ninja-build','python3-pip'],
        'python-science': ['python3-numpy','python3-scipy','python3-matplotlib'],
        'containers': ['podman'],
        'gnuradio': ['gnuradio'],
    },
}

def vm_customization_public():
    out = {}
    for template_id, spec in VM_CUSTOMIZATION.items():
        out[template_id] = {
            'label': spec.get('label'),
            'desktops': [{'id': k, 'label': v.get('label')} for k, v in spec.get('desktops', {}).items()],
            'components': [{'id': k, 'label': VM_COMPONENT_LABELS.get(k, k)} for k in spec.get('components', [])],
        }
    return out

def vm_custom_plan(template_id, desktop_id, component_ids):
    spec = VM_CUSTOMIZATION.get(str(template_id))
    if not spec:
        raise ValueError('vm_custom_template_unsupported')
    desktop_id = str(desktop_id or 'none')
    desktop = spec.get('desktops', {}).get(desktop_id)
    if not desktop:
        raise ValueError('vm_desktop_unsupported')
    components = []
    for raw in component_ids or []:
        cid = str(raw)
        if cid not in spec.get('components', []):
            raise ValueError('vm_component_unsupported')
        if cid not in components:
            components.append(cid)
    family = spec.get('family')
    packages = ['qemu-guest-agent']
    for cid in components:
        packages.extend(VM_COMPONENT_PACKAGES.get(family, {}).get(cid, []))
    commands = []
    if family == 'apt':
        packages.extend(desktop.get('packages') or [])
        unique = []
        for pkg in packages:
            if pkg not in unique:
                unique.append(pkg)
        commands.append('DEBIAN_FRONTEND=noninteractive apt-get update')
        commands.append('DEBIAN_FRONTEND=noninteractive apt-get install -y ' + ' '.join(unique))
    elif family == 'dnf':
        commands.append('dnf -y install ' + ' '.join(dict.fromkeys(packages)))
        if desktop.get('epel'):
            commands.append('dnf -y install epel-release')
            commands.append('dnf config-manager --set-enabled crb || true')
        group = desktop.get('group')
        if group:
            if spec.get('desktop_install') == 'environment':
                commands.append('dnf -y environment install ' + json.dumps(str(group)))
            else:
                commands.append('dnf -y group install ' + json.dumps(str(group)))
        dm = desktop.get('display_manager')
        if dm == 'lightdm':
            commands.append('dnf -y install lightdm')
        elif dm == 'sddm':
            commands.append('dnf -y install sddm')
    else:
        raise ValueError('vm_custom_family_unsupported')
    return {
        'id': 'custom',
        'label': 'Настроить вручную',
        'description': 'Пользовательская конфигурация',
        'vcpus': 2,
        'memory_mb': 4096,
        'disk_gb': 25,
        'data_disk_gb': 40,
        'graphical': desktop_id != 'none',
        'desktop': desktop_id,
        'display_manager': desktop.get('display_manager'),
        'packages': [],
        'install_commands': commands,
        'components': components,
    }

def vm_presets():
    return [
        {k: v for k, v in preset.items() if k != 'packages'}
        for preset in VM_PRESETS.values()
    ]

def vm_pinned_templates():
    raw = os.environ.get('ACS_HUB_VM_PINNED_TEMPLATES')
    names = list(VM_BUILTIN_PINNED_TEMPLATES) if raw is None else [x.strip() for x in raw.split(',') if x.strip()]
    out = set()
    for name in names:
        value = str(name or '').strip()
        if not value:
            continue
        if not value.endswith('.qcow2'):
            value += '.qcow2'
        if TEMPLATE_RE.fullmatch(value[:-len('.qcow2')]):
            out.add(value)
    return out

def vm_install_media():
    root = VM_ISO_ROOT
    rows = []
    for filename, label in VM_WINDOWS_MEDIA.items():
        p = root / filename
        rows.append({
            'filename': filename,
            'label': label,
            'path': str(p),
            'available': p.is_file(),
            'size_bytes': int(p.stat().st_size) if p.is_file() else 0,
        })
    return rows

def vm_templates():
    root = VM_TEMPLATE_ROOT
    if not root.is_dir():
        return []
    rows = []
    for p in sorted(root.glob('*.qcow2')):
        if not p.is_file():
            continue
        name = p.stem
        if not TEMPLATE_RE.fullmatch(name):
            continue
        info = {}
        if shutil.which('qemu-img'):
            rc, out, _ = run(['qemu-img', 'info', '--output=json', str(p)], timeout=20)
            if rc == 0:
                try:
                    info = json.loads(out or '{}')
                except Exception:
                    info = {}
        rows.append({
            'name': name,
            'filename': p.name,
            'size_bytes': p.stat().st_size,
            'virtual_size_bytes': int(info.get('virtual-size') or 0),
            'format': str(info.get('format') or 'qcow2'),
        })
    return rows

def vm_default_network():
    if not shutil.which('virsh'):
        return {'name': 'default', 'available': False, 'active': False}
    rc, out, _ = run(['virsh', 'net-info', 'default'], timeout=10)
    active = rc == 0 and any(line.lower().startswith('active:') and 'yes' in line.lower() for line in out.splitlines())
    return {'name': 'default', 'available': rc == 0, 'active': active}

def vm_path_storage(path):
    root = Path(path)
    try:
        root.mkdir(parents=True, exist_ok=True)
        du = shutil.disk_usage(root)
        return {
            'path': str(root),
            'total_bytes': int(du.total),
            'used_bytes': int(du.used),
            'free_bytes': int(du.free),
        }
    except Exception as exc:
        return {'path': str(root), 'error': str(exc)}

def vm_retained_data_disks():
    root = VM_DATA_ROOT
    if not root.is_dir():
        return []
    active = set()
    if shutil.which('virsh'):
        rc, out, _ = run(['virsh', 'list', '--all', '--name'], timeout=15)
        if rc == 0:
            active = {x.strip() for x in out.splitlines() if x.strip().startswith('acs-')}
    rows = []
    for p in sorted(root.glob('acs-*-data.qcow2')):
        domain = p.name[:-len('-data.qcow2')]
        if domain in active:
            continue
        st = p.stat()
        info = {}
        if shutil.which('qemu-img'):
            rc, out, _ = run(['qemu-img', 'info', '--output=json', str(p)], timeout=20)
            if rc == 0:
                try: info = json.loads(out or '{}')
                except Exception: info = {}
        rows.append({
            'name': domain[4:] if domain.startswith('acs-') else domain,
            'domain': domain,
            'path': str(p),
            'virtual_size_bytes': int(info.get('virtual-size') or 0),
            'file_size_bytes': int(st.st_size),
            'allocated_bytes': int(getattr(st, 'st_blocks', 0) * 512),
            'retained': True,
        })
    return rows

def vm_capacity_snapshot():
    host_vcpus = max(1, int(os.cpu_count() or 1))
    host_memory = max(512, int(memory_total_mb() or 512))
    reserve_vcpus = max(1, min(host_vcpus, int(os.environ.get('ACS_VM_RESERVE_VCPUS', '4'))))
    reserve_memory = max(512, min(host_memory, int(os.environ.get('ACS_VM_RESERVE_MEMORY_MB', '4096'))))
    running = [row for row in vm_inventory() if row.get('running')]
    used_vcpus = sum(max(0, int(row.get('vcpus') or 0)) for row in running)
    used_memory = sum(max(0, int(row.get('memory_mb') or 0)) for row in running)
    limit_vcpus = max(0, host_vcpus - reserve_vcpus)
    limit_memory = max(0, host_memory - reserve_memory)
    available_vcpus = max(0, limit_vcpus - used_vcpus)
    available_memory = max(0, limit_memory - used_memory)
    return {
        'host': {
            'vcpus': host_vcpus,
            'memory_mb': host_memory,
            'memory_available_mb': memory_available_mb(),
        },
        'reserved_for_acs': {'vcpus': reserve_vcpus, 'memory_mb': reserve_memory},
        'vm_limit': {'vcpus': limit_vcpus, 'memory_mb': limit_memory},
        'running_allocated': {'vcpus': used_vcpus, 'memory_mb': used_memory, 'vm_count': len(running)},
        'available': {'vcpus': available_vcpus, 'memory_mb': available_memory},
        'config': {
            'reserve_vcpus_env': 'ACS_VM_RESERVE_VCPUS',
            'reserve_memory_mb_env': 'ACS_VM_RESERVE_MEMORY_MB',
        },
    }

def vm_runtime_snapshot():
    tools = {name: bool(shutil.which(name)) for name in ('virsh', 'virt-install', 'qemu-img', 'cloud-localds')}
    network = vm_default_network()
    libvirt_ok = False
    if tools['virsh']:
        rc, _, _ = run(['virsh', 'list', '--all', '--name'], timeout=15)
        libvirt_ok = rc == 0
    templates = vm_templates()
    ssh_port = 22
    try:
        ssh_port = max(1, min(65535, int(os.environ.get('ACS_VM_REMOTE_SSH_PORT', '22'))))
    except Exception:
        ssh_port = 22
    capacity = vm_capacity_snapshot()
    ready = bool(tools['virsh'] and tools['virt-install'] and tools['qemu-img'] and libvirt_ok and network.get('active'))
    return {
        'vm_runtime_ready': ready,
        'vm_create_ready': bool(ready and len(templates) > 0 and capacity['available']['vcpus'] >= 1 and capacity['available']['memory_mb'] >= 512),
        'kvm_available': Path('/dev/kvm').exists(),
        'libvirt_ready': libvirt_ok,
        'tools': tools,
        'network': network,
        'vm_templates': templates,
        'template_count': len(templates),
        'vm_capacity': capacity,
        'template_store': {
            'path': str(VM_TEMPLATE_ROOT),
            'role': VM_TEMPLATE_ROLE,
            'canonical': VM_TEMPLATE_ROLE == 'canonical',
            'pinned': sorted(vm_pinned_templates()),
        },
        'vm_root': str(VM_ROOT),
        'vm_data_root': str(VM_DATA_ROOT),
        'vm_iso_root': str(VM_ISO_ROOT),
        'install_media': vm_install_media(),
        'presets': vm_presets(),
        'customization': vm_customization_public(),
        'remote_access': {
            'mode': 'vnc-over-ssh',
            'ssh_host': str(os.environ.get('ACS_VM_REMOTE_SSH_HOST') or '').strip() or None,
            'ssh_port': ssh_port,
            'vnc_bind': '127.0.0.1',
            'public_vnc': False,
        },
        'stream_bus': stream_bus_snapshot(),
        'vm_root': str(VM_ROOT),
        'vm_data_root': str(VM_DATA_ROOT),
        'vm_template_root': str(VM_TEMPLATE_ROOT),
        'vm_iso_root': str(VM_ISO_ROOT),
        'storage': {
            'system': vm_path_storage(VM_ROOT),
            'data': vm_path_storage(VM_DATA_ROOT),
            'templates': vm_path_storage(VM_TEMPLATE_ROOT),
            'media': vm_path_storage(VM_ISO_ROOT),
        },
        'retained_data_disks': vm_retained_data_disks(),
    }

def vm_template_references():
    refs = set()
    meta_root = VM_ROOT / 'metadata'
    if meta_root.is_dir():
        for p in meta_root.glob('acs-*.json'):
            row = load_json(p, {})
            tpl = str(row.get('template') or '').strip()
            if tpl:
                refs.add(tpl if tpl.endswith('.qcow2') else tpl + '.qcow2')
    return refs

def vm_prune_templates(payload):
    if VM_TEMPLATE_ROLE != 'cache':
        raise RuntimeError('vm_template_prune_only_allowed_on_cache')
    if payload.get('confirm') != 'prune-unreferenced-templates':
        raise ValueError('vm_template_prune_confirmation_required')
    root = VM_TEMPLATE_ROOT
    root.mkdir(parents=True, exist_ok=True)
    refs = vm_template_references()
    pinned = vm_pinned_templates()
    keep = set(pinned)
    for raw in payload.get('keep') or []:
        name = str(raw or '').strip()
        if not name:
            continue
        keep.add(name if name.endswith('.qcow2') else name + '.qcow2')
    kept = []
    removed = []
    for p in sorted(root.glob('*.qcow2')):
        if p.name in refs or p.name in keep:
            kept.append(p.name)
            continue
        size = p.stat().st_size
        p.unlink()
        removed.append({'name': p.name, 'bytes': size})
    return {
        'template_root': str(root),
        'role': VM_TEMPLATE_ROLE,
        'referenced': sorted(refs),
        'pinned': sorted(pinned),
        'kept': kept,
        'removed': removed,
        'removed_count': len(removed),
        'removed_bytes': sum(x['bytes'] for x in removed),
    }

def ensure_vm_network():
    net = vm_default_network()
    if not net.get('available'):
        raise RuntimeError('vm_default_network_missing')
    if not net.get('active'):
        rc, out, err = run(['virsh', 'net-start', 'default'], timeout=30)
        if rc != 0 and 'already active' not in (out + err).lower():
            raise RuntimeError(err or out or 'vm_default_network_start_failed')
    run(['virsh', 'net-autostart', 'default'], timeout=20)

def vm_domain_name(name):
    if not VM_NAME_RE.fullmatch(str(name or '')):
        raise ValueError('vm_name_invalid')
    return 'acs-' + str(name)

def vm_console_info(domain):
    if not shutil.which('virsh'):
        return {'enabled': False, 'mode': 'none'}
    rc, out, _ = run(['virsh', 'domdisplay', domain, '--type', 'vnc'], timeout=10)
    uri = str(out or '').strip()
    if rc != 0 or not uri.startswith('vnc://'):
        return {'enabled': False, 'mode': 'none'}
    try:
        parsed = urllib.parse.urlparse(uri)
        port = int(parsed.port or 0)
        host = str(parsed.hostname or '127.0.0.1')
    except Exception:
        return {'enabled': False, 'mode': 'none'}
    if port < 1 or port > 65535:
        return {'enabled': False, 'mode': 'none'}
    local_only = host in ('127.0.0.1', 'localhost', '::1')
    return {
        'enabled': True,
        'mode': 'vnc-over-ssh' if local_only else 'vnc',
        'protocol': 'vnc',
        'host': host,
        'port': port,
        'local_only': local_only,
        'uri': uri if local_only else None,
    }

def vm_inventory():
    if not shutil.which('virsh'):
        return []
    rc, out, _ = run(['virsh', 'list', '--all', '--name'], timeout=15)
    if rc != 0:
        return []
    result = []
    for domain in [x.strip() for x in out.splitlines() if x.strip().startswith('acs-')]:
        rc2, state, _ = run(['virsh', 'domstate', domain], timeout=10)
        state = state.strip() if rc2 == 0 else 'unknown'
        meta = load_json(VM_ROOT / 'metadata' / (domain + '.json'), {})
        addresses = []
        rc3, addr_out, _ = run(['virsh', 'domifaddr', domain, '--source', 'lease'], timeout=10)
        if rc3 == 0:
            for line in addr_out.splitlines():
                m = re.search(r'([0-9a-fA-F:.]+/[0-9]+)', line)
                if m:
                    addresses.append(m.group(1))
        result.append({
            'name': domain[4:],
            'domain': domain,
            'state': state,
            'running': state.lower() in ('running', 'idle', 'paused'),
            'addresses': addresses,
            'template': meta.get('template'),
            'preset_id': meta.get('preset_id') or 'server',
            'graphical': bool(meta.get('graphical', False)),
            'desktop': meta.get('desktop'),
            'console': vm_console_info(domain),
            'vcpus': meta.get('vcpus'),
            'memory_mb': meta.get('memory_mb'),
            'disk_gb': meta.get('disk_gb'),
            'data_disk_gb': meta.get('data_disk_gb'),
            'data_disk': meta.get('data_disk'),
            'data_mount': meta.get('data_mount') or '/data',
            'data_disk_reused': bool(meta.get('data_disk_reused', False)),
            'autostart': bool(meta.get('autostart', False)),
            'created_at': meta.get('created_at'),
            'metadata': meta,
        })
    return result

def vm_credentials_path(domain):
    return VM_ROOT / 'credentials' / (str(domain) + '.json')

def vm_generate_password(length=24):
    alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_'
    return ''.join(secrets.choice(alphabet) for _ in range(max(20, int(length))))

def vm_password_hash(password):
    if not shutil.which('openssl'):
        raise RuntimeError('openssl_missing_for_vm_password_hash')
    p = subprocess.run(
        ['openssl', 'passwd', '-6', '-stdin'],
        input=str(password) + '\n',
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=15,
    )
    value = str(p.stdout or '').strip()
    if p.returncode != 0 or not value.startswith('$6$'):
        raise RuntimeError(str(p.stderr or '').strip() or 'vm_password_hash_failed')
    return value

def vm_emergency_credentials(payload):
    name = str(payload.get('name') or '')
    domain = vm_domain_name(name)
    row = load_json(vm_credentials_path(domain), {})
    password = str(row.get('password') or '')
    if not password:
        return {'available': False, 'username': 'superadmin'}
    return {
        'available': True,
        'username': 'superadmin',
        'password': password,
        'created_at': row.get('created_at'),
    }

def vm_cloud_init(domain, name, preset, ssh_key='', emergency_password_hash=''):
    if not shutil.which('cloud-localds'):
        raise RuntimeError('cloud_localds_missing')
    seeds = VM_ROOT / 'seeds'
    seeds.mkdir(parents=True, exist_ok=True)
    user_data = seeds / (domain + '-user-data.yaml')
    meta_data = seeds / (domain + '-meta-data.yaml')
    seed = seeds / (domain + '-seed.img')
    user = {
        'name': 'acs',
        'groups': ['sudo', 'video'],
        'shell': '/bin/bash',
        'sudo': 'ALL=(ALL) NOPASSWD:ALL',
        'lock_passwd': True,
    }
    if ssh_key:
        user['ssh_authorized_keys'] = [ssh_key]
    emergency_user = {
        'name': 'superadmin',
        'groups': ['sudo', 'video'],
        'shell': '/bin/bash',
        'sudo': 'ALL=(ALL) ALL',
        'lock_passwd': False,
    }
    if emergency_password_hash:
        emergency_user['passwd'] = str(emergency_password_hash)
    stream_port = int(os.environ.get('ACS_STREAM_OUTPUT_PORT', '7356'))
    write_files = [{
        'path': '/etc/acs-stream.env',
        'permissions': '0644',
        'content': f'ACS_STREAM_HOST=192.168.122.1\nACS_STREAM_PORT={stream_port}\nACS_STREAM_PROTOCOL=raw-tcp\n',
    }, {
        'path': '/etc/profile.d/acs-stream.sh',
        'permissions': '0644',
        'content': f'export ACS_STREAM_HOST=192.168.122.1\nexport ACS_STREAM_PORT={stream_port}\nexport ACS_STREAM_PROTOCOL=raw-tcp\n',
    }]
    write_files.append({
        'path': '/usr/local/sbin/acs-init-data-disk',
        'permissions': '0755',
        'content': '#!/bin/sh\nset -eu\nDEV=/dev/vdb\nfor i in $(seq 1 30); do [ -b "$DEV" ] && break; sleep 1; done\n[ -b "$DEV" ] || exit 0\nif ! blkid -L ACS_DATA >/dev/null 2>&1; then mkfs.ext4 -F -L ACS_DATA "$DEV"; fi\nmkdir -p /data\ngrep -q "^LABEL=ACS_DATA /data " /etc/fstab || echo "LABEL=ACS_DATA /data ext4 defaults,nofail 0 2" >> /etc/fstab\nmountpoint -q /data || mount /data || true\nmkdir -p /data/projects /data/recordings /data/exports /data/tmp\nchown -R acs:acs /data/projects /data/recordings /data/exports /data/tmp\nchmod 0750 /data/projects /data/recordings /data/exports /data/tmp\n',
    })
    cloud = {
        'users': ['default', user, emergency_user],
        'ssh_pwauth': True,
        'disable_root': True,
        'package_update': True,
        'packages': list(preset.get('packages') or []),
        'write_files': write_files,
    }
    commands = [['/usr/local/sbin/acs-init-data-disk']]
    for command in list(preset.get('install_commands') or []):
        commands.append(str(command))
    if preset.get('graphical'):
        desktop = str(preset.get('desktop') or 'xfce')
        dm = str(preset.get('display_manager') or ('lightdm' if desktop == 'xfce' else ''))
        commands.append(['systemctl', 'set-default', 'graphical.target'])
        if dm == 'lightdm':
            commands.append("mkdir -p /etc/lightdm/lightdm.conf.d && printf '[Seat:*]\\nautologin-user=acs\\nautologin-user-timeout=0\\nuser-session=" + desktop + "\\n' > /etc/lightdm/lightdm.conf.d/60-acs-autologin.conf")
            commands.append("systemctl enable lightdm || true")
            commands.append("systemctl restart lightdm || true")
        elif dm == 'sddm':
            commands.append("mkdir -p /etc/sddm.conf.d && printf '[Autologin]\\nUser=acs\\nSession=" + desktop + ".desktop\\n' > /etc/sddm.conf.d/60-acs-autologin.conf")
            commands.append("systemctl enable sddm || true")
            commands.append("systemctl restart sddm || true")
        elif dm == 'gdm':
            commands.append("if [ -d /etc/gdm3 ]; then printf '[daemon]\\nAutomaticLoginEnable=True\\nAutomaticLogin=acs\\n' > /etc/gdm3/custom.conf; fi")
            commands.append("if [ -d /etc/gdm ]; then printf '[daemon]\\nAutomaticLoginEnable=True\\nAutomaticLogin=acs\\n' > /etc/gdm/custom.conf; fi")
            commands.append("systemctl enable gdm3 2>/dev/null || systemctl enable gdm 2>/dev/null || true")
            commands.append("systemctl restart gdm3 2>/dev/null || systemctl restart gdm 2>/dev/null || true")
    commands.append("systemctl enable qemu-guest-agent 2>/dev/null || true")
    cloud['runcmd'] = commands
    user_data.write_text('#cloud-config\n' + json.dumps(cloud, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    meta_data.write_text(f'instance-id: {domain}\nlocal-hostname: {name}\n', encoding='utf-8')
    os.chmod(user_data, 0o600)
    os.chmod(meta_data, 0o600)
    rc_seed, out_seed, err_seed = run(['cloud-localds', str(seed), str(user_data), str(meta_data)], timeout=60)
    if rc_seed != 0:
        seed.unlink(missing_ok=True)
        raise RuntimeError(err_seed or out_seed or 'cloud_init_seed_failed')
    return seed

def vm_create(payload):
    if not vm_tools_ready():
        raise RuntimeError('vm_runtime_missing')
    ensure_vm_network()
    name = str(payload.get('name') or '')
    preset_id = str(payload.get('preset_id') or 'server').strip()
    preset = VM_PRESETS.get(preset_id)
    if not preset:
        raise ValueError('vm_preset_invalid')
    template = str(payload.get('template') or preset.get('template') or '')
    domain = vm_domain_name(name)
    if not TEMPLATE_RE.fullmatch(template):
        raise ValueError('vm_template_invalid')
    if not template.endswith('.qcow2'):
        template += '.qcow2'
    template_id = template[:-len('.qcow2')]
    if preset_id == 'custom':
        preset = vm_custom_plan(template_id, payload.get('desktop') or 'none', payload.get('components') or [])
    allowed_templates = list(preset.get('allowed_templates') or [])
    if allowed_templates and template_id not in allowed_templates:
        raise ValueError('vm_template_preset_incompatible')
    vcpus = int(payload.get('vcpus') or preset.get('vcpus') or 2)
    memory_mb = int(payload.get('memory_mb') or preset.get('memory_mb') or 2048)
    disk_gb = int(float(payload.get('disk_gb') or preset.get('disk_gb') or 20))
    data_disk_gb = int(float(payload.get('data_disk_gb') or preset.get('data_disk_gb') or 40))
    if not 1 <= vcpus <= 64:
        raise ValueError('vm_vcpus_invalid')
    if not 512 <= memory_mb <= 262144:
        raise ValueError('vm_memory_invalid')
    if not 4 <= disk_gb <= 4096:
        raise ValueError('vm_disk_invalid')
    if not 8 <= data_disk_gb <= 16384:
        raise ValueError('vm_data_disk_invalid')
    capacity = vm_capacity_snapshot()
    available = capacity.get('available') or {}
    if vcpus > int(available.get('vcpus') or 0):
        raise ValueError('vm_cpu_capacity_exceeded')
    if memory_mb > int(available.get('memory_mb') or 0):
        raise ValueError('vm_memory_capacity_exceeded')
    templates = VM_TEMPLATE_ROOT
    disks = VM_ROOT / 'disks'
    metadata = VM_ROOT / 'metadata'
    credentials = VM_ROOT / 'credentials'
    data_root = VM_DATA_ROOT
    for p in (templates, disks, metadata, credentials, data_root):
        p.mkdir(parents=True, exist_ok=True)
    tpl = (templates / template).resolve()
    if templates.resolve() not in tpl.parents:
        raise ValueError('vm_template_path_invalid')
    if not tpl.is_file() and template == 'ubuntu-24.04-radio.qcow2':
        fallback = (templates / 'ubuntu-24.04.qcow2').resolve()
        if fallback.is_file() and templates.resolve() in fallback.parents:
            template = 'ubuntu-24.04.qcow2'
            tpl = fallback
    if not tpl.is_file():
        raise FileNotFoundError('vm_template_not_found')
    disk = (disks / (domain + '.qcow2')).resolve()
    if disks.resolve() not in disk.parents:
        raise ValueError('vm_disk_path_invalid')
    data_disk = (data_root / (domain + '-data.qcow2')).resolve()
    if data_root.resolve() not in data_disk.parents:
        raise ValueError('vm_data_disk_path_invalid')
    rc, _, _ = run(['virsh', 'dominfo', domain], timeout=10)
    if rc == 0:
        raise RuntimeError('vm_already_exists')
    if disk.exists():
        raise RuntimeError('vm_disk_already_exists')
    rc, out, err = run(['qemu-img', 'create', '-f', 'qcow2', '-F', 'qcow2', '-b', str(tpl), str(disk), f'{disk_gb}G'], timeout=120)
    if rc != 0:
        raise RuntimeError(err or out or 'qemu_img_create_failed')
    data_disk_reused = data_disk.exists()
    if not data_disk_reused:
        rc, out, err = run(['qemu-img', 'create', '-f', 'qcow2', str(data_disk), f'{data_disk_gb}G'], timeout=120)
        if rc != 0:
            disk.unlink(missing_ok=True)
            raise RuntimeError(err or out or 'qemu_data_img_create_failed')
    cmd = [
        'virt-install', '--name', domain, '--memory', str(memory_mb), '--vcpus', str(vcpus),
        '--import', '--disk', f'path={disk},format=qcow2,bus=virtio',
        '--disk', f'path={data_disk},format=qcow2,bus=virtio',
        '--network', 'network=default,model=virtio', '--noautoconsole',
        '--osinfo', 'detect=on,require=off',
    ]
    if preset.get('graphical'):
        cmd += ['--graphics', 'vnc,listen=127.0.0.1', '--video', 'virtio']
    else:
        cmd += ['--graphics', 'none']
    ssh_key = str(payload.get('ssh_public_key') or '').strip()
    if ssh_key and not re.match(r'^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521))\s+[A-Za-z0-9+/=]+(?:\s+.*)?$', ssh_key):
        disk.unlink(missing_ok=True)
        if not data_disk_reused:
            data_disk.unlink(missing_ok=True)
        raise ValueError('vm_ssh_public_key_invalid')
    emergency_password = vm_generate_password()
    emergency_password_hash = vm_password_hash(emergency_password)
    seed = None
    try:
        seed = vm_cloud_init(domain, name, preset, ssh_key, emergency_password_hash)
    except Exception:
        disk.unlink(missing_ok=True)
        if not data_disk_reused:
            data_disk.unlink(missing_ok=True)
        raise
    cmd += ['--disk', f'path={seed},device=cdrom']
    rc, out, err = run(cmd, timeout=180)
    if rc != 0:
        disk.unlink(missing_ok=True)
        if not data_disk_reused:
            data_disk.unlink(missing_ok=True)
        if seed:
            seed.unlink(missing_ok=True)
        raise RuntimeError(err or out or 'virt_install_failed')
    if payload.get('autostart') is True:
        run(['virsh', 'autostart', domain], timeout=20)
    meta = {
        'name': name, 'domain': domain, 'template': template, 'preset_id': preset_id,
        'preset_label': preset.get('label'), 'graphical': bool(preset.get('graphical')),
        'desktop': preset.get('desktop'), 'console_mode': 'vnc-over-ssh' if preset.get('graphical') else 'none',
        'gnuradio': ('gnuradio' in set(preset.get('packages') or [])) or ('gnuradio' in set(preset.get('components') or [])),
        'stream': {'protocol': 'raw-tcp', 'host': '192.168.122.1', 'port': int(os.environ.get('ACS_STREAM_OUTPUT_PORT', '7356'))},
        'vcpus': vcpus, 'memory_mb': memory_mb, 'disk_gb': disk_gb, 'disk': str(disk),
        'data_disk_gb': data_disk_gb, 'data_disk': str(data_disk), 'data_mount': '/data',
        'data_disk_reused': data_disk_reused,
        'autostart': payload.get('autostart') is True,
        'ssh_key_configured': bool(ssh_key),
        'owner_user_id': int(payload.get('owner_user_id') or 0) or None,
        'owner_username': str(payload.get('owner_username') or '').strip() or None,
        'components': list(preset.get('components') or []),
        'custom_mode': preset_id == 'custom',
        'emergency_login_available': True,
        'created_at': int(time.time()),
    }
    atomic_json(metadata / (domain + '.json'), meta, 0o600)
    atomic_json(vm_credentials_path(domain), {
        'username': 'superadmin',
        'password': emergency_password,
        'created_at': int(time.time()),
    }, 0o600)
    return {**meta, 'console': vm_console_info(domain)}

def vm_update(payload):
    if not shutil.which('virsh'):
        raise RuntimeError('vm_runtime_missing')
    name = str(payload.get('name') or '')
    domain = vm_domain_name(name)
    rc, state, _ = run(['virsh', 'domstate', domain], timeout=10)
    if rc != 0:
        raise RuntimeError('vm_not_found')
    state = str(state or '').strip().lower()
    meta_path = VM_ROOT / 'metadata' / (domain + '.json')
    meta = load_json(meta_path, {})
    wants_compute = payload.get('vcpus') is not None or payload.get('memory_mb') is not None
    if wants_compute and state in ('running','idle','paused','blocked'):
        raise RuntimeError('vm_must_be_stopped_for_resource_change')
    if payload.get('vcpus') is not None:
        vcpus = int(payload.get('vcpus'))
        if not 1 <= vcpus <= 64:
            raise ValueError('vm_vcpus_invalid')
        rc2, out2, err2 = run(['virsh','setvcpus',domain,str(vcpus),'--config'], timeout=30)
        if rc2 != 0:
            raise RuntimeError(err2 or out2 or 'vm_setvcpus_failed')
        meta['vcpus'] = vcpus
    if payload.get('memory_mb') is not None:
        memory_mb = int(payload.get('memory_mb'))
        if not 512 <= memory_mb <= 262144:
            raise ValueError('vm_memory_invalid')
        kib = str(memory_mb * 1024)
        rc2, out2, err2 = run(['virsh','setmaxmem',domain,kib,'--config'], timeout=30)
        if rc2 != 0:
            raise RuntimeError(err2 or out2 or 'vm_setmaxmem_failed')
        rc2, out2, err2 = run(['virsh','setmem',domain,kib,'--config'], timeout=30)
        if rc2 != 0:
            raise RuntimeError(err2 or out2 or 'vm_setmem_failed')
        meta['memory_mb'] = memory_mb
    if payload.get('autostart') is not None:
        autostart = payload.get('autostart') is True
        cmd = ['virsh','autostart',domain] if autostart else ['virsh','autostart',domain,'--disable']
        rc2, out2, err2 = run(cmd, timeout=20)
        if rc2 != 0:
            raise RuntimeError(err2 or out2 or 'vm_autostart_update_failed')
        meta['autostart'] = autostart
    if 'owner_user_id' in payload:
        uid = int(payload.get('owner_user_id') or 0)
        meta['owner_user_id'] = uid or None
        meta['owner_username'] = str(payload.get('owner_username') or '').strip() or None
    meta['updated_at'] = int(time.time())
    atomic_json(meta_path, meta, 0o600)
    return {
        'name': name,
        'vcpus': meta.get('vcpus'),
        'memory_mb': meta.get('memory_mb'),
        'autostart': bool(meta.get('autostart', False)),
        'owner_user_id': meta.get('owner_user_id'),
        'owner_username': meta.get('owner_username'),
        'restart_required': bool(wants_compute),
    }

def vm_action(payload):
    if not shutil.which('virsh'):
        raise RuntimeError('vm_runtime_missing')
    name = str(payload.get('name') or '')
    action = str(payload.get('action') or '')
    domain = vm_domain_name(name)
    commands = {
        'start': ['virsh', 'start', domain],
        'stop': ['virsh', 'destroy', domain],
        'shutdown': ['virsh', 'shutdown', domain],
        'reboot': ['virsh', 'reboot', domain],
    }
    if action == 'delete':
        run(['virsh', 'destroy', domain], timeout=30)
        rc, out, err = run(['virsh', 'undefine', domain, '--nvram'], timeout=60)
        if rc != 0:
            rc, out, err = run(['virsh', 'undefine', domain], timeout=60)
        if rc != 0:
            raise RuntimeError(err or out or 'vm_undefine_failed')
        if payload.get('delete_disk') is True:
            disk = VM_ROOT / 'disks' / (domain + '.qcow2')
            disk.unlink(missing_ok=True)
        data_disk = VM_DATA_ROOT / (domain + '-data.qcow2')
        delete_data = payload.get('delete_data_disk') is True
        if delete_data:
            data_disk.unlink(missing_ok=True)
        for suffix in ('-seed.img', '-user-data.yaml', '-meta-data.yaml'):
            (VM_ROOT / 'seeds' / (domain + suffix)).unlink(missing_ok=True)
        vm_credentials_path(domain).unlink(missing_ok=True)
        meta_path = VM_ROOT / 'metadata' / (domain + '.json')
        if delete_data:
            meta_path.unlink(missing_ok=True)
        else:
            meta = load_json(meta_path, {})
            meta.update({
                'name': name,
                'domain': domain,
                'deleted_at': int(time.time()),
                'data_retained': data_disk.is_file(),
                'data_disk': str(data_disk),
                'data_mount': '/data',
            })
            atomic_json(meta_path, meta, 0o600)
        return {
            'name': name,
            'action': action,
            'deleted': True,
            'system_disk_deleted': payload.get('delete_disk') is True,
            'data_disk_deleted': delete_data,
            'data_retained': (not delete_data and data_disk.is_file()),
            'data_disk': str(data_disk) if data_disk.is_file() else None,
        }
    if action not in commands:
        raise ValueError('vm_action_invalid')
    rc, out, err = run(commands[action], timeout=60)
    if rc != 0:
        raise RuntimeError(err or out or 'vm_action_failed')
    return {'name': name, 'action': action}

def execute_operation(cfg, op):
    op_type = str(op.get('type') or '')
    payload = op.get('payload') if isinstance(op.get('payload'), dict) else {}
    if op_type == 'service.action':
        action = str(payload.get('action') or '')
        component = str(payload.get('component') or '')
        if action in ('stop', 'restart') and component in ('hub', 'mover', 'rx', 'dataset-sync'):
            safe, reason = hub_safe(cfg)
            if not safe:
                return None, reason
        return service_action(component, action), None
    if op_type == 'fs.list':
        return fs_list(cfg, payload.get('path')), None
    if op_type == 'fs.mkdir':
        p = safe_managed_path(cfg, payload.get('path'))
        p.mkdir(parents=bool(payload.get('parents', True)), exist_ok=bool(payload.get('exist_ok', True)))
        return {'path': str(p)}, None
    if op_type in ('fs.move', 'fs.copy', 'fs.delete'):
        safe, reason = hub_safe(cfg)
        if not safe:
            return None, reason
    if op_type == 'fs.move':
        src = safe_managed_path(cfg, payload.get('src'), allow_root=False)
        dst = safe_managed_path(cfg, payload.get('dst'))
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dst))
        return {'src': str(src), 'dst': str(dst)}, None
    if op_type == 'fs.copy':
        src = safe_managed_path(cfg, payload.get('src'), allow_root=False)
        dst = safe_managed_path(cfg, payload.get('dst'))
        if src.is_dir():
            shutil.copytree(src, dst, dirs_exist_ok=bool(payload.get('dirs_exist_ok', False)))
        else:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
        return {'src': str(src), 'dst': str(dst)}, None
    if op_type == 'fs.delete':
        if payload.get('confirm') != 'delete':
            raise ValueError('delete_confirmation_required')
        p = safe_managed_path(cfg, payload.get('path'), allow_root=False)
        if p.is_dir() and not p.is_symlink():
            if payload.get('recursive') is True:
                shutil.rmtree(p)
            else:
                p.rmdir()
        else:
            p.unlink()
        return {'path': str(p), 'deleted': True}, None
    if op_type == 'sync.now':
        SYNC_NOW_MARKER.parent.mkdir(parents=True, exist_ok=True)
        SYNC_NOW_MARKER.write_text(str(int(time.time())) + '\n', encoding='utf-8')
        return {'queued': True}, None
    if op_type == 'vm.create':
        return vm_create(payload), None
    if op_type == 'vm.action':
        return vm_action(payload), None
    if op_type == 'vm.update':
        return vm_update(payload), None
    if op_type == 'vm.credentials':
        return vm_emergency_credentials(payload), None
    if op_type == 'vm.templates.prune':
        return vm_prune_templates(payload), None
    raise ValueError('operation_type_not_allowlisted')

def state_default():
    return {
        'desired_revision_seen': 0,
        'applied_revision': 0,
        'apply_status': 'unmanaged',
        'apply_error': None,
        'profile': 'unmanaged',
        'probe_nonce_ack': None,
        'operation_results': [],
        'executed_operations': [],
        'updated_at': int(time.time()),
    }

def load_state():
    s = load_json(STATE_FILE, {})
    base = state_default()
    if isinstance(s, dict):
        base.update(s)
    if not isinstance(base.get('operation_results'), list):
        base['operation_results'] = []
    if not isinstance(base.get('executed_operations'), list):
        base['executed_operations'] = []
    return base

def save_state(state):
    state = dict(state)
    state['operation_results'] = list(state.get('operation_results') or [])[-64:]
    state['executed_operations'] = list(state.get('executed_operations') or [])[-256:]
    state['updated_at'] = int(time.time())
    atomic_json(STATE_FILE, state, 0o600)

def apply_desired(cfg, desired, state):
    if not isinstance(desired, dict):
        return state
    try:
        revision = int(desired.get('revision') or 0)
    except Exception:
        revision = 0
    state['desired_revision_seen'] = revision
    if desired.get('probe_nonce'):
        state['probe_nonce_ack'] = str(desired.get('probe_nonce'))

    storage_policy = desired.get('storage_policy') if isinstance(desired.get('storage_policy'), dict) else {}
    try:
        if storage_policy:
            storage_result = apply_storage_policy(cfg, storage_policy)
            state['last_storage_apply'] = storage_result
    except Exception as exc:
        state['apply_status'] = 'waiting_idle' if str(exc).startswith(('hub_busy:', 'hub_status_missing', 'hub_update_safe_false')) else 'blocked'
        state['apply_error'] = str(exc)
        save_state(state)
        return state

    data_flow_policy = desired.get('data_flow_policy') if isinstance(desired.get('data_flow_policy'), dict) else {}
    try:
        if data_flow_policy:
            flow_result = apply_data_flow_policy(cfg, data_flow_policy)
            state['last_data_flow_apply'] = flow_result
    except Exception as exc:
        state['apply_status'] = 'waiting_idle' if str(exc).startswith(('hub_busy:', 'hub_status_missing', 'hub_update_safe_false')) else 'blocked'
        state['apply_error'] = str(exc)
        save_state(state)
        return state

    if revision > int(state.get('applied_revision') or 0):
        ok, error, results = desired_service_apply(cfg, desired, state)
        state['last_apply_results'] = results
        if not ok:
            state['apply_status'] = 'waiting_idle' if str(error).startswith(('hub_busy:', 'hub_status_missing', 'hub_update_safe_false')) else 'blocked'
            state['apply_error'] = error
            save_state(state)
            return state
        state['profile'] = str(desired.get('profile') or 'custom')
        state['applied_revision'] = revision
        state['apply_status'] = 'applied'
        state['apply_error'] = None

    executed = set(str(x) for x in state.get('executed_operations') or [])
    for op in desired.get('operations') or []:
        op_id = str(op.get('id') or '')
        if not op_id or op_id in executed:
            continue
        try:
            if str(op.get('type') or '') == 'service.action':
                payload = op.get('payload') if isinstance(op.get('payload'), dict) else {}
                if str(payload.get('component') or '') in ('worker', 'sandbox') and str(payload.get('action') or '') in ('start', 'restart'):
                    ok, error = configure_lab_worker(cfg, desired)
                    if not ok:
                        raise RuntimeError(error)
            result, wait_reason = execute_operation(cfg, op)
            if wait_reason:
                state['apply_status'] = 'waiting_idle'
                state['apply_error'] = wait_reason
                break
            row = {'id': op_id, 'ok': True, 'result': result, 'finished_at': int(time.time())}
            state['operation_results'].append(row)
            state['executed_operations'].append(op_id)
            executed.add(op_id)
        except Exception as exc:
            row = {'id': op_id, 'ok': False, 'error': str(exc), 'finished_at': int(time.time())}
            state['operation_results'].append(row)
            state['executed_operations'].append(op_id)
            executed.add(op_id)
    save_state(state)
    return state

def version_at(root):
    data = load_json(Path(root) / 'VERSION.json', {})
    if not data:
        return None
    return {'version': data.get('version'), 'update_code': data.get('update_code'), 'build': data.get('build'), 'channel': data.get('channel')}

def capabilities():
    caps = [
        'node_control.report.v1',
        'node_control.desired.v1',
        'node_control.operations.v2',
        'node_control.storage.v2',
        'node_control.files.v2',
        'node_control.service_actions.v2',
        'node_control.dataflow.v2',
        'node_control.processes.v2',
        'node_control.wireguard.v1',
        'node_control.single_host_lab.v1',
    ]
    if unit_loaded(DEFAULT_SERVICES['research']):
        caps.append('research.edge.runtime.v1')
    if unit_loaded(DEFAULT_SERVICES['worker']) and Path('/opt/acs-worker/current/RUN_WORKER.sh').is_file():
        caps.append('compute.worker.runtime.v1')
    if vm_tools_ready():
        caps.append('hub.vm.libvirt.v1')
    if stream_bus_snapshot().get('active'):
        caps.append('sdr.stream_bus.v1')
    return caps

def report(cfg, state):
    hub_component = version_at('/opt/acs-hub/current') or {}
    worker_component = version_at('/opt/acs-worker/current')
    components = {'hub': hub_component}
    if worker_component:
        components['worker'] = worker_component
    services = {}
    for alias, unit in sorted(service_map().items()):
        try:
            services[alias] = unit_state(unit)
        except Exception as exc:
            services[alias] = {'unit': unit, 'load_state': 'unknown', 'active_state': 'unknown', 'error': str(exc)}
    credentials = {}
    research = research_registration()
    if research:
        credentials['research'] = research
    return {
        'protocol': PROTOCOL,
        'node_id': str(cfg.get('node_id') or socket.gethostname()),
        'hostname': socket.gethostname(),
        'reported_at': int(time.time()),
        'components': components,
        'resources': resource_snapshot(),
        'capabilities': capabilities(),
        'services': services,
        'storage': storage_inventory(cfg),
        'data_flow': data_flow_snapshot(cfg),
        'processes': process_inventory(),
        'network': {'wireguard': wireguard_snapshot(cfg)},
        'stream_bus': stream_bus_snapshot(),
        'vms': vm_inventory(),
        'runtime': vm_runtime_snapshot(),
        'desired_revision_seen': int(state.get('desired_revision_seen') or 0),
        'applied_revision': int(state.get('applied_revision') or 0),
        'apply_status': state.get('apply_status'),
        'apply_error': state.get('apply_error'),
        'probe_nonce_ack': state.get('probe_nonce_ack'),
        'operation_results': list(state.get('operation_results') or [])[-64:],
        'credentials': credentials,
    }

def http_json(cfg, method, path, obj=None, timeout=30):
    require_wireguard_transport(cfg)
    base = str(cfg.get('vps_url') or '').rstrip('/')
    token = str(cfg.get('node_token') or '')
    if not base or len(token) < 16:
        raise RuntimeError('node_control_config_incomplete')
    data = None
    headers = {'Authorization': 'Bearer ' + token, 'User-Agent': 'ACS-HUB-NODE/2.0', 'Accept': 'application/json'}
    if obj is not None:
        data = json.dumps(obj, separators=(',', ':')).encode('utf-8')
        headers['Content-Type'] = 'application/json'
    req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout, context=ssl.create_default_context()) as resp:
        raw = resp.read()
        return json.loads(raw or b'{}')

def desired_fetch(cfg):
    node_id = urllib.parse.quote(str(cfg.get('node_id') or socket.gethostname()), safe='')
    return http_json(cfg, 'GET', '/internal/fleet/v1/node-control/desired?node_id=' + node_id, timeout=20)

def report_send(cfg, state):
    node_id = urllib.parse.quote(str(cfg.get('node_id') or socket.gethostname()), safe='')
    return http_json(cfg, 'POST', '/internal/fleet/v1/node-control/report?node_id=' + node_id, report(cfg, state), timeout=30)

def self_test():
    assert PROTOCOL == 'ACS-NODE-CONTROL-2.0'
    assert resolve_service('hub') == 'acs-hub.service'
    try:
        resolve_service('../../evil')
        raise AssertionError('allowlist failed')
    except ValueError:
        pass
    assert safe_storage_root('/data/acs-hub/datasets') == Path('/data/acs-hub/datasets')
    try:
        safe_storage_root('/etc')
        raise AssertionError('storage root guard failed')
    except ValueError:
        pass
    assert vm_domain_name('demo-01') == 'acs-demo-01'
    assert isinstance(vm_runtime_snapshot(), dict)
    print('NODECONTROL2_HUB_SELFTEST PASS')
    return 0

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--self-test', action='store_true')
    ap.add_argument('--local-vm', choices=('snapshot', 'create', 'action'))
    ap.add_argument('--network-check', action='store_true')
    ap.add_argument('--once', action='store_true')
    args = ap.parse_args()
    if args.self_test:
        raise SystemExit(self_test())
    if args.local_vm:
        if args.local_vm == 'snapshot':
            result = {'runtime': vm_runtime_snapshot(), 'vms': vm_inventory()}
        else:
            payload = json.load(sys.stdin)
            if not isinstance(payload, dict):
                raise SystemExit('vm_payload_invalid')
            if args.local_vm == 'create':
                result = vm_create(payload)
            else:
                if payload.get('action') == 'delete' and payload.get('confirm') != 'delete-vm':
                    raise SystemExit('vm_delete_confirmation_required')
                result = vm_action(payload)
        print(json.dumps(result, ensure_ascii=False))
        return
    cfg = load_json(CONFIG_FILE, {})
    if not cfg:
        raise SystemExit('missing /etc/acs-hub/hub.json')
    if args.network_check:
        status = wireguard_snapshot(cfg)
        print(json.dumps(status, ensure_ascii=False, indent=2))
        raise SystemExit(0 if status.get('ok') else 2)
    state = load_state()
    while True:
        try:
            desired = desired_fetch(cfg)
            state = apply_desired(cfg, desired, state)
        except Exception as exc:
            state['apply_error'] = 'desired_fetch_or_apply:' + str(exc)
            save_state(state)
        try:
            response = report_send(cfg, state)
            if isinstance(response, dict) and isinstance(response.get('desired'), dict):
                state = apply_desired(cfg, response['desired'], state)
        except Exception as exc:
            state['last_report_error'] = str(exc)
            save_state(state)
        if args.once:
            break
        time.sleep(INTERVAL_SEC)

if __name__ == '__main__':
    main()
