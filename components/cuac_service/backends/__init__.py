"""Serial link backends: real tty, simulator and capture replay."""
from .base import LinkError, SerialLink  # noqa: F401


def create_link(cfg, journal=None):
    """Build the serial link selected by ``serial.backend``."""
    backend = cfg.serial.backend
    if backend == "simulator":
        from .simulator import SimulatorLink
        return SimulatorLink.from_config(cfg)
    if backend == "replay":
        from .replay import ReplayLink
        return ReplayLink.from_config(cfg)
    if backend == "real":
        from .real_serial import RealSerialLink
        return RealSerialLink.from_config(cfg)
    raise ValueError("unknown serial backend: %r" % (backend,))
