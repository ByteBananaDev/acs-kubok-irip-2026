"""Packet-size registry of the legacy contract.

::

    LegacyPacketDispatcher
      12 -> state request
      16 -> compatibility hook   (meaning not established: recorded, no action)
      20 -> compatibility hook   (meaning not established: recorded, no action)
      28 -> motion

The registry is the only place that maps a packet size to behaviour.  A size
without an established meaning has a handler that validates, records and
answers - and cannot move anything, because it has no path to the arbiter.
"""
from __future__ import annotations

from typing import Any, Callable, Dict, List, Optional

from .. import constants as C
from .framing import Packet

Handler = Callable[[Any, Packet], Optional[bytes]]


class LegacyPacketDispatcher:
    def __init__(self) -> None:
        self._handlers: Dict[int, Handler] = {}
        self._names: Dict[int, str] = {}

    def register(self, size: int, name: str, handler: Handler) -> None:
        if size not in C.TCP_KNOWN_SIZES:
            raise ValueError("size %d is not part of the legacy contract" % size)
        self._handlers[size] = handler
        self._names[size] = name

    def dispatch(self, connection: Any, packet: Packet) -> Optional[bytes]:
        handler = self._handlers.get(packet.size)
        if handler is None:
            return None
        return handler(connection, packet)

    def describe(self) -> List[Dict[str, Any]]:
        return [{"size": size, "handler": self._names[size]} for size in sorted(self._handlers)]
