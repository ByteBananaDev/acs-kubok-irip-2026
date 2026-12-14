'use strict';
// B278: minimal streaming ZIP writer (deflate, data descriptors, UTF-8 names).
// Entries are written one after another straight to an HTTP response, so a
// measurement archive never has to fit in memory or on the VPS disk.
// Limits: no ZIP64 (each entry and the whole archive stay below 4 GiB).
const zlib = require('node:zlib');

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return t;
})();
function crc32(buf, crc = 0) {
  let c = ~crc;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}
function dosTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (Math.floor(d.getSeconds() / 2));
  const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

class ZipStream {
  constructor(out) {
    this.out = out;          // writable (http.ServerResponse)
    this.offset = 0;
    this.entries = [];
  }
  async write(buf) {
    this.offset += buf.length;
    if (this.out.destroyed) throw Object.assign(new Error('client_gone'), { code: 'client_gone' });
    if (!this.out.write(buf)) {
      await new Promise((resolve) => {
        const done = () => { this.out.removeListener('drain', done); this.out.removeListener('close', done); resolve(); };
        this.out.once('drain', done); this.out.once('close', done);
      });
    }
  }
  // source: Buffer | string | (async) iterable of Buffers
  async add(name, source, { mtime = new Date() } = {}) {
    const nameBuf = Buffer.from(String(name).replace(/\\/g, '/'), 'utf8');
    const { time, date } = dosTime(mtime);
    const start = this.offset;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0808, 6); head.writeUInt16LE(8, 8);
    head.writeUInt16LE(time, 10); head.writeUInt16LE(date, 12);
    head.writeUInt32LE(0, 14); head.writeUInt32LE(0, 18); head.writeUInt32LE(0, 22);
    head.writeUInt16LE(nameBuf.length, 26); head.writeUInt16LE(0, 28);
    await this.write(head); await this.write(nameBuf);
    let crc = 0, size = 0, csize = 0;
    const deflate = zlib.createDeflateRaw({ level: 6 });
    const pending = [];
    deflate.on('data', (c) => pending.push(c));
    const flush = async () => { while (pending.length) { const c = pending.shift(); csize += c.length; await this.write(c); } };
    const feed = async (chunk) => {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      crc = crc32(b, crc); size += b.length;
      if (!deflate.write(b)) await new Promise((r) => deflate.once('drain', r));
      await flush();
    };
    if (Buffer.isBuffer(source) || typeof source === 'string') await feed(source);
    else for await (const chunk of source) await feed(chunk);
    await new Promise((resolve, reject) => { deflate.once('end', resolve); deflate.once('error', reject); deflate.end(); });
    await flush();
    if (size >= 0xffffffff || csize >= 0xffffffff || this.offset >= 0xffffffff) throw Object.assign(new Error('zip_too_large'), { code: 'zip_too_large' });
    const desc = Buffer.alloc(16);
    desc.writeUInt32LE(0x08074b50, 0); desc.writeUInt32LE(crc, 4); desc.writeUInt32LE(csize, 8); desc.writeUInt32LE(size, 12);
    await this.write(desc);
    this.entries.push({ nameBuf, crc, size, csize, time, date, start });
    return { size, csize };
  }
  async finish() {
    const cdStart = this.offset;
    for (const e of this.entries) {
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0808, 8); c.writeUInt16LE(8, 10);
      c.writeUInt16LE(e.time, 12); c.writeUInt16LE(e.date, 14); c.writeUInt32LE(e.crc, 16); c.writeUInt32LE(e.csize, 20); c.writeUInt32LE(e.size, 24);
      c.writeUInt16LE(e.nameBuf.length, 28); c.writeUInt16LE(0, 30); c.writeUInt16LE(0, 32); c.writeUInt16LE(0, 34); c.writeUInt16LE(0, 36);
      c.writeUInt32LE(0, 38); c.writeUInt32LE(e.start, 42);
      await this.write(c); await this.write(e.nameBuf);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6);
    end.writeUInt16LE(this.entries.length, 8); end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(this.offset - cdStart, 12); end.writeUInt32LE(cdStart, 16); end.writeUInt16LE(0, 20);
    await this.write(end);
    this.out.end();
  }
}

module.exports = { ZipStream, crc32 };
