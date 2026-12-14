from __future__ import annotations
import json, subprocess, time
from pathlib import Path
class DockerRuntime:
    def __init__(self,cfg): self.cfg=cfg
    def _status(self,active):
        p=Path(self.cfg.get('status_file','/run/acs-worker/status.json')); p.parent.mkdir(parents=True,exist_ok=True); t=p.with_suffix('.tmp'); t.write_text(json.dumps({'ts':int(time.time()),'active_job':bool(active),'update_safe':not active},separators=(',',':'))); t.replace(p)
    def run(self,image,input_dir,output_dir,work_dir,command=None):
        for p in [output_dir,work_dir]: Path(p).mkdir(parents=True,exist_ok=True)
        cmd=[self.cfg.get('docker_binary','docker'),'run','--rm','--network','none','--read-only','--cap-drop=ALL','--security-opt','no-new-privileges','-v',f'{Path(input_dir).resolve()}:/input:ro','-v',f'{Path(output_dir).resolve()}:/output:rw','-v',f'{Path(work_dir).resolve()}:/work:rw','--tmpfs','/tmp:rw,nosuid,nodev,noexec,size=256m',image]
        if command: cmd += command
        self._status(True)
        try:return subprocess.run(cmd,check=False).returncode
        finally:self._status(False)
