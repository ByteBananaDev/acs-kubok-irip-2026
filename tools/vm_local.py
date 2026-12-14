#!/usr/bin/env python3
"""Local, allowlisted libvirt VM operations; no VPS/HUB network dependency."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import sys


def load_agent():
    path = Path(__file__).resolve().parents[1] / 'components/hub/node_control/acs_node_agent.py'
    spec = importlib.util.spec_from_file_location('acs_local_vm_engine', path)
    agent = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(agent)
    return agent


def execute(role, command, payload=None):
    if role not in ('vps', 'hub'):
        raise ValueError('vm_role_invalid')
    agent = load_agent()
    root_env = 'ACS_VPS_VM_ROOT' if role == 'vps' else 'ACS_HUB_VM_ROOT'
    data_env = 'ACS_VPS_VM_DATA_ROOT' if role == 'vps' else 'ACS_HUB_VM_DATA_ROOT'
    template_env = 'ACS_VPS_VM_TEMPLATE_ROOT' if role == 'vps' else 'ACS_HUB_VM_TEMPLATE_ROOT'
    iso_env = 'ACS_VPS_VM_ISO_ROOT' if role == 'vps' else 'ACS_HUB_VM_ISO_ROOT'
    default = '/data/acs/vm' if role == 'vps' else '/var/lib/acs-hub/vm'
    legacy_data_default = '/data/acs/vm-data' if role == 'vps' else '/data/acs-hub/vm-data'
    agent.VM_ROOT = Path(os.environ.get(root_env, default)).resolve()
    data_default = str(agent.VM_ROOT / 'data') if os.environ.get(root_env) else legacy_data_default
    agent.VM_DATA_ROOT = Path(os.environ.get(data_env, data_default)).resolve()
    agent.VM_TEMPLATE_ROOT = Path(os.environ.get(template_env, str(agent.VM_ROOT / 'templates'))).resolve()
    agent.VM_ISO_ROOT = Path(os.environ.get(iso_env, str(agent.VM_ROOT / 'iso'))).resolve()
    agent.VM_TEMPLATE_ROLE = 'canonical' if role == 'vps' else 'cache'
    if command == 'snapshot':
        return {'runtime': agent.vm_runtime_snapshot(), 'vms': agent.vm_inventory()}
    if not isinstance(payload, dict):
        raise ValueError('vm_payload_invalid')
    if command == 'create':
        return agent.vm_create(payload)
    if command == 'action':
        if payload.get('action') not in ('start', 'stop', 'shutdown', 'reboot', 'delete'):
            raise ValueError('vm_action_invalid')
        if payload.get('action') == 'delete' and payload.get('confirm') != 'delete-vm':
            raise ValueError('vm_delete_confirmation_required')
        return agent.vm_action(payload)
    if command == 'update':
        return agent.vm_update(payload)
    if command == 'credentials':
        return agent.vm_emergency_credentials(payload)
    raise ValueError('vm_command_invalid')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--role', choices=('vps', 'hub'), required=True)
    parser.add_argument('command', choices=('snapshot', 'create', 'action', 'update', 'credentials'))
    args = parser.parse_args()
    try:
        payload = None if args.command == 'snapshot' else json.load(sys.stdin)
        print(json.dumps({'ok': True, 'result': execute(args.role, args.command, payload)}))
    except Exception as exc:
        print(json.dumps({'ok': False, 'error': str(exc)}))
        raise SystemExit(1)


if __name__ == '__main__':
    main()
