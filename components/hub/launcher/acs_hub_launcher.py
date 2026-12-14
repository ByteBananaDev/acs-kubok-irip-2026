#!/usr/bin/env python3
import json, os, subprocess, sys, time, urllib.parse
from pathlib import Path
sys.path.insert(0,'/opt/acs-hub/launcher/shared')
from acs_update_client import update_once, report_node, atomic_symlink

LAUNCHER_VERSION='1.1.1-releasefix1'
COMPONENT='hub'
PLATFORM='linux-x86_64'
CFG=Path('/etc/acs-hub/hub.json')
CURRENT=Path('/opt/acs-hub/current')
RELEASES='/opt/acs-hub/releases'
PREVIOUS='/opt/acs-hub/previous'

def version(p):
 try:return json.loads((p/'VERSION.json').read_text())['version']
 except:return '0.0.0'

def safe(cfg):
 try:
  s=json.loads(Path(cfg.get('status_file','/run/acs-hub/status.json')).read_text())
  age=time.time()-float(s.get('ts') or 0)
  return 0<=age<=15 and s.get('update_safe') is True and not any(bool(s.get(k)) for k in ('recording','packing','critical_mover_action','axis_session_active'))
 except:return False

def auto_enabled(cfg):
 return cfg.get('auto_update_enabled',True) is not False

def base_url(cfg):
 raw=str(cfg['vps_url']).strip()
 p=urllib.parse.urlsplit(raw)
 scheme={'ws':'http','wss':'https'}.get(p.scheme,p.scheme)
 if scheme not in ('http','https') or not p.netloc: raise RuntimeError('invalid_vps_url')
 return urllib.parse.urlunsplit((scheme,p.netloc,'/internal/fleet/v1','',''))

def extra(cfg,interval,is_safe,last_error=None):
 out={
  'launcher_version':LAUNCHER_VERSION,
  'auto_update_enabled':auto_enabled(cfg),
  'update_channel':cfg.get('update_channel','stable'),
  'platform':PLATFORM,
  'check_interval_sec':interval,
  'update_safe':bool(is_safe),
 }
 if last_error: out['last_error']=str(last_error)[:1000]
 return out

def report(cfg,interval,status,is_safe,last_error=None,version_override=None):
 try:
  current_version=version_override or (version(CURRENT.resolve()) if CURRENT.exists() else '0.0.0')
  report_node(base_url(cfg),cfg['node_token'],cfg.get('node_id','unknown'),COMPONENT,current_version,status,extra(cfg,interval,is_safe,last_error))
 except Exception as e:
  print('fleet report:',e,file=sys.stderr)

def check(cfg,interval,is_safe):
 old=version(CURRENT.resolve()) if CURRENT.exists() else '0.0.0'
 r=update_once(
  component=COMPONENT,current_version=old,base_url=base_url(cfg),token=cfg['node_token'],
  releases_dir=RELEASES,current_link=CURRENT,previous_link=PREVIOUS,
  health_command='PYTHONPATH=. python3 -m acs_hub.main --self-test',
  channel=cfg.get('update_channel','stable'),platform=PLATFORM,
  activation_guard=lambda: safe(cfg))
 if r.get('status')!='updated':
  report(cfg,interval,r.get('status','unknown'),is_safe,version_override=r.get('version',old))
 return r

def startup_ready(p,cfg,started_at,timeout=20):
 status_path=Path(cfg.get('status_file','/run/acs-hub/status.json'))
 deadline=time.time()+timeout
 while time.time()<deadline:
  if p.poll() is not None:return False
  try:
   s=json.loads(status_path.read_text())
   if int(s.get('ts') or 0)>=started_at and 'update_safe' in s:return True
  except Exception:pass
  time.sleep(.5)
 return False

def main():
 cfg=json.loads(CFG.read_text())
 interval=max(60,int(cfg.get('update_check_seconds',300)))
 pending=None
 while True:
  target=CURRENT.resolve(); started_at=int(time.time())
  p=subprocess.Popen([sys.executable,'-m','acs_hub.main','--config',str(CFG)],cwd=target,env={**os.environ,'PYTHONPATH':str(target)})
  if pending:
   if startup_ready(p,cfg,started_at):
    report(cfg,interval,'updated',True,version_override=version(target))
    pending=None
   else:
    failed=version(target); previous=Path(pending['previous'])
    if p.poll() is None:
     p.terminate()
     try:p.wait(timeout=15)
     except:p.kill()
    atomic_symlink(CURRENT,previous)
    report(cfg,interval,'rollback',True,'post_cutover_health_failed',version_override=version(previous))
    print(f'rollback: {failed} -> {version(previous)}',file=sys.stderr)
    pending=None
    time.sleep(2)
    continue
  next_check=time.time()+5
  while p.poll() is None:
   if time.time()>=next_check:
    next_check=time.time()+interval
    is_safe=safe(cfg)
    if not auto_enabled(cfg):
     report(cfg,interval,'disabled',is_safe)
    elif not is_safe:
     report(cfg,interval,'waiting_idle',False)
    else:
     try:
      r=check(cfg,interval,True)
      if r.get('status')=='updated':
       pending={'previous':r.get('previous'),'version':r.get('version')}
       p.terminate(); p.wait(timeout=30); break
     except Exception as e:
      print('update:',e,file=sys.stderr)
      report(cfg,interval,'error',True,e)
   time.sleep(2)
  if p.poll() is None:
   p.terminate()
   try:p.wait(timeout=15)
   except:p.kill()
  time.sleep(2)

if __name__=='__main__':main()
