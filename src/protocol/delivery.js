'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ACK_RANK = { received: 1, completed: 2, failed: 2 };

class DeliveryStore {
  constructor(filePath, { maxPending = 10000, retryScheduleMs = [500, 1000, 2000, 5000, 10000, 30000] } = {}) {
    this.filePath = filePath;
    this.maxPending = Math.max(100, Number(maxPending || 10000));
    this.retryScheduleMs = retryScheduleMs.map(v => Math.max(100, Number(v || 100)));
    this.state = { version: 2, sequence: {}, outbox: {}, receipts: {}, metrics: {} };
    this._load();
  }

  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (raw && typeof raw === 'object') {
        this.state = {
          version: 2,
          sequence: raw.sequence && typeof raw.sequence === 'object' ? raw.sequence : {},
          outbox: raw.outbox && typeof raw.outbox === 'object' ? raw.outbox : {},
          receipts: raw.receipts && typeof raw.receipts === 'object' ? raw.receipts : {},
          metrics: raw.metrics && typeof raw.metrics === 'object' ? raw.metrics : {},
        };
      }
    } catch (e) {
      if (e.code !== 'ENOENT') {
        try {
          fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
          fs.renameSync(this.filePath, `${this.filePath}.bad-${Date.now()}`);
        } catch (_) {}
      }
    }
    this.prune();
  }

  _save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.state), { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }

  _inc(name, amount = 1) {
    this.state.metrics[name] = Number(this.state.metrics[name] || 0) + Number(amount || 0);
  }

  _max(name, value) {
    this.state.metrics[name] = Math.max(Number(this.state.metrics[name] || 0), Number(value || 0));
  }

  nextSequence(source) {
    const key = String(source || 'unknown');
    const next = Number(this.state.sequence[key] || 0) + 1;
    this.state.sequence[key] = next;
    this._save();
    return next;
  }

  enqueue(message) {
    const meta = message?._acs;
    if (!meta || !meta.message_id) throw new Error('wire_metadata_required');
    const policy = String(meta.ack_policy || 'none');
    if (policy === 'none') return String(meta.message_id);
    if (Object.keys(this.state.outbox).length >= this.maxPending) throw new Error('delivery_outbox_limit');
    const id = String(meta.message_id);
    if (!this.state.outbox[id]) {
      const now = Date.now();
      this.state.outbox[id] = {
        message,
        ackPolicy: policy,
        attempts: 0,
        nextRetryMs: now,
        createdAtMs: now,
        expiresAtMs: Number(meta.sent_at_ms || now) + Number(meta.ttl_ms || 0),
        lastError: null,
      };
      this._inc('enqueued');
      this._save();
    }
    return id;
  }

  due(target = null, limit = 100, nowMs = Date.now()) {
    this.prune(nowMs);
    return Object.entries(this.state.outbox)
      .filter(([, item]) => Number(item.nextRetryMs || 0) <= nowMs
        && Number(item.expiresAtMs || 0) > nowMs
        && (!target || !item.message?._acs?.target || [target, '*'].includes(String(item.message._acs.target))))
      .sort((a, b) => Number(a[1].createdAtMs || 0) - Number(b[1].createdAtMs || 0))
      .slice(0, Math.max(1, Number(limit || 100)))
      .map(([messageId, item]) => ({ messageId, ...item }));
  }

  markAttempt(messageId, error = null, nowMs = Date.now()) {
    const item = this.state.outbox[String(messageId)];
    if (!item) return;
    item.attempts = Number(item.attempts || 0) + 1;
    const idx = Math.min(item.attempts - 1, this.retryScheduleMs.length - 1);
    item.nextRetryMs = nowMs + this.retryScheduleMs[idx];
    item.lastError = error ? String(error).slice(0, 500) : null;
    this._inc('send_attempts');
    if (item.attempts > 1) this._inc('retries');
    if (error) this._inc('send_errors');
    this._save();
  }

  acknowledge(messageId, stage = 'received') {
    const id = String(messageId || '');
    const item = this.state.outbox[id];
    if (!item) return false;
    const required = item.ackPolicy === 'completed' ? 2 : 1;
    if ((ACK_RANK[String(stage)] || 0) < required) return false;
    const latency = Math.max(0, Date.now() - Number(item.createdAtMs || Date.now()));
    delete this.state.outbox[id];
    this._inc('acked');
    this._inc(`ack_stage_${String(stage)}`);
    this._inc('ack_latency_total_ms', latency);
    this._inc('ack_latency_count');
    this._max('ack_latency_max_ms', latency);
    this._save();
    return true;
  }

  recordReceipt(messageId, stage, ackMessage, ttlMs = 86400000) {
    this.state.receipts[String(messageId)] = {
      stage: String(stage || 'received'),
      ackMessage,
      updatedAtMs: Date.now(),
      expiresAtMs: Date.now() + Math.max(60000, Number(ttlMs || 86400000)),
    };
    this._inc('receipts_recorded');
    this._save();
  }

  noteDuplicate() {
    this._inc('duplicate_acks');
    this._save();
  }

  receipt(messageId) {
    const item = this.state.receipts[String(messageId || '')];
    if (!item) return null;
    if (Number(item.expiresAtMs || 0) <= Date.now()) {
      delete this.state.receipts[String(messageId || '')];
      this._inc('expired_receipts');
      this._save();
      return null;
    }
    return item.ackMessage || null;
  }

  prune(nowMs = Date.now()) {
    let changed = false;
    for (const [id, item] of Object.entries(this.state.outbox)) {
      if (Number(item.expiresAtMs || 0) <= nowMs) {
        delete this.state.outbox[id];
        this._inc('expired_outbox');
        changed = true;
      }
    }
    for (const [id, item] of Object.entries(this.state.receipts)) {
      if (Number(item.expiresAtMs || 0) <= nowMs) {
        delete this.state.receipts[id];
        this._inc('expired_receipts');
        changed = true;
      }
    }
    if (changed) this._save();
  }

  status() {
    const now = Date.now();
    const items = Object.values(this.state.outbox);
    const oldest = items.length ? Math.min(...items.map(x => Number(x.createdAtMs || now))) : now;
    const m = this.state.metrics || {};
    const ackCount = Number(m.ack_latency_count || 0);
    const sends = Number(m.send_attempts || 0);
    const errors = Number(m.send_errors || 0);
    return {
      pending: items.length,
      receipts: Object.keys(this.state.receipts).length,
      attempts: items.reduce((n, x) => n + Number(x.attempts || 0), 0),
      oldest_age_ms: items.length ? Math.max(0, now - oldest) : 0,
      enqueued: Number(m.enqueued || 0),
      acked: Number(m.acked || 0),
      send_attempts: sends,
      retries: Number(m.retries || 0),
      send_errors: errors,
      expired_outbox: Number(m.expired_outbox || 0),
      duplicate_acks: Number(m.duplicate_acks || 0),
      avg_ack_latency_ms: ackCount ? Number((Number(m.ack_latency_total_ms || 0) / ackCount).toFixed(2)) : 0,
      max_ack_latency_ms: Number(m.ack_latency_max_ms || 0),
      send_error_rate: sends ? Number((errors / sends).toFixed(6)) : 0,
      path: this.filePath,
    };
  }
}

module.exports = { DeliveryStore };
