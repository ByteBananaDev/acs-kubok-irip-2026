from __future__ import annotations

import math
import random
import struct
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator

SOURCE_LIVE = "live"
SOURCE_REPLAY = "replay"
SOURCE_SYNTHETIC = "synthetic"
TEST_SOURCES = {SOURCE_REPLAY, SOURCE_SYNTHETIC}


@dataclass(frozen=True)
class StreamBlock:
    experiment_id: str | None
    stream_id: str
    source_type: str
    sequence: int
    first_sample: int
    sample_count: int
    sample_rate: int
    center_hz: int
    payload_format: str
    payload: bytes
    scientific: bool

    def header(self) -> dict:
        return {
            "protocol": "ACS-DATASTREAM-1.0",
            "experiment_id": self.experiment_id,
            "stream_id": self.stream_id,
            "source_type": self.source_type,
            "sequence": self.sequence,
            "first_sample": self.first_sample,
            "sample_count": self.sample_count,
            "sample_rate": self.sample_rate,
            "center_hz": self.center_hz,
            "payload_format": self.payload_format,
            "payload_bytes": len(self.payload),
            "scientific": self.scientific,
        }


def _s12(v: int) -> int:
    return max(-2048, min(2047, int(v)))


def pack_iq12(i: int, q: int) -> bytes:
    i &= 0xFFF
    q &= 0xFFF
    word = i | (q << 12)
    return bytes((word & 0xFF, (word >> 8) & 0xFF, (word >> 16) & 0xFF))


class SyntheticIQ12:
    """Deterministic non-scientific source used only for program/script tests."""

    def __init__(self, *, stream_id: str, sample_rate: int, center_hz: int, tone_offset_hz: float = 100_000.0,
                 amplitude: float = 0.5, noise: float = 0.0, seed: int = 1, block_samples: int = 4096):
        if sample_rate <= 0 or block_samples <= 0:
            raise ValueError("bad_synthetic_config")
        self.stream_id = str(stream_id)
        self.sample_rate = int(sample_rate)
        self.center_hz = int(center_hz)
        self.tone_offset_hz = float(tone_offset_hz)
        self.amplitude = max(0.0, min(1.0, float(amplitude)))
        self.noise = max(0.0, min(1.0, float(noise)))
        self.seed = int(seed)
        self.block_samples = int(block_samples)

    def blocks(self, count: int) -> Iterator[StreamBlock]:
        rng = random.Random(self.seed)
        first = 0
        phase_step = 2.0 * math.pi * self.tone_offset_hz / self.sample_rate
        for sequence in range(int(count)):
            out = bytearray()
            for n in range(self.block_samples):
                phase = phase_step * (first + n)
                ni = (rng.random() * 2.0 - 1.0) * self.noise
                nq = (rng.random() * 2.0 - 1.0) * self.noise
                i = _s12(round((math.cos(phase) * self.amplitude + ni) * 2047))
                q = _s12(round((math.sin(phase) * self.amplitude + nq) * 2047))
                out += pack_iq12(i, q)
            yield StreamBlock(
                experiment_id=None, stream_id=self.stream_id, source_type=SOURCE_SYNTHETIC,
                sequence=sequence, first_sample=first, sample_count=self.block_samples,
                sample_rate=self.sample_rate, center_hz=self.center_hz,
                payload_format="acs-packed3-iq12-v1", payload=bytes(out), scientific=False,
            )
            first += self.block_samples


class ReplayIQ12:
    """Replay a sealed packed-IQ12 file for test jobs.

    Authorization is intentionally outside this class. The caller must hand it
    an already-authorized, immutable archive path.
    """

    def __init__(self, *, path: str | Path, experiment_id: str, stream_id: str, sample_rate: int,
                 center_hz: int, block_samples: int = 4096, speed: float = 1.0):
        self.path = Path(path)
        if self.path.is_symlink() or not self.path.is_file():
            raise ValueError("bad_replay_file")
        if sample_rate <= 0 or block_samples <= 0 or speed <= 0:
            raise ValueError("bad_replay_config")
        self.experiment_id = str(experiment_id)
        self.stream_id = str(stream_id)
        self.sample_rate = int(sample_rate)
        self.center_hz = int(center_hz)
        self.block_samples = int(block_samples)
        self.speed = float(speed)

    def blocks(self) -> Iterator[StreamBlock]:
        bytes_per_block = self.block_samples * 3
        sequence = 0
        first = 0
        target_sec = self.block_samples / self.sample_rate / self.speed
        with self.path.open("rb") as f:
            while True:
                started = time.monotonic()
                payload = f.read(bytes_per_block)
                if not payload:
                    return
                if len(payload) % 3:
                    raise RuntimeError("replay_truncated_iq12")
                samples = len(payload) // 3
                yield StreamBlock(
                    experiment_id=self.experiment_id, stream_id=self.stream_id, source_type=SOURCE_REPLAY,
                    sequence=sequence, first_sample=first, sample_count=samples,
                    sample_rate=self.sample_rate, center_hz=self.center_hz,
                    payload_format="acs-packed3-iq12-v1", payload=payload, scientific=False,
                )
                sequence += 1
                first += samples
                remain = target_sec - (time.monotonic() - started)
                if remain > 0:
                    time.sleep(remain)
