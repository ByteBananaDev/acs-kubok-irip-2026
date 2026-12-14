#!/usr/bin/env python3
import asyncio
import signal

LISTEN_HOST = "10.70.0.2"
LISTEN_PORT = 40100
SPACE_TARGET = ("10.70.0.2", 40000)
FLEET_TARGET = ("10.70.0.2", 40101)
MAX_HEADER = 64 * 1024
HEADER_TIMEOUT = 10.0

def target_for(data: bytes):
    try:
        line = data.split(b"\r\n", 1)[0].decode("ascii", "replace")
        parts = line.split(" ")
        path = parts[1] if len(parts) >= 2 else ""
    except Exception:
        path = ""
    if path.startswith("/internal/space/") or path.startswith("/api/v1/space/"):
        return SPACE_TARGET
    return FLEET_TARGET

async def initial_request(reader):
    data = bytearray()
    while len(data) < MAX_HEADER and b"\r\n\r\n" not in data:
        chunk = await asyncio.wait_for(reader.read(min(4096, MAX_HEADER - len(data))), HEADER_TIMEOUT)
        if not chunk:
            break
        data.extend(chunk)
    return bytes(data)

async def pipe(reader, writer):
    try:
        while True:
            data = await reader.read(65536)
            if not data:
                break
            writer.write(data)
            await writer.drain()
    except (ConnectionError, asyncio.CancelledError):
        pass
    finally:
        try:
            writer.close()
            await writer.wait_closed()
        except Exception:
            pass

async def handle(client_reader, client_writer):
    upstream_writer = None
    try:
        first = await initial_request(client_reader)
        if not first:
            return
        host, port = target_for(first)
        upstream_reader, upstream_writer = await asyncio.open_connection(host, port)
        upstream_writer.write(first)
        await upstream_writer.drain()
        await asyncio.gather(
            pipe(client_reader, upstream_writer),
            pipe(upstream_reader, client_writer),
        )
    except (ConnectionError, asyncio.TimeoutError):
        pass
    finally:
        for writer in (upstream_writer, client_writer):
            if writer is None:
                continue
            try:
                writer.close()
                await writer.wait_closed()
            except Exception:
                pass

async def main():
    server = await asyncio.start_server(handle, LISTEN_HOST, LISTEN_PORT, backlog=256)
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, stop.set)
        except NotImplementedError:
            pass
    async with server:
        task = asyncio.create_task(server.serve_forever())
        await stop.wait()
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass

if __name__ == "__main__":
    asyncio.run(main())
