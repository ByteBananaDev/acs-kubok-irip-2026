#!/usr/bin/env python3
from pathlib import Path
import sys
_ROOT = Path(__file__).resolve().parents[1]
for _candidate in (_ROOT, _ROOT / 'python_sdk' / 'src'):
    if _candidate.exists():
        sys.path.insert(0, str(_candidate))
from acs_sdk.multihost_agent import main
if __name__ == '__main__':
    main()
