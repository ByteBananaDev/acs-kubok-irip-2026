"""Real serial line (termios, standard library only).

Opening this link makes the process the USS master of the drive bus.  Two
masters on one bus are not allowed, so the link

* refuses to open while a legacy ``cuac`` process is running on this host;
* takes an advisory lock file, so a second instance of this service cannot
  open the same line;
* asks the kernel for exclusive tty access (``TIOCEXCL``).

Opening the line does not by itself enable motion.  What may be transmitted is
decided by the transmit guard in the USS master (idle telegram only, unless an
axis was explicitly armed).
"""
from __future__ import annotations

import errno
import os
import select
import time
from typing import Any, Dict, List, Optional

from .base import LinkError, SerialLink

try:  # POSIX only; the simulator and replay backends work everywhere.
    import fcntl
    import termios
except ImportError:  # pragma: no cover - non-POSIX hosts
    fcntl = None
    termios = None

LEGACY_PROCESS_NAMES = ("cuac",)


def find_legacy_cuac_processes(proc_root: str = "/proc", names=LEGACY_PROCESS_NAMES) -> List[Dict[str, Any]]:
    """Processes that look like the legacy controller (by executable name)."""
    found: List[Dict[str, Any]] = []
    try:
        entries = os.listdir(proc_root)
    except OSError:
        return found
    own = os.getpid()
    for entry in entries:
        if not entry.isdigit() or int(entry) == own:
            continue
        base = os.path.join(proc_root, entry)
        name = ""
        try:
            with open(os.path.join(base, "comm"), "r") as handle:
                name = handle.read().strip()
        except OSError:
            continue
        exe = ""
        try:
            exe = os.readlink(os.path.join(base, "exe"))
        except OSError:
            pass
        if name in names or os.path.basename(exe) in names:
            found.append({"pid": int(entry), "comm": name, "exe": exe})
    return found


def processes_holding(device: str, proc_root: str = "/proc") -> List[int]:
    """PIDs (other than ours) that have ``device`` open."""
    holders: List[int] = []
    try:
        target = os.path.realpath(device)
        entries = os.listdir(proc_root)
    except OSError:
        return holders
    own = os.getpid()
    for entry in entries:
        if not entry.isdigit() or int(entry) == own:
            continue
        fd_dir = os.path.join(proc_root, entry, "fd")
        try:
            fds = os.listdir(fd_dir)
        except OSError:
            continue
        for fd in fds:
            try:
                if os.path.realpath(os.readlink(os.path.join(fd_dir, fd))) == target:
                    holders.append(int(entry))
                    break
            except OSError:
                continue
    return holders


def compute_line_attributes(attrs: List[Any], baud: int, data_bits: int, parity: str,
                            stop_bits: int) -> List[Any]:
    """termios attributes for a raw, 8-bit clean line without flow control.

    Pure function (no device access) so that the exact line settings - above
    all 38400 baud, 8 data bits, even parity, 1 stop bit - can be verified
    without a UART.
    """
    speed = getattr(termios, "B%d" % int(baud), None)
    if speed is None:
        raise LinkError("unsupported baud rate %d" % baud)
    iflag, oflag, cflag, lflag, _ispeed, _ospeed, cc = list(attrs)
    cc = list(cc)
    # No translation, no echo, no signals, no software flow control.
    iflag &= ~(termios.IGNBRK | termios.BRKINT | termios.PARMRK | termios.ISTRIP | termios.INLCR
               | termios.IGNCR | termios.ICRNL | termios.IXON | termios.IXOFF | termios.IXANY
               | termios.INPCK)
    oflag &= ~termios.OPOST
    lflag &= ~(termios.ECHO | termios.ECHONL | termios.ICANON | termios.ISIG | termios.IEXTEN)
    cflag &= ~(termios.CSIZE | termios.PARENB | termios.PARODD | termios.CSTOPB)
    if hasattr(termios, "CRTSCTS"):
        cflag &= ~termios.CRTSCTS
    cflag |= termios.CS8 if int(data_bits) == 8 else termios.CS7
    if parity == "even":
        cflag |= termios.PARENB
        iflag |= termios.INPCK
    elif parity == "odd":
        cflag |= termios.PARENB | termios.PARODD
        iflag |= termios.INPCK
    elif parity != "none":
        raise LinkError("unsupported parity %r" % (parity,))
    if int(stop_bits) == 2:
        cflag |= termios.CSTOPB
    cflag |= termios.CREAD | termios.CLOCAL
    cc[termios.VMIN] = 0
    cc[termios.VTIME] = 0
    return [iflag, oflag, cflag, lflag, speed, speed, cc]


class RealSerialLink(SerialLink):
    name = "real"
    is_real = True

    def __init__(self, device: str, baud: int = 38400, data_bits: int = 8, parity: str = "even",
                 stop_bits: int = 1, exclusive: bool = True, lock_file: Optional[str] = None,
                 refuse_if_legacy_running: bool = True, proc_root: str = "/proc"):
        self.device = device
        self.baud = int(baud)
        self.data_bits = int(data_bits)
        self.parity = parity
        self.stop_bits = int(stop_bits)
        self.exclusive = bool(exclusive)
        self.lock_file = lock_file
        self.refuse_if_legacy_running = bool(refuse_if_legacy_running)
        self.proc_root = proc_root
        self._fd: Optional[int] = None
        self._lock_fd: Optional[int] = None
        self.bytes_tx = 0
        self.bytes_rx = 0
        self.opened_at: Optional[float] = None

    @classmethod
    def from_config(cls, cfg) -> "RealSerialLink":
        serial = cfg.serial
        return cls(serial.device, serial.baud, serial.data_bits, serial.parity, serial.stop_bits,
                   serial.exclusive, serial.lock_file if serial.exclusive else None,
                   cfg.service.refuse_if_legacy_cuac_running)

    # -- open / close -----------------------------------------------------
    def _take_lock(self) -> None:
        if not self.lock_file or fcntl is None:
            return
        try:
            directory = os.path.dirname(self.lock_file)
            if directory:
                os.makedirs(directory, exist_ok=True)
            fd = os.open(self.lock_file, os.O_RDWR | os.O_CREAT, 0o644)
        except OSError as exc:
            raise LinkError("cannot create lock file %s: %s" % (self.lock_file, exc))
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(fd)
            raise LinkError("another USS master holds %s - two masters on one bus are not allowed"
                            % self.lock_file)
        try:
            os.ftruncate(fd, 0)
            os.write(fd, ("%d\n" % os.getpid()).encode("ascii"))
        except OSError:
            pass
        self._lock_fd = fd

    def _release_lock(self) -> None:
        if self._lock_fd is not None:
            try:
                if fcntl is not None:
                    fcntl.flock(self._lock_fd, fcntl.LOCK_UN)
                os.close(self._lock_fd)
            except OSError:
                pass
            self._lock_fd = None

    def open(self) -> None:
        if termios is None:
            raise LinkError("the real serial backend needs a POSIX host")
        if self._fd is not None:
            return
        if self.refuse_if_legacy_running:
            legacy = find_legacy_cuac_processes(self.proc_root)
            if legacy:
                raise LinkError("legacy cuac is running (pid %s) - stop it first; two USS masters "
                                "on one bus are not allowed" % ",".join(str(p["pid"]) for p in legacy))
        self._take_lock()
        try:
            fd = os.open(self.device, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        except OSError as exc:
            self._release_lock()
            raise LinkError("cannot open %s: %s" % (self.device, exc))
        try:
            self._configure(fd)
            if self.exclusive and hasattr(termios, "TIOCEXCL"):
                fcntl.ioctl(fd, termios.TIOCEXCL)
            termios.tcflush(fd, termios.TCIOFLUSH)
        except (OSError, termios.error) as exc:
            os.close(fd)
            self._release_lock()
            raise LinkError("cannot configure %s: %s" % (self.device, exc))
        self._fd = fd
        self.opened_at = time.time()

    def _configure(self, fd: int) -> None:
        attrs = compute_line_attributes(termios.tcgetattr(fd), self.baud, self.data_bits,
                                        self.parity, self.stop_bits)
        termios.tcsetattr(fd, termios.TCSANOW, attrs)

    def close(self) -> None:
        fd, self._fd = self._fd, None
        if fd is not None:
            try:
                if termios is not None and hasattr(termios, "TIOCNXCL"):
                    fcntl.ioctl(fd, termios.TIOCNXCL)
            except OSError:
                pass
            try:
                os.close(fd)
            except OSError:
                pass
        self._release_lock()

    @property
    def is_open(self) -> bool:
        return self._fd is not None

    # -- I/O --------------------------------------------------------------
    def write(self, data: bytes) -> None:
        if self._fd is None:
            raise LinkError("serial line is not open")
        view = memoryview(bytes(data))
        deadline = time.monotonic() + 1.0
        try:
            while view:
                try:
                    written = os.write(self._fd, view)
                except OSError as exc:
                    if exc.errno not in (errno.EAGAIN, errno.EINTR):
                        raise
                    written = 0
                view = view[written:]
                if view:
                    if time.monotonic() > deadline:
                        raise LinkError("serial write timed out")
                    select.select([], [self._fd], [], 0.05)
            termios.tcdrain(self._fd)
        except (OSError, termios.error) as exc:
            raise LinkError("serial write failed: %s" % exc)
        self.bytes_tx += len(data)

    def read(self, max_bytes: int, timeout_s: float) -> bytes:
        if self._fd is None:
            raise LinkError("serial line is not open")
        try:
            ready, _, _ = select.select([self._fd], [], [], max(0.0, timeout_s))
            if not ready:
                return b""
            data = os.read(self._fd, max_bytes)
        except OSError as exc:
            if exc.errno in (errno.EAGAIN, errno.EINTR):
                return b""
            raise LinkError("serial read failed: %s" % exc)
        if not data:
            # A readable tty that returns nothing has gone away.
            raise LinkError("serial device returned end of file")
        self.bytes_rx += len(data)
        return data

    def flush_input(self) -> bytes:
        if self._fd is None:
            raise LinkError("serial line is not open")
        stale = bytearray()
        try:
            while True:
                ready, _, _ = select.select([self._fd], [], [], 0)
                if not ready:
                    break
                chunk = os.read(self._fd, 4096)
                if not chunk:
                    break
                stale.extend(chunk)
                if len(stale) > 65536:
                    termios.tcflush(self._fd, termios.TCIFLUSH)
                    break
        except OSError as exc:
            if exc.errno not in (errno.EAGAIN, errno.EINTR):
                raise LinkError("serial flush failed: %s" % exc)
        return bytes(stale)

    def describe(self) -> Dict[str, Any]:
        data = super().describe()
        data.update({
            "device": self.device, "baud": self.baud, "data_bits": self.data_bits,
            "parity": self.parity, "stop_bits": self.stop_bits, "flow_control": "none",
            "exclusive": self.exclusive, "lock_file": self.lock_file,
            "bytes_tx": self.bytes_tx, "bytes_rx": self.bytes_rx, "opened_at": self.opened_at,
        })
        return data
