#!/usr/bin/env python3
"""ACS VPS transparent TCP relay for HUB VM SSH ports.

One selector loop owns the public port range. Per-connection workers are created
only for actual SSH sessions, not for every idle port.
"""
from __future__ import annotations

import os
import selectors
import socket
import threading

BIND = os.environ.get("ACS_VM_SSH_RELAY_BIND", "0.0.0.0")
HUB_HOST = os.environ.get("ACS_VM_SSH_RELAY_HUB", "10.70.0.3")
PORT_START = max(1024, int(os.environ.get("ACS_VM_SSH_PORT_START", "22000")))
PORT_END = min(65535, int(os.environ.get("ACS_VM_SSH_PORT_END", "22999")))
BACKLOG = max(8, min(256, int(os.environ.get("ACS_VM_SSH_RELAY_BACKLOG", "64"))))


def pump(a: socket.socket, b: socket.socket) -> None:
    import select
    sockets = [a, b]
    try:
        while True:
            ready, _, _ = select.select(sockets, [], [], 90)
            if not ready:
                continue
            for src in ready:
                data = src.recv(65536)
                if not data:
                    return
                (b if src is a else a).sendall(data)
    except Exception:
        return
    finally:
        for s in sockets:
            try:
                s.close()
            except Exception:
                pass


def open_listener(port: int) -> socket.socket:
    family = socket.AF_INET6 if ":" in BIND else socket.AF_INET
    sock = socket.socket(family, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind((BIND, port))
    sock.listen(BACKLOG)
    sock.setblocking(False)
    return sock


def main() -> None:
    if PORT_END < PORT_START:
        raise SystemExit("invalid port range")
    selector = selectors.DefaultSelector()
    listeners = []
    try:
        for port in range(PORT_START, PORT_END + 1):
            sock = open_listener(port)
            listeners.append(sock)
            selector.register(sock, selectors.EVENT_READ, port)

        while True:
            for key, _ in selector.select(timeout=30):
                listener = key.fileobj
                port = int(key.data)
                try:
                    client, _ = listener.accept()
                except (BlockingIOError, OSError):
                    continue
                try:
                    target = socket.create_connection((HUB_HOST, port), timeout=7)
                except Exception:
                    client.close()
                    continue
                threading.Thread(
                    target=pump,
                    args=(client, target),
                    name=f"vm-ssh-session-{port}",
                    daemon=True,
                ).start()
    finally:
        for sock in listeners:
            try:
                selector.unregister(sock)
            except Exception:
                pass
            try:
                sock.close()
            except Exception:
                pass
        selector.close()


if __name__ == "__main__":
    main()
