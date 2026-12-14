from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import socket
import socketserver
import threading
import time
from pathlib import Path

from .dataflow import ReplayIQ12, SyntheticIQ12, StreamBlock
from .experiments import ExperimentStore
from .stream_bus import ReplayRequired, StreamRing
from .stream_protocol import PROTOCOL, Frame, read_frame, write_frame


def _safe_job_id(value: str) -> str:
    value = str(value or "")
    if not value or len(value) > 160 or any(c not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-" for c in value):
        raise ValueError("bad_job_id")
    if value in {".", ".."}:
        raise ValueError("bad_job_id")
    return value


class GrantStore:
    """System-only short-lived grants for VM/script stream access."""

    def __init__(self, root: str | Path):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            os.chmod(self.root, 0o700)
        except OSError:
            pass

    def _path(self, job_id: str) -> Path:
        safe = _safe_job_id(job_id)
        return self.root / (hashlib.sha256(safe.encode()).hexdigest() + ".json")

    def issue(self, job_id: str, source: dict, ttl_sec: int = 3600) -> str:
        job_id = _safe_job_id(job_id)
        token = secrets.token_urlsafe(36)
        record = {
            "schema": "ACS-DATAFLOW-GRANT-1.0",
            "job_id": job_id,
            "token_sha256": hashlib.sha256(token.encode()).hexdigest(),
            "source": dict(source or {}),
            "created_at": int(time.time()),
            "expires_at": int(time.time()) + max(30, min(int(ttl_sec), 86400)),
        }
        target = self._path(job_id)
        tmp = target.with_suffix(".tmp")
        fd = os.open(tmp, os.O_CREAT | os.O_WRONLY | os.O_TRUNC | os.O_CLOEXEC, 0o600)
        try:
            os.write(fd, (json.dumps(record, sort_keys=True, separators=(",", ":")) + "\n").encode())
            os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(tmp, target)
        return token

    def load(self, job_id: str, token: str) -> dict:
        target = self._path(job_id)
        try:
            record = json.loads(target.read_text())
        except Exception as exc:
            raise PermissionError("dataflow_grant_not_found") from exc
        if int(record.get("expires_at") or 0) < int(time.time()):
            try:
                target.unlink()
            except OSError:
                pass
            raise PermissionError("dataflow_grant_expired")
        expected = str(record.get("token_sha256") or "")
        actual = hashlib.sha256(str(token or "").encode()).hexdigest()
        if not expected or not hmac.compare_digest(expected, actual):
            raise PermissionError("dataflow_grant_invalid")
        return record

    def revoke(self, job_id: str) -> None:
        try:
            self._path(job_id).unlink()
        except FileNotFoundError:
            pass


class DataflowRuntime:
    def __init__(self, experiment_store: ExperimentStore, ring_blocks: int = 256):
        self.experiments = experiment_store
        self.ring_blocks = max(8, int(ring_blocks))
        self._rings: dict[str, StreamRing] = {}
        self._lock = threading.Lock()

    def ring(self, stream_id: str) -> StreamRing:
        stream_id = str(stream_id or "")
        if not stream_id:
            raise ValueError("stream_id_required")
        with self._lock:
            ring = self._rings.get(stream_id)
            if ring is None:
                ring = self._rings[stream_id] = StreamRing(stream_id, self.ring_blocks)
            return ring

    def publish(self, header: dict, payload: bytes) -> None:
        if str(header.get("source_type") or "live") != "live":
            raise ValueError("ingest_must_be_live")
        block = StreamBlock(
            experiment_id=header.get("experiment_id"),
            stream_id=str(header["stream_id"]),
            source_type="live",
            sequence=int(header["sequence"]),
            first_sample=int(header["first_sample"]),
            sample_count=int(header["sample_count"]),
            sample_rate=int(header["sample_rate"]),
            center_hz=int(header["center_hz"]),
            payload_format=str(header.get("payload_format") or "acs-packed3-iq12-v1"),
            payload=bytes(payload),
            scientific=True,
        )
        if block.sample_count < 0 or len(block.payload) != block.sample_count * 3:
            raise ValueError("bad_live_payload_size")
        self.ring(block.stream_id).publish(block)


class _ConsumerHandler(socketserver.StreamRequestHandler):
    def handle(self):
        gateway: DataflowGateway = self.server.gateway
        self.connection.settimeout(gateway.client_timeout)
        stop = threading.Event()
        try:
            hello = read_frame(self.rfile)
            h = hello.header
            if h.get("protocol") != PROTOCOL or h.get("type") != "hello":
                raise PermissionError("hello_required")
            job_id = _safe_job_id(str(h.get("job_id") or ""))
            grant = gateway.grants.load(job_id, str(h.get("job_token") or ""))
            source = dict(grant.get("source") or {})
            write_frame(self.wfile, {"protocol": PROTOCOL, "type": "ready", "job_id": job_id})

            sub = read_frame(self.rfile).header
            if sub.get("protocol") != PROTOCOL or sub.get("type") != "subscribe":
                raise ValueError("subscribe_required")
            after = sub.get("after_sequence")
            start_sequence = 0 if after is None else int(after) + 1

            def control_reader():
                while not stop.is_set():
                    try:
                        frame = read_frame(self.rfile)
                    except (EOFError, socket.timeout, OSError):
                        return
                    header = frame.header
                    kind = str(header.get("type") or "")
                    if kind == "heartbeat":
                        continue
                    if kind != "commit":
                        continue
                    try:
                        sequence = int(header["sequence"])
                        first_sample = int(header["first_sample"])
                        stream_id = str(header["stream_id"])
                        if stream_id != str(source.get("stream_id") or ""):
                            continue
                        exp_id = source.get("experiment_id")
                        if exp_id:
                            gateway.experiments.checkpoint(
                                str(exp_id), job_id, stream_id, sequence, first_sample,
                                {"state_sha256": header.get("state_sha256")} if header.get("state_sha256") else {},
                            )
                            if gateway.checkpoint_callback:
                                try:
                                    gateway.checkpoint_callback({
                                        "experiment_id": str(exp_id),
                                        "job_id": job_id,
                                        "stream_id": stream_id,
                                        "sequence": sequence,
                                        "first_sample": first_sample,
                                        "state_sha256": header.get("state_sha256"),
                                    })
                                except Exception:
                                    pass
                    except Exception:
                        continue

            reader = threading.Thread(target=control_reader, name="acs-dataflow-control-" + job_id[:48], daemon=True)
            reader.start()
            gateway.serve_source(self.wfile, source, start_sequence, stop_event=stop)
        except (BrokenPipeError, ConnectionResetError, EOFError, socket.timeout):
            return
        except Exception as exc:
            try:
                write_frame(self.wfile, {"protocol": PROTOCOL, "type": "error", "error": str(exc)})
            except Exception:
                pass
        finally:
            stop.set()


class _IngestHandler(socketserver.StreamRequestHandler):
    def handle(self):
        gateway: DataflowGateway = self.server.gateway
        self.connection.settimeout(gateway.client_timeout)
        try:
            hello = read_frame(self.rfile).header
            if hello.get("protocol") != PROTOCOL or hello.get("type") != "ingest":
                raise PermissionError("ingest_hello_required")
            write_frame(self.wfile, {"protocol": PROTOCOL, "type": "ready", "role": "ingest"})
            while True:
                frame = read_frame(self.rfile)
                if frame.header.get("type") != "data":
                    raise ValueError("ingest_data_required")
                gateway.runtime.publish(frame.header, frame.payload)
        except (BrokenPipeError, ConnectionResetError, EOFError, socket.timeout):
            return
        except Exception as exc:
            try:
                write_frame(self.wfile, {"protocol": PROTOCOL, "type": "error", "error": str(exc)})
            except Exception:
                pass


class _ThreadingUnixServer(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True
    allow_reuse_address = True


class DataflowGateway:
    """HUB-local data gateway. Acquisition never waits for consumers."""

    def __init__(
        self,
        experiment_store: ExperimentStore,
        *,
        socket_path: str = "/run/acs-hub/dataflow.sock",
        ingest_socket_path: str = "/run/acs-hub/dataflow-ingest.sock",
        grant_dir: str = "/run/acs-hub/dataflow-grants",
        ring_blocks: int = 256,
        client_timeout: float = 30.0,
        checkpoint_callback=None,
    ):
        self.experiments = experiment_store
        self.socket_path = Path(socket_path)
        self.ingest_socket_path = Path(ingest_socket_path)
        self.grants = GrantStore(grant_dir)
        self.runtime = DataflowRuntime(experiment_store, ring_blocks)
        self.client_timeout = float(client_timeout)
        self.checkpoint_callback = checkpoint_callback
        self._servers = []
        self._threads = []

    @staticmethod
    def _prepare_socket(path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o750)
        try:
            if path.exists() or path.is_socket():
                path.unlink()
        except FileNotFoundError:
            pass

    def start(self) -> None:
        if self._servers:
            return
        for path, handler, mode in (
            (self.socket_path, _ConsumerHandler, 0o666),
            (self.ingest_socket_path, _IngestHandler, 0o600),
        ):
            self._prepare_socket(path)
            server = _ThreadingUnixServer(str(path), handler)
            server.gateway = self
            os.chmod(path, mode)
            thread = threading.Thread(target=server.serve_forever, name="acs-dataflow-" + path.name, daemon=True)
            thread.start()
            self._servers.append(server)
            self._threads.append(thread)

    def stop(self) -> None:
        for server in self._servers:
            server.shutdown()
            server.server_close()
        self._servers = []
        for path in (self.socket_path, self.ingest_socket_path):
            try:
                path.unlink()
            except FileNotFoundError:
                pass

    def issue_grant(self, job_id: str, source: dict, ttl_sec: int = 3600) -> str:
        source = dict(source or {})
        kind = str(source.get("source_type") or "").lower()
        if kind not in {"live", "replay", "synthetic"}:
            raise ValueError("bad_source_type")
        if not source.get("stream_id"):
            raise ValueError("stream_id_required")
        if kind in {"live", "replay"} and not source.get("experiment_id"):
            raise ValueError("experiment_id_required")
        if kind == "replay":
            relative = str(source.get("relative_path") or "")
            self.experiments.class_path(str(source["experiment_id"]), "raw", relative)
        return self.grants.issue(job_id, source, ttl_sec)

    def _send_block(self, writer, block: StreamBlock) -> None:
        header = {"protocol": PROTOCOL, "type": "data", **block.header()}
        write_frame(writer, header, block.payload)

    def serve_source(self, writer, source: dict, start_sequence: int, stop_event: threading.Event | None = None) -> None:
        stop_event = stop_event or threading.Event()
        kind = str(source.get("source_type") or "").lower()
        if kind == "synthetic":
            cfg = dict(source.get("config") or {})
            gen = SyntheticIQ12(
                stream_id=str(source["stream_id"]),
                sample_rate=int(cfg.get("sample_rate") or source.get("sample_rate") or 1_000_000),
                center_hz=int(cfg.get("center_hz") or source.get("center_hz") or 0),
                tone_offset_hz=float(cfg.get("tone_offset_hz", 100_000.0)),
                amplitude=float(cfg.get("amplitude", 0.5)),
                noise=float(cfg.get("noise", 0.0)),
                seed=int(cfg.get("seed", 1)),
                block_samples=int(cfg.get("block_samples", 4096)),
            )
            count = max(1, min(int(cfg.get("blocks", 32)), 100000))
            for block in gen.blocks(count):
                if stop_event.is_set():
                    return
                if block.sequence >= start_sequence:
                    self._send_block(writer, block)
            write_frame(writer, {"protocol": PROTOCOL, "type": "eof"})
            return

        if kind == "replay":
            relative = str(source.get("relative_path") or "")
            path = self.experiments.class_path(str(source["experiment_id"]), "raw", relative)
            replay = ReplayIQ12(
                path=path,
                experiment_id=str(source["experiment_id"]),
                stream_id=str(source["stream_id"]),
                sample_rate=int(source["sample_rate"]),
                center_hz=int(source.get("center_hz") or 0),
                block_samples=int(source.get("block_samples") or 4096),
                speed=float(source.get("speed") or 1.0),
            )
            for block in replay.blocks():
                if stop_event.is_set():
                    return
                if block.sequence >= start_sequence:
                    self._send_block(writer, block)
            write_frame(writer, {"protocol": PROTOCOL, "type": "eof"})
            return

        if kind == "live":
            ring = self.runtime.ring(str(source["stream_id"]))
            sequence = int(start_sequence)
            while not stop_event.is_set():
                try:
                    block = ring.next_block(sequence, timeout=5.0)
                except ReplayRequired as exc:
                    write_frame(writer, {
                        "protocol": PROTOCOL,
                        "type": "error",
                        "error": "replay_required",
                        "sequence": exc.sequence,
                        "oldest_available": exc.oldest_available,
                    })
                    return
                if block is None:
                    write_frame(writer, {"protocol": PROTOCOL, "type": "heartbeat"})
                    continue
                self._send_block(writer, block)
                sequence = block.sequence + 1
            
        raise ValueError("bad_source_type")
