"""Extension point for real front-panel protocol support.

Today nothing is registered: the 16- and 20-byte packets and whatever else the
panel may send have no established meaning, so they are captured raw and
answered according to ``legacy.reply_to_unhandled`` - never executed.

Once a capture of the panel's Ethernet traffic exists, support is added here:

1. write a handler ``handler(client, packet, state) -> CompatResult``;
2. register it for its packet size with ``PanelCompatibility.register``;
3. switch ``front_panel.mode`` to ``legacy_compatible``.

A handler receives an immutable state snapshot and can return reply bytes.  It
has no reference to the command arbiter or the USS master, so by construction
it cannot move the antenna.
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from typing import Any, Callable, Deque, Dict, List, Optional

MODE_DISABLED = "disabled"
MODE_OBSERVE = "legacy_observe"
MODE_COMPATIBLE = "legacy_compatible"


@dataclass(frozen=True)
class CompatResult:
    handled: bool
    reply: Optional[bytes] = None
    note: str = ""


Handler = Callable[[Dict[str, Any], Any, Any], CompatResult]


class PanelCompatibility:
    def __init__(self, mode: str = MODE_OBSERVE, keep_recent: int = 64):
        if mode not in (MODE_DISABLED, MODE_OBSERVE, MODE_COMPATIBLE):
            raise ValueError("unknown front panel mode: %r" % (mode,))
        self.mode = mode
        self._handlers: Dict[int, Handler] = {}
        self._fingerprints: List[Callable[[Dict[str, Any]], Optional[float]]] = []
        self.recent_unknown: Deque[Dict[str, Any]] = deque(maxlen=keep_recent)
        self.handled = 0

    def register(self, packet_size: int, handler: Handler) -> None:
        """Attach a handler for one packet size (used in ``legacy_compatible``)."""
        self._handlers[int(packet_size)] = handler

    def register_fingerprint(self, fingerprint: Callable[[Dict[str, Any]], Optional[float]]) -> None:
        """Attach a behavioural test: polling signature -> confidence 0..1 or None."""
        self._fingerprints.append(fingerprint)

    def registered_sizes(self) -> List[int]:
        return sorted(self._handlers)

    def fingerprint_confidence(self, signature: Dict[str, Any]) -> Optional[float]:
        best: Optional[float] = None
        for fingerprint in self._fingerprints:
            try:
                value = fingerprint(signature)
            except Exception:
                value = None
            if value is not None:
                best = value if best is None else max(best, value)
        return best

    def remember(self, record: Dict[str, Any]) -> None:
        self.recent_unknown.append(record)

    def handle(self, client: Dict[str, Any], packet: Any, state: Any) -> CompatResult:
        if self.mode != MODE_COMPATIBLE:
            return CompatResult(False, None, "mode_%s" % self.mode)
        handler = self._handlers.get(packet.size)
        if handler is None:
            return CompatResult(False, None, "no_handler_for_size_%d" % packet.size)
        try:
            result = handler(client, packet, state)
        except Exception as exc:
            return CompatResult(False, None, "handler_error:%r" % (exc,))
        if result.handled:
            self.handled += 1
        return result
