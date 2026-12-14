"""State broker: one writer-serialised canonical state, immutable snapshots out.

Producers (USS scheduler, command arbiter, TCP server, watchdog) publish field
updates.  Consumers (legacy TCP replies, diagnostics, the front-panel adapter)
only ever receive ``CanonicalControllerState`` snapshots - never references to
mutable driver internals.
"""
from __future__ import annotations

import threading
import time
from dataclasses import replace
from typing import Any, Callable, List

from .model import CanonicalAxisState, CanonicalControllerState

Listener = Callable[[CanonicalControllerState], None]


class StateBroker:
    def __init__(self, initial: CanonicalControllerState):
        self._lock = threading.RLock()
        self._state = replace(initial, sequence=0, timestamp=time.time())
        self._listeners: List[Listener] = []

    def snapshot(self) -> CanonicalControllerState:
        # Reading a reference to an immutable object is atomic.
        return self._state

    def subscribe(self, listener: Listener) -> None:
        with self._lock:
            self._listeners.append(listener)

    def update_axis(self, axis: str, **changes: Any) -> CanonicalControllerState:
        if axis not in ("az", "el"):
            raise KeyError(axis)
        with self._lock:
            current: CanonicalAxisState = getattr(self._state, axis)
            updated = replace(current, **changes)
            self._state = replace(self._state, **{axis: updated},
                                  sequence=self._state.sequence + 1, timestamp=time.time())
            state, listeners = self._state, list(self._listeners)
        self._notify(state, listeners)
        return state

    def update(self, **changes: Any) -> CanonicalControllerState:
        with self._lock:
            self._state = replace(self._state, sequence=self._state.sequence + 1,
                                  timestamp=time.time(), **changes)
            state, listeners = self._state, list(self._listeners)
        self._notify(state, listeners)
        return state

    @staticmethod
    def _notify(state: CanonicalControllerState, listeners: List[Listener]) -> None:
        for listener in listeners:
            try:
                listener(state)
            except Exception:
                # A consumer must never be able to break state publication.
                pass
