"""USS master: one request/reply exchange at a time on the serial link.

Responsibilities:

* build the telegram, keep the idle gap, transmit, collect the reply;
* resynchronise on noise and validate BCC and address;
* record every byte that crosses the line (TX, RX, noise, echo);
* enforce the transmit guard: a telegram that is not the idle telegram leaves
  this process only for an axis that was explicitly armed.

The master knows nothing about ownership, leases or TCP.
"""
from __future__ import annotations

import threading
import time
from typing import Any, Dict, Iterable, Optional, Sequence, Set, Tuple

from ..backends.base import LinkError, SerialLink
from .frame import FrameProfile, UssFrame, build_frame
from .g120 import DriveCommand, G120Profile
from .parser import (EVENT_BAD_BCC, EVENT_FRAME, EVENT_GARBAGE, EVENT_TRUNCATED,
                     UssStreamParser)


class UssError(Exception):
    kind = "uss_error"

    def __init__(self, message: str, transmitted: bool = False):
        super().__init__(message)
        self.transmitted = transmitted


class UssTimeout(UssError):
    kind = "timeout"


class UssChecksumError(UssError):
    kind = "bad_checksum"


class UssLinkError(UssError):
    kind = "link_error"


class TxPolicy:
    """Last gate before the wire.

    The command arbiter already decides what may move.  This guard is an
    independent second line: whatever reaches the master, a non-idle telegram
    is replaced by the idle telegram unless the axis is armed, and always when
    ``force_idle`` is set by the watchdog.
    """

    def __init__(self, profile: G120Profile):
        self.profile = profile
        self.force_idle = threading.Event()
        self._armed: Set[str] = set()
        self._lock = threading.Lock()
        self.blocked = 0

    def arm(self, axes: Iterable[str]) -> None:
        with self._lock:
            self._armed = set(axes)

    def disarm(self) -> None:
        self.arm(())

    @property
    def armed_axes(self) -> Tuple[str, ...]:
        with self._lock:
            return tuple(sorted(self._armed))

    def filter(self, axis: str, command: DriveCommand) -> Tuple[DriveCommand, Optional[str]]:
        with self._lock:
            armed = axis in self._armed
        # An axis that may not be moved gets the "not in use" telegram and the
        # start-up words, nothing else - not even standby.
        if self.profile.is_disabled_or_startup(command):
            return command, None
        if not armed:
            self.blocked += 1
            return self.profile.disabled_command(), "axis_not_armed"
        if self.profile.is_rest(command):
            return command, None
        if self.force_idle.is_set():
            self.blocked += 1
            return self.profile.standby_command(), "force_idle"
        return command, None

    def rest_command(self, axis: str) -> DriveCommand:
        """The telegram this axis rests on: standby when it may move, else disabled."""
        with self._lock:
            return self.profile.rest_command(axis in self._armed)


class UssMaster:
    def __init__(self, link: SerialLink, frame_profile: FrameProfile,
                 response_timeout_s: float = 0.1, inter_frame_gap_s: float = 0.002,
                 recorder=None, metrics=None, g120: Optional[G120Profile] = None):
        self.link = link
        self.frame_profile = frame_profile
        self.response_timeout_s = float(response_timeout_s)
        self.inter_frame_gap_s = float(inter_frame_gap_s)
        self.recorder = recorder
        self.metrics = metrics
        self.g120 = g120
        self._parser = UssStreamParser(frame_profile)
        self._io_lock = threading.Lock()
        self._last_io = 0.0

    # -- helpers ----------------------------------------------------------
    def _count(self, name: str, amount: float = 1) -> None:
        if self.metrics is not None:
            self.metrics.inc(name, amount)

    def _record(self, direction: str, data: bytes, **kwargs: Any) -> None:
        if self.recorder is not None and data:
            self.recorder.serial(direction, data, **kwargs)

    def _decoded_request(self, words: Sequence[int]) -> Optional[Dict[str, Any]]:
        return self.g120.describe_request(words) if self.g120 is not None else None

    def _decoded_reply(self, frame: UssFrame) -> Optional[Dict[str, Any]]:
        return self.g120.decode_reply(frame.words).as_dict() if self.g120 is not None else None

    # -- exchange ---------------------------------------------------------
    def exchange(self, axis: str, address: int, words: Sequence[int], *,
                 command_source: Optional[str] = None,
                 command_owner: Optional[str] = None) -> UssFrame:
        """Send one telegram to ``address`` and return its valid reply.

        Raises ``UssTimeout``, ``UssChecksumError`` or ``UssLinkError``; the
        exception's ``transmitted`` tells whether the request left the host.
        """
        request = build_frame(address, words, self.frame_profile)
        with self._io_lock:
            transmitted = False
            try:
                stray = self.link.flush_input()
                if stray:
                    self._count("uss_garbage_bytes", len(stray))
                    self._record("rx", stray, note="unsolicited_before_request")
                self._parser.reset()
                gap = self.inter_frame_gap_s - (time.monotonic() - self._last_io)
                if gap > 0:
                    time.sleep(gap)
                self.link.write(request)
                transmitted = True
                self._count("uss_tx")
                self._record("tx", request, axis=axis, address=address, checksum_ok=True,
                             pzd=list(words), decoded=self._decoded_request(words),
                             command_source=command_source, command_owner=command_owner)
                return self._collect_reply(axis, address, request)
            except LinkError as exc:
                self._count("uss_link_errors")
                raise UssLinkError(str(exc), transmitted=transmitted)
            finally:
                self._last_io = time.monotonic()

    def _collect_reply(self, axis: str, address: int, request: bytes) -> UssFrame:
        deadline = time.monotonic() + self.response_timeout_s
        saw_bad_bcc = False
        echo_seen = False
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            chunk = self.link.read(256, remaining)
            if not chunk:
                continue
            for event in self._parser.feed(chunk):
                if event.kind == EVENT_FRAME:
                    frame = event.frame
                    if not echo_seen and frame.raw == request:
                        # A half-duplex converter may loop our own telegram back.
                        echo_seen = True
                        self._count("uss_echo_frames")
                        self._record("rx", frame.raw, axis=axis, address=frame.address,
                                     checksum_ok=True, note="echo_of_request")
                        continue
                    if frame.address != address:
                        self._count("uss_wrong_address")
                        self._record("rx", frame.raw, address=frame.address, checksum_ok=True,
                                     pzd=list(frame.words), note="wrong_address_expected_%d" % address)
                        continue
                    self._count("uss_rx")
                    self._record("rx", frame.raw, axis=axis, address=frame.address, checksum_ok=True,
                                 pzd=list(frame.words), decoded=self._decoded_reply(frame))
                    return frame
                if event.kind == EVENT_BAD_BCC:
                    saw_bad_bcc = True
                    self._count("uss_bad_checksum")
                    self._record("rx", event.raw, axis=axis, checksum_ok=False, note="bad_bcc")
                elif event.kind == EVENT_GARBAGE:
                    self._count("uss_garbage_bytes", len(event.raw))
                    self._record("rx", event.raw, note="garbage")
            if saw_bad_bcc:
                break
        for event in self._parser.flush():
            if event.kind == EVENT_TRUNCATED:
                self._record("rx", event.raw, axis=axis, checksum_ok=False, note="truncated")
        if saw_bad_bcc:
            raise UssChecksumError("reply from address %d failed the BCC check" % address, transmitted=True)
        self._count("uss_timeouts")
        raise UssTimeout("no valid reply from address %d within %.0f ms"
                         % (address, self.response_timeout_s * 1000), transmitted=True)

    # -- emergency path (watchdog) -----------------------------------------
    def emergency_idle(self, targets: Iterable[Tuple[str, int]], idle_words,
                       lock_timeout_s: float = 0.25) -> bool:
        """Best effort: push the idle telegram to every drive.

        ``idle_words`` is one word sequence for all drives or a mapping
        axis -> word sequence (the drives may idle with different words).

        Used by the independent watchdog when the polling loop is stuck.  It
        takes the I/O lock with a timeout so that it cannot hang as well.
        Returns False when the line could not be taken or written.
        """
        if not self._io_lock.acquire(timeout=lock_timeout_s):
            return False
        try:
            ok = True
            for axis, address in targets:
                words = idle_words[axis] if isinstance(idle_words, dict) else idle_words
                frame = build_frame(address, words, self.frame_profile)
                try:
                    self.link.write(frame)
                    self._count("uss_tx")
                    self._record("tx", frame, axis=axis, address=address, checksum_ok=True,
                                 pzd=list(words), note="watchdog_emergency_idle")
                    time.sleep(max(self.inter_frame_gap_s, 0.02))
                except LinkError:
                    ok = False
            return ok
        finally:
            self._last_io = time.monotonic()
            self._io_lock.release()
