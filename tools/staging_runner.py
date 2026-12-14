#!/usr/bin/env python3
from __future__ import annotations
import argparse,json,time
from pathlib import Path
from acs_sdk import StagingTestSuite,save_staging_report

def main():
 p=argparse.ArgumentParser();p.add_argument('--latency-ms',type=int,default=25);p.add_argument('--jitter-ms',type=int,default=5);p.add_argument('--concurrent',type=int,default=16);p.add_argument('--scenario',action='append',default=[]);p.add_argument('--output',default='')
 a=p.parse_args()
 with StagingTestSuite(latency_ms=a.latency_ms,jitter_ms=a.jitter_ms,concurrent_requests=a.concurrent) as suite:report=suite.run(a.scenario or None)
 out=Path(a.output) if a.output else Path('data/staging-tests')/f"staging-{int(time.time())}.json"
 save_staging_report(report,out);print(json.dumps(report.to_dict(),ensure_ascii=False));raise SystemExit(0 if report.ok else 1)
if __name__=='__main__':main()
