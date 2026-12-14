#!/usr/bin/env python3
from __future__ import annotations
import argparse,hashlib,json,os,secrets,shutil,time
from pathlib import Path

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--config',default='/etc/acs-vps/fleet.json')
    ap.add_argument('--node-id',required=True)
    ap.add_argument('--kind',required=True,choices=['hub','worker','space-relay','space-compute','gateway','server-node'])
    ap.add_argument('--out',required=True)
    ap.add_argument('--public-url',default='https://radio.rtymirea.ru')
    ap.add_argument('--wg-url',default='http://10.70.0.2:39999',help='VPS over WireGuard (server-node: tried first)')
    ap.add_argument('--channel',default=None,help='update channel for the node (server-node default: last-test)')
    args=ap.parse_args()

    cfgp=Path(args.config); out=Path(args.out)
    cfg=json.loads(cfgp.read_text())
    if args.node_id in cfg.get('token_fingerprints',{}):
        raise SystemExit('node_id already registered; refusing to rotate implicitly')
    if args.kind=='server-node':
        root=Path(cfg['node_control_root']) if cfg.get('node_control_root') else Path(cfg['state_db']).parent/'node-control'
        if (root/'auth'/(args.node_id+'.json')).exists():
            raise SystemExit('node_id already has a node key in '+str(root/'auth')+'; refusing to rotate implicitly')
    token=secrets.token_urlsafe(48)
    fp=hashlib.sha256(token.encode()).hexdigest()
    stamp=time.strftime('%Y%m%d-%H%M%S')
    shutil.copy2(cfgp,cfgp.with_name(cfgp.name+'.pre-register-'+stamp))
    cfg.setdefault('token_fingerprints',{})[args.node_id]=fp
    allowed=cfg.setdefault('allowed_components',[])
    component=args.kind
    if component not in allowed:allowed.append(component)
    tmp=cfgp.with_name(cfgp.name+'.tmp-'+str(os.getpid()))
    tmp.write_text(json.dumps(cfg,indent=2)+'\n')
    os.replace(tmp,cfgp)

    if args.kind=='server-node':
        # B413: the VPS over WireGuard (the ACS app, node key from node-control/auth: no restart) first,
        # the public fleet service second (static fingerprint above, after "systemctl restart acs-fleet-update").
        auth=root/'auth'; auth.mkdir(parents=True,exist_ok=True)
        af=auth/(args.node_id+'.json')
        fd=os.open(af,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o640)
        with os.fdopen(fd,'w') as f:f.write(json.dumps({'node_id':args.node_id,'token_sha256':fp,'issued_at':int(time.time()),'source':'fleet_register_node'})+'\n')
        try: shutil.chown(af,group=auth.stat().st_gid)
        except Exception: pass
        client={'node_id':args.node_id,'node_token':token,
                'base_urls':[args.wg_url.rstrip('/')+'/internal/fleet/v1',args.public_url.rstrip('/')+'/internal/fleet/v1'],
                'channel':args.channel or 'last-test','check_seconds':300,'keep_releases':3}
    elif args.kind=='space-compute':
        client={'base_url':args.public_url.rstrip('/')+'/internal/fleet/v1','node_id':args.node_id,'node_token':token,
                'channel':'stable','check_seconds':300,'auto_update':True,'keep_releases':3}
    elif args.kind in ('space-relay','gateway'):
        client={'node_id':args.node_id,'vps_url':('http://10.70.0.2:39999' if args.kind=='gateway' else args.public_url.rstrip('/')),'node_token':token,
                'update_channel':'stable','auto_update_enabled':True,'update_check_seconds':300}
    else:
        client={'node_id':args.node_id,'vps_url':args.public_url.rstrip('/'),'node_token':token,
                'update_channel':'stable','auto_update_enabled':True,'update_check_seconds':300}
    out.parent.mkdir(parents=True,exist_ok=True)
    fd=os.open(out,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
    with os.fdopen(fd,'w') as f:f.write(json.dumps(client,indent=2)+'\n')
    print('FLEET_NODE_REGISTERED='+args.node_id)
    print('CLIENT_FILE='+str(out))
    print('TOKEN_NOT_PRINTED=1')

if __name__=='__main__':main()
