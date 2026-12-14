from __future__ import annotations

import hashlib
import json
import os
import shutil
import sqlite3
import time
from pathlib import Path

from .iq12 import pack_raw4_to_packed3

GIB = 1024 * 1024 * 1024


class DatasetStore:
    def __init__(self, cfg):
        self.cfg = cfg
        self.db = sqlite3.connect(cfg['dataset_db'])
        self.db.row_factory = sqlite3.Row
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS datasets("
            "id TEXT PRIMARY KEY,state TEXT NOT NULL,raw_path TEXT,packed_path TEXT,"
            "size INTEGER DEFAULT 0,sha256 TEXT,synced_at INTEGER,delete_after INTEGER,"
            "pinned INTEGER DEFAULT 0,in_use INTEGER DEFAULT 0)"
        )
        self.db.execute('CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT)')
        self.db.commit()
        Path(self.cfg['hot_root']).mkdir(parents=True, exist_ok=True)
        Path(self.cfg['dataset_root']).mkdir(parents=True, exist_ok=True)

    def sha(self, p):
        h = hashlib.sha256()
        with open(p, 'rb') as f:
            for b in iter(lambda: f.read(1024 * 1024), b''):
                h.update(b)
        return h.hexdigest()

    def min_free_bytes(self):
        return max(0, int(float(self.cfg.get('min_free_gb', 20)) * GIB))

    def sync_pressure_bytes(self):
        configured = float(self.cfg.get('sync_pressure_free_gb', max(40, float(self.cfg.get('min_free_gb', 20)) * 2)))
        return max(self.min_free_bytes(), int(configured * GIB))

    def _roots(self):
        return {
            'hot': Path(self.cfg['hot_root']).resolve(),
            'datasets': Path(self.cfg['dataset_root']).resolve(),
        }

    def storage_status(self):
        roots = self._roots()
        mounts = {}
        free_values = []
        for name, root in roots.items():
            root.mkdir(parents=True, exist_ok=True)
            usage = shutil.disk_usage(root)
            mounts[name] = {
                'path': str(root),
                'total_bytes': usage.total,
                'used_bytes': usage.used,
                'free_bytes': usage.free,
            }
            free_values.append(usage.free)

        free_min = min(free_values) if free_values else 0
        rows = list(self.db.execute('SELECT state,COUNT(*) AS n,COALESCE(SUM(size),0) AS bytes FROM datasets GROUP BY state'))
        states = {r['state']: {'count': int(r['n']), 'bytes': int(r['bytes'])} for r in rows}
        min_free = self.min_free_bytes()
        pressure_free = self.sync_pressure_bytes()
        return {
            'mounts': mounts,
            'free_bytes_min': free_min,
            'min_free_bytes': min_free,
            'sync_pressure_bytes': pressure_free,
            'recording_allowed': free_min > min_free,
            'sync_pressure': free_min <= pressure_free,
            'states': states,
            'retention_after_verified_sync_hours': int(self.cfg.get('retention_after_verified_sync_hours', 48)),
        }

    def ensure_capacity(self, extra_bytes=0):
        extra = max(0, int(extra_bytes or 0))
        status = self.storage_status()
        if status['free_bytes_min'] - extra <= status['min_free_bytes']:
            raise RuntimeError('hub_storage_reserve_reached')
        return status

    def sync_pressure(self):
        return bool(self.storage_status()['sync_pressure'])

    def begin(self, i, expected_bytes=0):
        self.ensure_capacity(expected_bytes)
        p = Path(self.cfg['hot_root']) / (i + '.raw4')
        p.parent.mkdir(parents=True, exist_ok=True)
        self.db.execute('INSERT OR REPLACE INTO datasets(id,state,raw_path) VALUES(?,?,?)', (i, 'recording', str(p)))
        self.db.commit()
        return p

    def finalize(self, i):
        r = self.db.execute('SELECT * FROM datasets WHERE id=?', (i,)).fetchone()
        if not r:
            raise KeyError(i)
        src = Path(r['raw_path'])
        if not src.exists():
            raise FileNotFoundError(src)

        # raw4 uses four bytes per complex sample; packed IQ12 uses three.
        # During packing both files coexist, so reserve enough free space for
        # the new packed3 file before writing a single output byte.
        estimated_packed_bytes = (src.stat().st_size * 3 + 3) // 4
        try:
            self.ensure_capacity(estimated_packed_bytes)
        except RuntimeError:
            self.db.execute('UPDATE datasets SET state=? WHERE id=?', ('finalize_blocked_storage', i))
            self.db.commit()
            raise

        d = Path(self.cfg['dataset_root']) / i
        d.mkdir(parents=True, exist_ok=True)
        dst = d / 'raw.acsiq'
        self.db.execute('UPDATE datasets SET state=? WHERE id=?', ('finalizing', i))
        self.db.commit()
        try:
            pack_raw4_to_packed3(src, dst)
            s = dst.stat().st_size
            h = self.sha(dst)
            meta = {
                'id': i,
                'format': 'acs-packed3-iq12-v1',
                'bytes_per_complex_sample': 3,
                'size': s,
                'sha256': h,
                'created_at': int(time.time()),
            }
            (d / 'metadata.json').write_text(json.dumps(meta, indent=2) + '\n')
            self.db.execute(
                'UPDATE datasets SET state=?,packed_path=?,size=?,sha256=? WHERE id=?',
                ('local_ready', str(dst), s, h, i),
            )
            self.db.commit()
            src.unlink(missing_ok=True)
            return meta
        except Exception:
            # Preserve raw data on any packing failure. A partial packed output
            # is never considered a valid dataset and may be safely discarded.
            dst.unlink(missing_ok=True)
            self.db.execute('UPDATE datasets SET state=? WHERE id=?', ('finalize_failed', i))
            self.db.commit()
            raise

    def pending(self):
        return list(self.db.execute("SELECT * FROM datasets WHERE state IN ('sync_pending','partial') ORDER BY id"))

    def queue_all(self):
        self.db.execute("UPDATE datasets SET state='sync_pending' WHERE state='local_ready'")
        self.db.commit()

    def kv_get(self, k, default=None):
        r = self.db.execute('SELECT v FROM kv WHERE k=?', (k,)).fetchone()
        return r['v'] if r else default

    def kv_set(self, k, v):
        self.db.execute('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', (k, str(v)))
        self.db.commit()

    def schedule_due(self, policy):
        policy = str(policy or 'daily').lower()
        if policy == 'manual':
            return False
        interval = 86400 if policy == 'daily' else 604800 if policy == 'weekly' else 86400
        last = int(self.kv_get('last_sync_cycle_at', '0') or 0)
        return int(time.time()) - last >= interval

    def begin_sync_cycle(self):
        self.queue_all()
        self.kv_set('last_sync_cycle_at', int(time.time()))

    def mark_partial(self, i):
        self.db.execute('UPDATE datasets SET state=? WHERE id=?', ('partial', i))
        self.db.commit()

    def mark_verified(self, i):
        now = int(time.time())
        da = now + int(self.cfg.get('retention_after_verified_sync_hours', 48)) * 3600
        self.db.execute(
            'UPDATE datasets SET state=?,synced_at=?,delete_after=? WHERE id=?',
            ('synced', now, da, i),
        )
        self.db.commit()

    def gc(self, remote_verified):
        now = int(time.time())
        deleted = []
        for r in self.db.execute(
            "SELECT * FROM datasets WHERE state='synced' AND delete_after IS NOT NULL "
            "AND delete_after<=? AND pinned=0 AND in_use=0",
            (now,),
        ):
            if not remote_verified(r['id'], r['sha256'], r['size']):
                continue
            p = Path(r['packed_path'])
            d = p.parent
            if p.exists():
                p.unlink()
            mp = d / 'metadata.json'
            mp.unlink(missing_ok=True)
            try:
                d.rmdir()
            except OSError:
                pass
            self.db.execute('UPDATE datasets SET state=?,packed_path=NULL WHERE id=?', ('vps_only', r['id']))
            deleted.append(r['id'])
        self.db.commit()
        return deleted

    def set_checkpoint(self):
        self.db.execute(
            "INSERT INTO kv(k,v) VALUES('last_full_sync_at',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
            (str(int(time.time())),),
        )
        self.db.commit()
