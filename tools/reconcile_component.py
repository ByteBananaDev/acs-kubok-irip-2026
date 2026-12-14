#!/usr/bin/env python3
from __future__ import annotations
import argparse, json, re, subprocess, tempfile
from pathlib import Path


def git_bytes(repo: Path, ref: str, path: str):
    p=subprocess.run(['git','-C',str(repo),'show',f'{ref}:{path}'],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
    return p.stdout if p.returncode==0 else None


def changed(repo: Path, base: str, head: str, prefix: str):
    cmd=['git','-C',str(repo),'diff','--name-status','--no-renames',base,head,'--']
    if prefix: cmd.append(prefix)
    p=subprocess.run(cmd,check=True,text=True,stdout=subprocess.PIPE)
    return [tuple(line.split('\t',1)) for line in p.stdout.splitlines() if line.strip()]


def is_text(data: bytes|None): return data is not None and b'\0' not in data


def merge_text(stable: bytes, base: bytes, research: bytes):
    with tempfile.TemporaryDirectory() as td:
        td=Path(td); a,b,c=td/'stable',td/'base',td/'research'
        a.write_bytes(stable); b.write_bytes(base); c.write_bytes(research)
        p=subprocess.run(['git','merge-file','-p',str(a),str(b),str(c)],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        return p.returncode,p.stdout,p.stderr.decode('utf-8','replace')


def conflict_preview(data: bytes):
    lines=data.decode('utf-8','replace').splitlines(); out=[]
    for i,line in enumerate(lines):
        if line.startswith('<<<<<<<'):
            a=max(0,i-8); b=min(len(lines),i+65)
            out.append('\n'.join(f'{n+1:05d}: {lines[n]}' for n in range(a,b)))
    return '\n\n'.join(out)[:24000]


def command_list(value): return [x.strip() for x in str(value or '').split('&&') if x.strip()]


def resolve_package_json(stable: bytes, base: bytes, research: bytes):
    s=json.loads(stable); b=json.loads(base); r=json.loads(research)
    ss=s.setdefault('scripts',{}); bs=b.get('scripts',{}); rs=r.get('scripts',{})
    stable_test=command_list(ss.get('test')); base_test=command_list(bs.get('test')); research_test=command_list(rs.get('test'))
    for x in [x for x in research_test if x not in base_test]:
        if x not in stable_test: stable_test.append(x)
    ss['test']=' && '.join(stable_test)
    for key,value in rs.items():
        if key!='test' and key not in bs and key not in ss: ss[key]=value
    return (json.dumps(s,indent=2,ensure_ascii=False)+'\n').encode()


def resolve_readme(stable: bytes, research: bytes):
    s=stable.decode('utf-8'); r=research.decode('utf-8'); marker='## Research Runtime'
    if marker not in r: return stable
    section=marker+r.split(marker,1)[1]
    if marker in s: s=s.split(marker,1)[0].rstrip()
    return (s.rstrip()+'\n\n'+section.strip()+'\n').encode()


def conflict_blocks(text: str): return re.compile(r'<<<<<<<[^\n]*\n(.*?)=======\n(.*?)>>>>>>>[^\n]*\n?',re.S)


def stable_sandbox_version(stable_text: str):
    m=re.search(r"server_version='ACS-Sandboxd/([^']+)'",stable_text)
    return m.group(1) if m else '1.7.8.0'


def resolve_sandbox(merged: bytes, stable: bytes):
    text=merged.decode('utf-8'); ver=stable_sandbox_version(stable.decode('utf-8'))
    def pick(m):
        research=m.group(2)
        research=re.sub(r"'version':'[^']+'",f"'version':'{ver}'",research)
        research=re.sub(r"ACS sandboxd [0-9.]+",f"ACS sandboxd {ver}",research)
        return research
    return conflict_blocks(text).sub(pick,text).encode()


def resolve_worker(merged: bytes):
    text=merged.decode('utf-8')
    def pick(m):
        stable,research=m.group(1),m.group(2)
        if 'release_downloads' in stable and 'effective_status' in research:
            needle="'resources':resources(),\n"
            if needle in research and "'release_downloads':release_status()" not in research:
                research=research.replace(needle,needle+"            'release_downloads':release_status(),\n",1)
            return research
        if 'def run_worker()' in stable and 'def startup_cleanup()' in research:
            return research.replace('def main():','def run_worker():',1)
        if 'start_release_downloads' in stable: return stable
        raise ValueError('unrecognized worker conflict block')
    resolved=conflict_blocks(text).sub(pick,text)
    if '<<<<<<<' in resolved: raise ValueError('worker conflicts remain')
    return resolved.encode()


def semantic_resolve(rel: str, stable: bytes, base: bytes, research: bytes, merged: bytes):
    if rel=='package.json': return resolve_package_json(stable,base,research),'semantic_package_json'
    if rel=='README.md': return resolve_readme(stable,research),'semantic_readme'
    if rel.endswith('sandboxd/acs_sandboxd.py') or rel=='sandboxd/acs_sandboxd.py': return resolve_sandbox(merged,stable),'semantic_sandbox_storage'
    if rel=='acs_worker.py': return resolve_worker(merged),'semantic_worker_storage_updater'
    return None,None


def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--repo',required=True); ap.add_argument('--stable-root',required=True)
    ap.add_argument('--base',required=True); ap.add_argument('--head',required=True); ap.add_argument('--prefix',default='')
    ap.add_argument('--include-prefix',action='append',default=[]); ap.add_argument('--exclude-prefix',action='append',default=[])
    ap.add_argument('--report',required=True); args=ap.parse_args()
    repo=Path(args.repo).resolve(); root=Path(args.stable_root).resolve(); root.mkdir(parents=True,exist_ok=True)
    report={'base':args.base,'head':args.head,'prefix':args.prefix,'stable_root':str(root),'files':[],'conflicts':[]}
    for status,src_path in changed(repo,args.base,args.head,args.prefix):
        if args.include_prefix and not any(src_path.startswith(x) for x in args.include_prefix): continue
        if any(src_path.startswith(x) for x in args.exclude_prefix): continue
        rel=src_path[len(args.prefix):].lstrip('/') if args.prefix else src_path
        target=(root/rel).resolve()
        if target!=root and root not in target.parents: raise SystemExit(f'unsafe path: {rel}')
        base=git_bytes(repo,args.base,src_path); research=git_bytes(repo,args.head,src_path)
        stable=target.read_bytes() if target.exists() and target.is_file() else None
        item={'status':status,'source_path':src_path,'target_path':rel,'stable_exists':stable is not None,'base_exists':base is not None,'research_exists':research is not None}
        if status.startswith('A') or (base is None and research is not None):
            if stable is None or stable==research:
                target.parent.mkdir(parents=True,exist_ok=True); target.write_bytes(research or b''); item['result']='added'
            else: item['result']='conflict_added_exists'; report['conflicts'].append(rel)
        elif status.startswith('D') or research is None:
            if stable is None: item['result']='already_absent'
            elif base is not None and stable==base: target.unlink(); item['result']='deleted'
            else: item['result']='conflict_delete_modified'; report['conflicts'].append(rel)
        else:
            if research is None: item['result']='conflict_missing_research'; report['conflicts'].append(rel)
            elif stable is None:
                target.parent.mkdir(parents=True,exist_ok=True); target.write_bytes(research); item['result']='promoted_missing_stable'
            elif base is not None and stable==base: target.write_bytes(research); item['result']='research_only'
            elif base is not None and research==base: item['result']='stable_only'
            elif base is not None and is_text(stable) and is_text(base) and is_text(research):
                rc,merged,err=merge_text(stable,base,research)
                if rc==0:
                    target.parent.mkdir(parents=True,exist_ok=True); target.write_bytes(merged); item['result']='three_way_merged'
                else:
                    try: resolved,kind=semantic_resolve(rel,stable,base,research,merged)
                    except Exception as e: resolved=None; kind=None; item['semantic_error']=str(e)
                    if resolved is not None and b'<<<<<<<' not in resolved:
                        target.parent.mkdir(parents=True,exist_ok=True); target.write_bytes(resolved); item['result']=kind
                    else:
                        target.parent.mkdir(parents=True,exist_ok=True); target.write_bytes(merged)
                        item['result']='conflict_three_way'; item['merge_stderr']=err; item['conflict_preview']=conflict_preview(merged); report['conflicts'].append(rel)
            else: item['result']='conflict_binary_or_no_base'; report['conflicts'].append(rel)
        report['files'].append(item)
    report['ok']=not report['conflicts']
    Path(args.report).write_text(json.dumps(report,indent=2,ensure_ascii=False)+'\n',encoding='utf-8')
    print(json.dumps({'ok':report['ok'],'files':len(report['files']),'conflicts':report['conflicts']},ensure_ascii=False))
    raise SystemExit(0 if report['ok'] else 2)

if __name__=='__main__': main()
