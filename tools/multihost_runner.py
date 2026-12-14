#!/usr/bin/env python3
from __future__ import annotations
import argparse, json, os, secrets, sys, time
from pathlib import Path
_ROOT = Path(__file__).resolve().parents[1]
for _candidate in (_ROOT, _ROOT / 'python_sdk' / 'src'):
    if _candidate.exists():
        sys.path.insert(0, str(_candidate))
from acs_sdk import MultiHostLocalLab, MultiHostTestSuite, save_multihost_report


def main() -> None:
    p = argparse.ArgumentParser(description='ACS MULTIHOST1 test coordinator')
    p.add_argument('--mode', choices=('local','remote'), default='local')
    p.add_argument('--topology', default='data/multihost/topology.json')
    p.add_argument('--clock-skew-limit-ms', type=int, default=5000)
    p.add_argument('--latency-warning-ms', type=float, default=500.0)
    p.add_argument('--scenario', action='append', default=[])
    p.add_argument('--output', default='')
    p.add_argument('--json', action='store_true')
    a = p.parse_args()
    if a.mode == 'local':
        with MultiHostLocalLab() as lab:
            suite = MultiHostTestSuite(lab.nodes, lab.secret, mode='local_multihost_selftest',
                                      clock_skew_limit_ms=a.clock_skew_limit_ms,
                                      latency_warning_ms=a.latency_warning_ms)
            report = suite.run(a.scenario or None)
    else:
        secret = os.environ.get('ACS_MULTIHOST_SECRET','')
        if len(secret) < 16:
            raise SystemExit('ACS_MULTIHOST_SECRET must contain at least 16 characters')
        topology = MultiHostTestSuite.load_topology(a.topology)
        suite = MultiHostTestSuite.from_topology(topology, secret,
                                                clock_skew_limit_ms=a.clock_skew_limit_ms,
                                                latency_warning_ms=a.latency_warning_ms)
        report = suite.run(a.scenario or None)
    out = Path(a.output) if a.output else Path('data/multihost-tests') / f'multihost-{int(time.time())}.json'
    save_multihost_report(report, out)
    payload = report.to_dict()
    print(json.dumps(payload, ensure_ascii=False) if a.json else json.dumps(payload, ensure_ascii=False, indent=2))
    raise SystemExit(0 if report.ok else 1)

if __name__ == '__main__':
    main()
