from __future__ import annotations

import abc
import asyncio
from dataclasses import dataclass
from typing import Any

from .protocol import ProtocolSession


class AsyncTransport(abc.ABC):
    @abc.abstractmethod
    async def send(self, message: dict[str, Any]) -> None: ...

    @abc.abstractmethod
    async def receive(self) -> dict[str, Any]: ...

    @abc.abstractmethod
    async def close(self) -> None: ...


@dataclass(slots=True)
class MemoryTransport(AsyncTransport):
    incoming: asyncio.Queue[str]
    outgoing: asyncio.Queue[str]
    protocol: ProtocolSession
    closed: bool = False

    async def send(self, message: dict[str, Any]) -> None:
        if self.closed:
            raise RuntimeError("transport closed")
        await self.outgoing.put(self.protocol.encode(message))

    async def receive(self) -> dict[str, Any]:
        if self.closed:
            raise RuntimeError("transport closed")
        raw = await self.incoming.get()
        return self.protocol.decode(raw).body

    async def close(self) -> None:
        self.closed = True


def memory_transport_pair(source_a: str = "a", source_b: str = "b") -> tuple[MemoryTransport, MemoryTransport]:
    a_to_b: asyncio.Queue[str] = asyncio.Queue()
    b_to_a: asyncio.Queue[str] = asyncio.Queue()
    a = MemoryTransport(b_to_a, a_to_b, ProtocolSession(source=source_a, target=source_b))
    b = MemoryTransport(a_to_b, b_to_a, ProtocolSession(source=source_b, target=source_a))
    return a, b


class WebSocketTransport(AsyncTransport):
    """Adapter for an already-connected websockets-compatible object."""

    def __init__(self, websocket: Any, protocol: ProtocolSession):
        self.websocket = websocket
        self.protocol = protocol

    async def send(self, message: dict[str, Any]) -> None:
        await self.websocket.send(self.protocol.encode(message))

    async def receive(self) -> dict[str, Any]:
        raw = await self.websocket.recv()
        return self.protocol.decode(raw).body

    async def close(self) -> None:
        await self.websocket.close()
