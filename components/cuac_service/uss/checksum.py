"""USS block check character.

The BCC is the XOR of every byte of the telegram that precedes it, starting
with STX.  Kept as two small pure functions so that the serial code never has
to know how the checksum is formed.
"""
from __future__ import annotations


def compute_bcc(data: bytes) -> int:
    """XOR of all bytes in ``data`` (STX .. last net data byte)."""
    bcc = 0
    for byte in bytes(data):
        bcc ^= byte
    return bcc


def validate_bcc(frame: bytes) -> bool:
    """True when the last byte of ``frame`` is the BCC of the bytes before it."""
    frame = bytes(frame)
    if len(frame) < 2:
        return False
    return compute_bcc(frame[:-1]) == frame[-1]
