#!/usr/bin/env python3
"""Loopback-only HUB VM console; works when VPS and WireGuard are offline."""
from __future__ import annotations

import argparse
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import secrets
from threading import Lock

import acs_node_agent as vm

TOKEN_FILE = Path('/etc/acs-hub/local-vm-token')
PAGE = Path(__file__).with_name('local_vm_console.html')
MUTATION_LOCK = Lock()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return  # Never log Authorization headers or VM request bodies.

    def reply(self, code, obj):
        data = json.dumps(obj).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def authorized(self):
        try:
            if self.headers.get('Host', '').split(':')[0].lower() not in ('localhost', '127.0.0.1', '[::1]'):
                raise ValueError('local host required')
            auth = self.headers.get('Authorization', '')
            if not auth.startswith('Basic '):
                raise ValueError('basic auth required')
            raw = base64.b64decode(auth[6:], validate=True).decode('utf-8')
            username, password = raw.split(':', 1)
            token = TOKEN_FILE.read_text(encoding='utf-8').strip()
            valid = username == 'admin' and len(token) >= 32 and secrets.compare_digest(password, token)
        except (ValueError, OSError, UnicodeError):
            valid = False
        if not valid:
            self.send_response(401)
            self.send_header('WWW-Authenticate', 'Basic realm="ACS HUB local VM"')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', '0')
            self.end_headers()
        return valid

    def do_GET(self):
        if not self.authorized():
            return
        if self.path == '/api/vms':
            return self.reply(200, {'runtime': vm.vm_runtime_snapshot(), 'vms': vm.vm_inventory()})
        if self.path != '/':
            return self.reply(404, {'error': 'not_found'})
        data = PAGE.read_bytes()
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'")
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if not self.authorized():
            return
        if self.headers.get('X-ACS-VM') != 'local':
            return self.reply(403, {'error': 'vm_request_header_required'})
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if size < 2 or size > 8192:
                return self.reply(400, {'error': 'vm_request_size_invalid'})
            payload = json.loads(self.rfile.read(size))
            if not isinstance(payload, dict):
                raise ValueError('vm_payload_invalid')
            if self.path == '/api/vms':
                with MUTATION_LOCK:
                    result = vm.vm_create(payload)
            elif self.path == '/api/action':
                if payload.get('action') not in ('start', 'stop', 'shutdown', 'reboot', 'delete'):
                    raise ValueError('vm_action_invalid')
                if payload.get('action') == 'delete' and payload.get('confirm') != 'delete-vm':
                    raise ValueError('vm_delete_confirmation_required')
                with MUTATION_LOCK:
                    result = vm.vm_action(payload)
            else:
                return self.reply(404, {'error': 'not_found'})
            return self.reply(200, {'ok': True, 'result': result})
        except (ValueError, json.JSONDecodeError) as error:
            return self.reply(400, {'error': str(error)})
        except Exception as error:
            return self.reply(409, {'error': str(error)[:500]})


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=39998)
    args = parser.parse_args()
    if not TOKEN_FILE.is_file() or len(TOKEN_FILE.read_text().strip()) < 32:
        parser.error('create /etc/acs-hub/local-vm-token before starting')
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    server.serve_forever()


if __name__ == '__main__':
    main()
