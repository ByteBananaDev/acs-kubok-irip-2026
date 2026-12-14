from __future__ import annotations

import collections
import threading
import time
from dataclasses import dataclass

from .dataflow import StreamBlock


class ReplayRequired(RuntimeError):
    def __init__(self, sequence: int, oldest_available: int):
        super().__init__(f"replay_required:{sequence}:{oldest_available}")
        self.sequence = sequence
        self.oldest_available = oldest_available


@dataclass(frozen=True)
class RingStatus:
    stream_id: str
    blocks: int
    oldest_sequence: int | None
    newest_sequence: int | None
    published_blocks: int
    evicted_blocks: int
    sequence_gaps: int


class StreamRing:
    """Bounded LIVE ring. Consumers never apply backpressure to acquisition.

    Falling behind the oldest in-memory sequence produces ReplayRequired; the
    orchestration layer then reads sealed RAID chunks until the cursor catches
    the current LIVE window.
    """

    def __init__(self, stream_id: str, max_blocks: int = 256):
        if max_blocks < 2:
            raise ValueError("max_blocks_too_small")
        self.stream_id = str(stream_id)
        self.max_blocks = int(max_blocks)
        self._blocks: collections.deque[StreamBlock] = collections.deque()
        self._cv = threading.Condition()
        self._published = 0
        self._evicted = 0
        self._gaps = 0
        self._last_sequence: int | None = None

    def publish(self, block: StreamBlock) -> None:
        if block.stream_id != self.stream_id:
            raise ValueError("stream_id_mismatch")
        with self._cv:
            if self._last_sequence is not None:
                if block.sequence <= self._last_sequence:
                    raise ValueError("sequence_not_monotonic")
                if block.sequence != self._last_sequence + 1:
                    self._gaps += block.sequence - self._last_sequence - 1
            self._last_sequence = block.sequence
            self._blocks.append(block)
            self._published += 1
            while len(self._blocks) > self.max_blocks:
                self._blocks.popleft()
                self._evicted += 1
            self._cv.notify_all()

    def status(self) -> RingStatus:
        with self._cv:
            return RingStatus(
                stream_id=self.stream_id,
                blocks=len(self._blocks),
                oldest_sequence=self._blocks[0].sequence if self._blocks else None,
                newest_sequence=self._blocks[-1].sequence if self._blocks else None,
                published_blocks=self._published,
                evicted_blocks=self._evicted,
                sequence_gaps=self._gaps,
            )

    def next_block(self, sequence: int, timeout: float | None = None) -> StreamBlock | None:
        deadline = None if timeout is None else time.monotonic() + max(0.0, timeout)
        with self._cv:
            while True:
                if self._blocks:
                    oldest = self._blocks[0].sequence
                    newest = self._blocks[-1].sequence
                    if sequence < oldest:
                        raise ReplayRequired(sequence, oldest)
                    if sequence <= newest:
                        for block in self._blocks:
                            if block.sequence == sequence:
                                return block
                        # A source-side sequence gap is explicit; callers may
                        # decide whether archive replay can fill it.
                        raise ReplayRequired(sequence, oldest)
                if deadline is not None:
                    remain = deadline - time.monotonic()
                    if remain <= 0:
                        return None
                    self._cv.wait(remain)
                else:
                    self._cv.wait()


class StreamCursor:
    def __init__(self, ring: StreamRing, start_sequence: int):
        self.ring = ring
        self.next_sequence = int(start_sequence)
        self.last_committed_sequence: int | None = None

    def read(self, timeout: float | None = None) -> StreamBlock | None:
        block = self.ring.next_block(self.next_sequence, timeout)
        if block is not None:
            self.next_sequence = block.sequence + 1
        return block

    def commit(self, sequence: int) -> None:
        sequence = int(sequence)
        if sequence >= self.next_sequence:
            raise ValueError("cannot_commit_unread_sequence")
        if self.last_committed_sequence is not None and sequence < self.last_committed_sequence:
            raise ValueError("checkpoint_regression")
        self.last_committed_sequence = sequence
