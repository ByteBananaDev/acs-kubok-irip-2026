"""Directional limit evaluation.

::

    MAX active:  + direction blocked,  - direction may remain allowed
    MIN active:  - direction blocked,  + direction may remain allowed

An unknown limit state is never treated as "inactive": with unknown limits
both directions are blocked.  The limit inputs are logical bit indexes of the
drive digital input word, not terminal numbers; hardware limit circuits keep
working independently of this software check.
"""
from __future__ import annotations

from typing import Optional

REASON_MIN = "limit_min_active"
REASON_MAX = "limit_max_active"
REASON_UNKNOWN = "limit_state_unknown"


def direction_blocked(direction: int, min_limit: Optional[bool], max_limit: Optional[bool],
                      limits_known: bool) -> Optional[str]:
    """Reason why motion in ``direction`` (+1/-1) is blocked, or None."""
    if direction == 0:
        return None
    if not limits_known:
        return REASON_UNKNOWN
    if direction > 0:
        if max_limit is None:
            return REASON_UNKNOWN
        return REASON_MAX if max_limit else None
    if min_limit is None:
        return REASON_UNKNOWN
    return REASON_MIN if min_limit else None
