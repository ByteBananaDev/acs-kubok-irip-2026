#!/usr/bin/env python3
import argparse, json, signal, time
from pathlib import Path
from .datasets import DatasetStore
from .mover import EmbeddedMover
from .sync import SyncClient
from .experiments import ExperimentStore

RUN=True
def stop(*_):
 global RUN; RUN=False

def self_test():
 from .iq12 import pack_pair,unpack_pair
 for x in [(-2048,-2048),(-1,0),(0,1),(2047,2047)]:
  if unpack_pair(pack_pair(*x))!=x:return 2
 return 0

def status_write(path,**kw):
 p=Path(path); p.parent.mkdir(parents=True,exist_ok=True); tmp=p.with_suffix('.tmp'); tmp.write_text(json.dumps({'ts':int(time.time()),**kw},separators=(',',':'))); tmp.replace(p)

def main():
 a=argparse.ArgumentParser(); a.add_argument('--config'); a.add_argument('--self-test',action='store_true'); a.add_argument('--sync-all-now',action='store_true'); a.add_argument('--gc',action='store_true'); a.add_argument('--prepare-experiment'); a.add_argument('--seal-experiment'); x=a.parse_args()
 if x.self_test: raise SystemExit(self_test())
 if not x.config:a.error('--config required')
 cfg=json.loads(Path(x.config).read_text()); store=DatasetStore(cfg); mover=EmbeddedMover(cfg['mover']); sync=SyncClient(cfg,store)
 exp_store=ExperimentStore(cfg.get('experiment_root','/data/acs-archive/experiments'),cfg.get('experiment_meta_root','/var/lib/acs-hub/experiment-meta'))
 if x.prepare_experiment:
  print(json.dumps(exp_store.create(x.prepare_experiment),indent=2)); return
 if x.seal_experiment:
  print(json.dumps(exp_store.build_manifest(x.seal_experiment),indent=2)); return
 if x.sync_all_now:
  store.queue_all(); result=sync.sync_all(force=True)
  if not store.pending(): store.set_checkpoint()
  print(json.dumps(result,indent=2)); return
 if x.gc: print(json.dumps({'deleted':store.gc(sync.remote_verified)},indent=2)); return
 signal.signal(signal.SIGTERM,stop); signal.signal(signal.SIGINT,stop)
 status=cfg.get('status_file','/run/acs-hub/status.json'); last_bg=0
 while RUN:
  storage=store.storage_status()
  # Core app integrations set these flags when recording/packing/mover-critical work is active.
  status_write(status,recording=False,packing=False,critical_mover_action=False,update_safe=True,mover=mover.telemetry(),storage=storage)
  if time.time()-last_bg>60:
   try:
    # Scheduled policy remains authoritative in normal operation. When free space
    # approaches the protected reserve, queue already-finalized datasets early
    # so they can leave the HUB sooner. This does NOT shorten the 48h verified
    # retention and does not delete unsynchronised data.
    if store.sync_pressure(): store.queue_all()
    elif store.schedule_due(cfg.get('sync_policy','daily')): store.begin_sync_cycle()
    sync.sync_all(force=False); store.gc(sync.remote_verified)
   except Exception: pass
   last_bg=time.time()
  time.sleep(1)
 status_write(status,stopped=True,update_safe=True,storage=store.storage_status())
if __name__=='__main__':main()
