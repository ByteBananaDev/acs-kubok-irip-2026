"""HUB-only TLS channel. The legacy TCP protocol and local admin API are unchanged.

Configuration is a separate, locally provisioned file; secrets never enter the
service configuration, fingerprint, telemetry or browser.
"""
from __future__ import annotations
import hashlib
import hmac
import ipaddress
import json
import math
import secrets
import ssl
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class BoundedServer(ThreadingHTTPServer):
    daemon_threads=True
    def __init__(self,*args):
        self.slots=threading.BoundedSemaphore(16)
        super().__init__(*args)
    def process_request(self,request,address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request);return
        try:super().process_request(request,address)
        except Exception:self.slots.release();raise
    def process_request_thread(self,request,address):
        try:super().process_request_thread(request,address)
        finally:self.slots.release()
    def get_request(self):
        sock,address=super().get_request()
        if not any(ipaddress.ip_address(address[0]) in net for net in self.hub_allowlist):
            sock.close();raise OSError('HUB source required')
        sock.settimeout(3)
        try:
            if self.tls_context:sock=self.tls_context.wrap_socket(sock,server_side=True)
            return sock,address
        except Exception:sock.close();raise


def signature(key, method, path, stamp, nonce, body):
    message='\n'.join((method,path,stamp,nonce,hashlib.sha256(body).hexdigest())).encode()
    return hmac.new(key,message,hashlib.sha256).hexdigest()


class RemoteBridge:
    def __init__(self, config, get_service):
        self.config=config;self.get_service=get_service;self.admin=None
        self.key=Path(config['key_file']).read_bytes().strip()
        if len(self.key)<32:raise ValueError('remote key must contain at least 32 bytes')
        self.allowed=[ipaddress.ip_network(x) for x in config['hub_allowlist']]
        if not self.allowed or any(x.prefixlen==0 for x in self.allowed):raise ValueError('explicit HUB allowlist required')
        self.nonces={};self.lock=threading.Lock();self.server=None;self.thread=None

    def authorize(self, peer, method, path, headers, body):
        if not any(ipaddress.ip_address(peer) in net for net in self.allowed):return False
        stamp=headers.get('X-ACS-Time','');nonce=headers.get('X-ACS-Nonce','')
        try:
            if not math.isfinite(float(stamp)) or abs(time.time()-float(stamp))>30 or not 16<=len(nonce)<=96:return False
        except ValueError:return False
        expected=signature(self.key,method,path,stamp,nonce,body)
        if not hmac.compare_digest(expected,headers.get('X-ACS-Signature','')):return False
        with self.lock:
            now=time.monotonic();self.nonces={n:t for n,t in self.nonces.items() if now-t<65}
            if nonce in self.nonces or len(self.nonces)>4096:return False
            self.nonces[nonce]=now
        return True

    def snapshot(self):
        s=self.get_service()
        if s is None:return {'available':False,'error':'service_restarting'}
        routes=s._routes()
        return {'available':True,'sampled_at':time.time(),
                **{name:routes['/'+name]({}) for name in
                   ('health','axes','ownership','clients','serial','metrics','recent-events','watchdog','faults')},
                'admin':self.admin.snapshot() if self.admin else {'enabled':False}}

    def start(self):
        outer=self
        class Handler(BaseHTTPRequestHandler):
            def setup(self):
                super().setup();self.connection.settimeout(3)
            def log_message(self,*args):pass
            def reply(self,status,payload):
                body=json.dumps(payload,ensure_ascii=False,default=str).encode()
                self.send_response(status);self.send_header('Content-Type','application/json')
                self.send_header('Content-Length',str(len(body)));self.send_header('Cache-Control','no-store')
                self.end_headers();self.wfile.write(body)
            def dispatch(self):
                try:
                    size=int(self.headers.get('Content-Length','0'))
                    if not 0<=size<=8192:return self.reply(413,{'error':'body_too_large'})
                    body=self.rfile.read(size)
                    if len(body)!=size:return self.reply(400,{'error':'body_incomplete'})
                    if not outer.authorize(self.client_address[0],self.command,self.path,self.headers,body):
                        return self.reply(403,{'error':'channel_auth_required'})
                    if self.command=='GET' and self.path=='/v1/snapshot':return self.reply(200,outer.snapshot())
                    if self.command=='POST' and self.path=='/v1/motion' and outer.admin:
                        return self.reply(202,outer.admin.submit(json.loads(body),self.client_address[0]))
                    return self.reply(404,{'error':'endpoint_unavailable'})
                except (ValueError,KeyError) as exc:self.reply(400,{'error':str(exc)})
                except Exception:self.reply(503,{'error':'channel_unavailable'})
            do_GET=dispatch
            do_POST=dispatch
        host=self.config.get('host','127.0.0.1')
        if not ipaddress.ip_address(host).is_loopback and not self.config.get('cert_file'):
            raise ValueError('TLS certificate required for non-loopback channel')
        context=None
        if self.config.get('cert_file'):
            context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);context.minimum_version=ssl.TLSVersion.TLSv1_2
            context.load_cert_chain(self.config['cert_file'],self.config['tls_key_file'])
        self.server=BoundedServer((host,int(self.config.get('port',8890))),Handler)
        self.server.hub_allowlist=self.allowed;self.server.tls_context=context
        self.port=self.server.server_address[1]
        self.thread=threading.Thread(target=self.server.serve_forever,kwargs={'poll_interval':.2},daemon=True)
        self.thread.start();return self.port

    def stop(self):
        if self.server:
            if self.thread and self.thread.is_alive():self.server.shutdown()
            self.server.server_close()
        if self.thread:self.thread.join(2)
