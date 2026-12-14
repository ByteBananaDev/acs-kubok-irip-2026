"""Run a tool shipped in the kit against the installed release.

    python3 run_tool.py <tool> [arguments]      e.g.  run_tool.py check_capture --capture ...

The installed release may predate the tool, so the kit carries its own copy
(<tool>.py next to this file) and loads it as part of the installed package.
"""
import importlib.util
import os
import sys

import cuac_service.tools  # noqa: F401  (the installed release, from PYTHONPATH)

here = os.path.dirname(os.path.abspath(__file__))
name = sys.argv.pop(1)
spec = importlib.util.spec_from_file_location("cuac_service.tools." + name, os.path.join(here, name + ".py"))
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)
sys.exit(module.main())
