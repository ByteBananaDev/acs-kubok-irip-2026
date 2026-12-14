#!/usr/bin/env python3
"""ACS raw TCP stream fan-out bus.

One producer connects to INPUT_PORT and sends raw bytes. Multiple consumers
connect to OUTPUT_PORT and each receives the same byte sequence. The bus does
not interpret, frame or transcode SDR data.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import signal
import socket
import time
from dataclasses import dataclass
from pathlib import Path

DEFAULT_BIND = os.environ.get("ACS_STREAM_BIND", "0.0.0.0")
DEFAULT_INPUT_PORT = int(os.environ.get("ACS_STREAM_INPUT_PORT", "7355"))
DEFAULT_OUTPUT_PORT = int(os.environ.get("ACS_STREAM_OUTPUT_PORT", "7356"))
DEFAULT_BUFFER = int(os.environ.get("ACS_STREAM_BUFFER_BYTES", "65536"))
DEFAULT_MAX_CLIENTS = int(os.environ.get("ACS_STREAM_MAX_CLIENTS", "32"))
DEFAULT_QUEUE_CHUNKS = int(os.environ.get("ACS_STREAM_CLIENT_QUEUE_CHUNKS", "128"))
DEFAULT_STATUS = Path(os.environ.get("ACS_STREAM_STATUS_FILE", "/run/acs-stream-bus/status.json"))


@dataclass
class Subscriber:
    sid: int
    peer: str
    writer: asyncio.StreamWriter
    queue: asyncio.Queue
    task: asyncio.Task


class StreamBus:
    def __init__(self, bind: str, input_port: int, output_port: int, *,
                 buffer_bytes: int = DEFAULT_BUFFER,
                 max_clients: int = DEFAULT_MAX_CLIENTS,
                 queue_chunks: int = DEFAULT_QUEUE_CHUNKS,
                 status_file: Path = DEFAULT_STATUS):
        self.bind = bind
        self.input_port = input_port
        self.output_port = output_port
        self.buffer_bytes = max(1024, min(int(buffer_bytes), 4 * 1024 * 1024))
        self.max_clients = max(1, min(int(max_clients), 256))
        self.queue_chunks = max(4, min(int(queue_chunks), 4096))
        self.status_file = Path(status_file)
        self.started_at = int(time.time())
        self.bytes_in = 0
        self.bytes_out = 0
        self.dropped_clients = 0
        self.producer_peer: str | None = None
        self.producer_connected_at: int | None = None
        self._subscribers: dict[int, Subscriber] = {}
        self._sid = 0
        self._last_status = 0.0
        self._status_lock = asyncio.Lock()
        self._producer_lock = asyncio.Lock()
        self._producer_active = False

    @staticmethod
    def _peer(writer: asyncio.StreamWriter) -> str:
        peer = writer.get_extra_info("peername")
        if isinstance(peer, tuple) and len(peer) >= 2:
            return f"{peer[0]}:{peer[1]}"
        return str(peer or "unknown")

    @staticmethod
    def _tune_socket(writer: asyncio.StreamWriter) -> None:
        sock = writer.get_extra_info("socket")
        if not sock:
            return
        try:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
        except OSError:
            pass
        try:
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass

    def snapshot(self) -> dict:
        return {
            "service": "acs-stream-bus",
            "bind": self.bind,
            "input_port": self.input_port,
            "output_port": self.output_port,
            "producer_connected": self._producer_active,
            "producer_peer": self.producer_peer,
            "producer_connected_at": self.producer_connected_at,
            "subscriber_count": len(self._subscribers),
            "subscribers": [{"id": s.sid, "peer": s.peer, "queue_depth": s.queue.qsize()}
                            for s in self._subscribers.values()],
            "bytes_in": self.bytes_in,
            "bytes_out": self.bytes_out,
            "dropped_clients": self.dropped_clients,
            "started_at": self.started_at,
            "updated_at": int(time.time()),
            "protocol": "raw-tcp",
            "fanout": True,
        }

    async def write_status(self, force: bool = False) -> None:
        now = time.monotonic()
        if not force and now - self._last_status < 0.5:
            return
        async with self._status_lock:
            now = time.monotonic()
            if not force and now - self._last_status < 0.5:
                return
            self.status_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.status_file.with_suffix(self.status_file.suffix + ".tmp")
            tmp.write_text(json.dumps(self.snapshot(), ensure_ascii=False, separators=(",", ":")) + "\n",
                           encoding="utf-8")
            os.chmod(tmp, 0o644)
            os.replace(tmp, self.status_file)
            self._last_status = now

    async def _subscriber_writer(self, sid: int, writer: asyncio.StreamWriter, queue: asyncio.Queue) -> None:
        try:
            while True:
                chunk = await queue.get()
                if chunk is None:
                    return
                writer.write(chunk)
                await writer.drain()
                self.bytes_out += len(chunk)
                await self.write_status()
        except (ConnectionError, asyncio.CancelledError):
            pass
        finally:
            try:
                writer.close()
                await writer.wait_closed()
            except Exception:
                pass
            self._subscribers.pop(sid, None)
            await self.write_status(force=True)

    async def handle_subscriber(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self._tune_socket(writer)
        if len(self._subscribers) >= self.max_clients:
            writer.close()
            await writer.wait_closed()
            return
        self._sid += 1
        sid = self._sid
        queue: asyncio.Queue = asyncio.Queue(maxsize=self.queue_chunks)
        task = asyncio.create_task(self._subscriber_writer(sid, writer, queue))
        self._subscribers[sid] = Subscriber(sid, self._peer(writer), writer, queue, task)
        await self.write_status(force=True)
        try:
            # Output clients do not send application data. Reading only detects EOF.
            while await reader.read(1024):
                pass
        except (ConnectionError, asyncio.CancelledError):
            pass
        finally:
            sub = self._subscribers.pop(sid, None)
            if sub:
                try:
                    sub.queue.put_nowait(None)
                except asyncio.QueueFull:
                    sub.task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            await self.write_status(force=True)

    async def _broadcast(self, chunk: bytes) -> None:
        stale: list[int] = []
        for sid, sub in list(self._subscribers.items()):
            try:
                sub.queue.put_nowait(chunk)
            except asyncio.QueueFull:
                stale.append(sid)
        for sid in stale:
            sub = self._subscribers.pop(sid, None)
            if not sub:
                continue
            self.dropped_clients += 1
            sub.task.cancel()
            try:
                sub.writer.close()
            except Exception:
                pass

    async def handle_producer(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self._tune_socket(writer)
        async with self._producer_lock:
            if self._producer_active:
                writer.close()
                await writer.wait_closed()
                return
            self._producer_active = True
            self.producer_peer = self._peer(writer)
            self.producer_connected_at = int(time.time())
        await self.write_status(force=True)
        try:
            while True:
                chunk = await reader.read(self.buffer_bytes)
                if not chunk:
                    break
                self.bytes_in += len(chunk)
                await self._broadcast(chunk)
                await self.write_status()
        except (ConnectionError, asyncio.CancelledError):
            pass
        finally:
            async with self._producer_lock:
                self._producer_active = False
                self.producer_peer = None
                self.producer_connected_at = None
            try:
                writer.close()
                await writer.wait_closed()
            except Exception:
                pass
            await self.write_status(force=True)

    async def run(self) -> None:
        input_server = await asyncio.start_server(self.handle_producer, self.bind, self.input_port)
        output_server = await asyncio.start_server(self.handle_subscriber, self.bind, self.output_port)
        await self.write_status(force=True)
        async with input_server, output_server:
            await asyncio.gather(input_server.serve_forever(), output_server.serve_forever())


def valid_port(value: str) -> int:
    n = int(value)
    if not 1 <= n <= 65535:
        raise argparse.ArgumentTypeError("port must be 1..65535")
    return n


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--bind", default=DEFAULT_BIND)
    ap.add_argument("--input-port", type=valid_port, default=DEFAULT_INPUT_PORT)
    ap.add_argument("--output-port", type=valid_port, default=DEFAULT_OUTPUT_PORT)
    ap.add_argument("--buffer-bytes", type=int, default=DEFAULT_BUFFER)
    ap.add_argument("--max-clients", type=int, default=DEFAULT_MAX_CLIENTS)
    ap.add_argument("--queue-chunks", type=int, default=DEFAULT_QUEUE_CHUNKS)
    ap.add_argument("--status-file", type=Path, default=DEFAULT_STATUS)
    ap.add_argument("--print-config", action="store_true")
    args = ap.parse_args()
    if args.input_port == args.output_port:
        raise SystemExit("input and output ports must differ")
    bus = StreamBus(args.bind, args.input_port, args.output_port,
                    buffer_bytes=args.buffer_bytes,
                    max_clients=args.max_clients,
                    queue_chunks=args.queue_chunks,
                    status_file=args.status_file)
    if args.print_config:
        print(json.dumps(bus.snapshot(), indent=2))
        return 0
    try:
        asyncio.run(bus.run())
    except KeyboardInterrupt:
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
