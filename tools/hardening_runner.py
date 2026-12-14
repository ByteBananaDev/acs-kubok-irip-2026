#!/usr/bin/env python3
from __future__ import annotations
import argparse, json, os, sys, time
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
SDK_SRC=ROOT/'python_sdk'/'src'
for candidate in (ROOT,SDK_SRC):
    if candidate.is_dir() and str(candidate) not in sys.path: sys.path.insert(0,str(candidate))
from acs_sdk import HARDENING_PROTOCOL, HardeningEvaluator, HardeningPolicy, save_hardening_report


def local_inputs():
    topology={"protocol":"ACS-MULTIHOST-1.0","nodes":[
        {"node_id":"multihost-vps","role":"vps","host":"127.0.0.1","port":39081,"tls":False},
        {"node_id":"multihost-hub-01","role":"hub","host":"127.0.0.1","port":39082,"tls":False},
        {"node_id":"multihost-hub-02","role":"hub","host":"127.0.0.1","port":39083,"tls":False},]}
    policy=HardeningPolicy.from_mapping({"protocol":HARDENING_PROTOCOL,"require_tls":False,
        "private_network_only":True,"minimum_secret_length":32,
        "allowed_nodes":{"multihost-vps":"vps","multihost-hub-01":"hub","multihost-hub-02":"hub"}})
    env=dict(os.environ);env.setdefault("ACS_MULTIHOST_SECRET","local-hardening-selftest-"+"x"*32)
    env.setdefault("ACS_MULTIHOST_NODE_ID","multihost-vps");env.setdefault("ACS_MULTIHOST_ROLE","vps");env.setdefault("ACS_MULTIHOST_BIND","127.0.0.1")
    return policy,topology,env


def main():
    p=argparse.ArgumentParser(description="ACS HARDENING1 readiness evaluator")
    p.add_argument('--mode',choices=('local','remote'),default='local')
    p.add_argument('--policy',default='data/multihost/hardening-policy.json')
    p.add_argument('--topology',default='data/multihost/topology.json')
    p.add_argument('--output',default='')
    p.add_argument('--json',action='store_true')
    a=p.parse_args()
    if a.mode=='local': policy,topology,env=local_inputs()
    else:
        policy_path=Path(a.policy); topology_path=Path(a.topology)
        if not policy_path.is_absolute(): policy_path=ROOT/policy_path
        if not topology_path.is_absolute(): topology_path=ROOT/topology_path
        policy=HardeningPolicy.load(policy_path)
        topology=json.loads(topology_path.read_text(encoding='utf-8'))
        env=dict(os.environ)
    report=HardeningEvaluator(policy,topology,environ=env,mode=('local_selftest' if a.mode=='local' else 'remote_preflight')).run()
    out=Path(a.output) if a.output else ROOT/'data'/'hardening-reports'/f'hardening-{int(time.time())}.json'
    if not out.is_absolute(): out=ROOT/out
    save_hardening_report(report,out)
    payload=report.to_dict();payload['output']=str(out)
    print(json.dumps(payload,ensure_ascii=False) if a.json else json.dumps(payload,ensure_ascii=False,indent=2))
    raise SystemExit(0 if report.ready else 2)
if __name__=='__main__':main()
