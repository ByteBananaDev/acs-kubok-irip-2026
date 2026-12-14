"""Byte-level serial link abstraction used by the USS master."""
from __future__ import annotations

from typing import Any, Dict


class LinkError(OSError):
    """The link itself failed (device gone, I/O error) - not a protocol error."""


class SerialLink:
    """Minimal half-duplex byte pipe.

    ``read`` returns whatever is available within ``timeout_s`` (possibly
    ``b""``); it never blocks longer.  All methods raise ``LinkError`` when the
    device is unusable.
    """

    name = "abstract"
    #: True only for a link that drives real hardware.
    is_real = False

    def open(self) -> None:
        raise NotImplementedError

    def close(self) -> None:
        raise NotImplementedError

    @property
    def is_open(self) -> bool:
        raise NotImplementedError

    def write(self, data: bytes) -> None:
        raise NotImplementedError

    def read(self, max_bytes: int, timeout_s: float) -> bytes:
        raise NotImplementedError

    def flush_input(self) -> bytes:
        """Discard pending input and return it so that it can be recorded."""
        return b""

    def describe(self) -> Dict[str, Any]:
        return {"backend": self.name, "open": self.is_open, "real": self.is_real}
