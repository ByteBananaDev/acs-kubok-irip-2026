"""Front-panel (AGAVA) compatibility layer.

The panel is a telemetry consumer of this service, not a hop on the remote
motion path.  Everything panel-specific is kept in this package so that adding
real panel protocol support later touches neither USS, motion, safety nor the
ACS integration.
"""
from .adapter import FrontPanelAdapter  # noqa: F401
