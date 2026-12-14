"""acs-cuac-service: drop-in replacement for the legacy CUAC low-level controller.

The service keeps the legacy little-endian TCP contract on :8888 that ACS B121
(``Pun9TcpProtocol``) already speaks, and owns the USS master role towards the
Siemens G120 drives.  Real drive writes are disabled by default; see
``docs/CUAC_COMMISSIONING.md``.

Only the Python standard library is used on purpose: the legacy controller host
is a minimal system and must not need a package index to run this service.
"""

SERVICE_NAME = "acs-cuac-service"
SERVICE_VERSION = "0.5.0"
SERVICE_BUILD = 123
SERVICE_CODE = "WEBCONTROL1"
#: Version of the legacy wire contract this service implements.
LEGACY_PROTOCOL_VERSION = "acs-cuac-wire-contract-v1"
#: Version of the local diagnostics API schema.
DIAGNOSTICS_SCHEMA = "acs-cuac-diagnostics-v1"

__all__ = [
    "SERVICE_NAME",
    "SERVICE_VERSION",
    "SERVICE_BUILD",
    "SERVICE_CODE",
    "LEGACY_PROTOCOL_VERSION",
    "DIAGNOSTICS_SCHEMA",
]
