#!/usr/bin/env python3
import argparse, json, signal, time
from pathlib import Path
from .runtime import DockerRuntime
RUN=True
def stop(*_):
 global RUN; RUN=False

def main():
 a=argparse.ArgumentParser(); a.add_argument('--config'); a.add_argument('--self-test',action='store_true'); x=a.parse_args()
 if x.self_test: raise SystemExit(0)
 if not x.config:a.error('--config required')
 cfg=json.loads(Path(x.config).read_text()); DockerRuntime(cfg); status=Path(cfg.get('status_file','/run/acs-worker/status.json')); status.parent.mkdir(parents=True,exist_ok=True)
 signal.signal(signal.SIGTERM,stop); signal.signal(signal.SIGINT,stop)
 while RUN:
  tmp=status.with_suffix('.tmp'); tmp.write_text(json.dumps({'ts':int(time.time()),'active_job':False,'update_safe':True},separators=(',',':'))); tmp.replace(status); time.sleep(1)
if __name__=='__main__':main()
