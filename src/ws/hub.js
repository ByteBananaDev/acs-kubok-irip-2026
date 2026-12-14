// src/ws/hub.js
//
// WebSocket handler for hub connections at /hub/ws.
// Protocol:
//   1. Hub opens WS, sends `hello` with HMAC signature over canonical fields
//   2. VPS verifies signature using the device secret on disk
//   3. On success VPS replies with `welcome`; hub may then send state/log
//   4. VPS pushes pending commands; hub replies with `command_ack`
//   5. Periodic ping/pong keep the channel alive
//
// Replay protection: timestamp must be within ±60s, nonce must not equal
// the last seen nonce for that device.

'use strict';

const crypto = require('node:crypto');
const db = require('../db');
const log = require('../util/logger');
const audit = require('../util/actions');
const hubConn = require('../services/hubConnections');
const cameraTunnel = require('../services/cameraTunnel');
const cameraPtz = require('../services/cameraPtz');
const { buildSnapshot } = require('../services/syncSnapshot');
const { loadDeviceSecret, verify, verifyPayload } = require('../crypto/hmac');
const compatibility = require('../compatibility');
const wire = require('../protocol/wire');
const observability = require('../services/observability');
const nodeControl = require('../services/nodeControl');
const antennaMotion = require('../services/antennaMotion');
const rotationPolicy = require('../services/antennaRotationPolicy');
const embeddedMoverRegistry = require('../services/embeddedMoverRegistry');
const queue = require('../services/queue');

const TS_SKEW_SEC = 60;
const PROTOCOL_VERSION = compatibility.NETWORK_PROTOCOL;
const PING_INTERVAL_MS = 10_000;
const DEAD_AFTER_MS = 35_000;

const recentNonces = new Map(); // deviceId -> Set<nonce> (last 100)

// Commands that can create/continue physical motion are session-scoped.
// After a HUB reconnect their delivery state is uncertain, so they are never
// replayed automatically. Operators/tracking/scanning must re-evaluate fresh
// telemetry and issue a new command.
const SESSION_SCOPED_MOTION = new Set([
  'move', 'move_relative', 'goto_zero', 'home', 'park',
  'pun9_jog', 'pun9_target', 'pun9_vector', 'resume',
]);

const MOTION_CAPABILITY = new Map([
  ['move', 'target'],
  ['move_relative', 'target'],
  ['goto_zero', 'target'],
  ['home', 'target'],
  ['park', 'target'],
  ['pun9_target', 'target'],
  ['pun9_jog', 'jog'],
]);

function now() { return Math.floor(Date.now() / 1000); }

function safeJson(s) { try { return JSON.parse(s); } catch (_) { return null; } }

function send(ws, msg) {
  try {
    const outgoing = ws._acsWireSession ? ws._acsWireSession.decorate(msg) : msg;
    ws.send(JSON.stringify(outgoing));
  } catch (_) {}
}

function sendDecorated(ws, msg) {
  try { ws.send(JSON.stringify(msg)); } catch (_) {}
}

// B280: /hub/ws keeps a 64 MB maxPayload for authenticated HUB traffic (config
// recovery exports, camera tunnel chunks, captures). Until hello is verified a
// peer may send at most this many bytes, counted on the raw socket so an
// unauthenticated client cannot make the server buffer a huge frame.
const PRE_AUTH_MAX_BYTES = Number(process.env.ACS_HUB_WS_PREAUTH_MAX_BYTES || 1024 * 1024);

function rejectAndClose(ws, code, message) {
  send(ws, { type: 'error', code, message });
  setTimeout(() => { try { ws.close(4000, code); } catch (_) {} }, 50);
}

function handshakeIsFresh(deviceId, timestamp, nonce) {
  if (Math.abs(now() - Number(timestamp)) > TS_SKEW_SEC) return 'timestamp_skew';
  let set = recentNonces.get(deviceId);
  if (!set) { set = new Set(); recentNonces.set(deviceId, set); }
  if (set.has(nonce)) return 'nonce_replayed';
  set.add(nonce);
  if (set.size > 100) {
    // simple FIFO trim
    const arr = [...set]; set.clear();
    arr.slice(-50).forEach(n => set.add(n));
  }
  return null;
}

// B280: VPS receive time of each post's telemetry. The HUB stamps
// _updated_at with its own clock; comparing it with the VPS clock mixed two
// clocks. A post entry gets _vps_received_at = when the VPS first saw that
// telemetry sample (a stale sample forwarded again keeps its first time).
const postReceipts = new Map(); // deviceId -> Map(postId -> { hubUpdatedAt, receivedAt })
function stampPostReceipts(deviceId, state) {
  const posts = state && state.mover_telemetry && state.mover_telemetry.posts;
  if (!posts || typeof posts !== 'object') return;
  let seen = postReceipts.get(deviceId);
  if (!seen) { seen = new Map(); postReceipts.set(deviceId, seen); }
  const ts = now();
  for (const [postId, entry] of Object.entries(posts)) {
    const telemetry = entry && entry.telemetry;
    if (!telemetry || typeof telemetry !== 'object') continue;
    const hubUpdatedAt = telemetry._updated_at ?? null;
    const prev = seen.get(postId);
    const receivedAt = prev && hubUpdatedAt !== null && prev.hubUpdatedAt === hubUpdatedAt ? prev.receivedAt : ts;
    seen.set(postId, { hubUpdatedAt, receivedAt });
    telemetry._vps_received_at = receivedAt;
  }
}

function failSessionScopedMotion(deviceId, reason = 'hub_reconnect_motion_reissue_required') {
  const types = [...SESSION_SCOPED_MOTION];
  const marks = types.map(() => '?').join(',');
  const result = db.prepare(`
    UPDATE commands
    SET status = 'failed', completed_at = ?, error = ?
    WHERE device_id = ?
      AND status IN ('pending', 'sent', 'executing')
      AND command_type IN (${marks})
  `).run(now(), reason, deviceId, ...types);
  if (result.changes > 0) {
    log.warn(`hub ${deviceId}: failed ${result.changes} session-scoped motion command(s) on reconnect`);
  }
  return result.changes;
}

// B280: dispatch lane of a command. Motion/controller commands are serialized
// per physical post; everything else (SDR, camera, archive, config) shares one
// lane that never waits for, and never blocks, antenna motion.
function dispatchLane(commandType, payload) {
  return queue.POST_SCOPED_COMMANDS.has(commandType)
    ? 'post:' + queue.commandPostId(payload)
    : 'general';
}

// Push pending commands to an online HUB. Work is serialized per lane: only
// one command of a lane may be sent while another command of the same lane is
// sent/executing (B280: lanes = one per post + one for non-motion work).
// STOP-class commands are never held back. Immediate commands already cancel
// older queue entries in services/queue.js.
function pushPendingCommands(deviceId) {
  if (!hubConn.has(deviceId)) return;

  const activeRows = db.prepare(`
    SELECT id, command_type, payload_json, status
    FROM commands
    WHERE device_id = ? AND status IN ('sent', 'executing')
    ORDER BY id
  `).all(deviceId);

  const busy = new Map(); // lane -> { count, tracking }
  for (const row of activeRows) {
    let payload = null;
    try { payload = JSON.parse(row.payload_json || '{}'); } catch (_) {}
    const lane = dispatchLane(row.command_type, payload);
    const entry = busy.get(lane) || { count: 0, tracking: null, first: null };
    entry.count += 1;
    if (entry.count === 1) entry.first = { row, payload };
    busy.set(lane, entry);
  }
  // TRACKLIVE1 B203: an active Space tracking target is a persistent HUB
  // closed-loop operation. Permit exactly one newer target for the same
  // tracking session to pass as an in-band retarget update. All other work of
  // that post remains strictly serialized as before.
  for (const entry of busy.values()) {
    const { row, payload } = entry.first;
    if (entry.count === 1 && row.command_type === 'pun9_target' &&
        payload?._tracking_session_id && payload?._post_id) {
      entry.tracking = {
        id: Number(row.id),
        sessionId: Number(payload._tracking_session_id),
        postId: String(payload._post_id),
      };
    }
  }

  const rows = db.prepare(`
    SELECT id, command_type, payload_json, mode, created_at
    FROM commands
    WHERE device_id = ? AND status = 'pending'
    ORDER BY CASE WHEN mode = 'immediate' THEN 0 ELSE 1 END, id
  `).all(deviceId);

  for (const r of rows) {
    let payload = null;
    if (r.payload_json) { try { payload = JSON.parse(r.payload_json); } catch (_) {} }

    const lane = dispatchLane(r.command_type, payload);
    const stopClass = queue.IMMEDIATE_ONLY.has(r.command_type);
    const laneBusy = busy.get(lane);
    if (laneBusy && !stopClass) {
      const activeTracking = laneBusy.tracking;
      const matchingRetarget = !!activeTracking &&
        r.command_type === 'pun9_target' &&
        Number(payload?._tracking_session_id) === activeTracking.sessionId &&
        String(payload?._post_id || '') === activeTracking.postId &&
        String(payload?.source || '') === 'space_tracking';
      if (!matchingRetarget) continue;
    }

    // B357: re-evaluate the superadmin software authorization at the LAST
    // VPS dispatch boundary: a later revocation must invalidate stale work.
    // STOP and emergency commands are explicitly never blocked by this gate.
    const permission = rotationPolicy.check(deviceId, r.command_type, payload || {});
    if (!permission.ok) {
      db.prepare(`
        UPDATE commands SET status = 'failed', completed_at = ?, error = ?
        WHERE id = ? AND status = 'pending'
      `).run(now(), 'dispatch_gate:' + permission.error, r.id);
      log.warn(`command #${r.id} ${r.command_type} rejected by rotation policy: ${permission.error}`);
      continue;
    }

    const capability = MOTION_CAPABILITY.get(r.command_type);
    if (capability) {
      const controlV2 = payload && payload._control_v2 === true;
      const gate = controlV2
        ? antennaMotion.readinessForControlV2(deviceId, r.command_type, payload, capability)
        : antennaMotion.readiness(deviceId, capability);
      if (!gate.ok) {
        db.prepare(`
          UPDATE commands SET status = 'failed', completed_at = ?, error = ?
          WHERE id = ? AND status = 'pending'
        `).run(now(), `dispatch_gate:${gate.error || 'not_ready'}`, r.id);
        log.warn(`command #${r.id} ${r.command_type} rejected at dispatch: ${gate.error || 'not_ready'}`);
        continue;
      }
    }

    const ok = hubConn.sendReliable(deviceId, {
      type: 'command',
      command_id: r.id,
      command_type: r.command_type,
      mode: r.mode,
      payload,
      created_at: r.created_at,
    }, { ttlMs: 30000 });

    if (!ok) break;

    db.prepare(`UPDATE commands SET status = 'sent', sent_at = ? WHERE id = ? AND status = 'pending'`)
      .run(now(), r.id);

    // Normal commands stay serialized within their lane. During Space tracking
    // this may be one sideband retarget update while the persistent primary
    // target is active; after it the lane is full until the next ack.
    if (laneBusy) {
      laneBusy.count += 1;
      laneBusy.tracking = null;
    } else {
      busy.set(lane, { count: 1, tracking: null, first: null });
    }
  }
}

function handleConnection(ws, req) {
  let deviceId = null;
  let authed = false;
  let pingTimer = null;
  let lastPongAt = Date.now();
  const inboundWire = wire.createInboundState('vps');

  const sock = req && req.socket;
  let preAuthBytes = 0;
  const preAuthBudget = (chunk) => {
    if (authed) return sock.off('data', preAuthBudget);
    preAuthBytes += chunk.length;
    if (preAuthBytes > PRE_AUTH_MAX_BYTES) {
      sock.off('data', preAuthBudget);
      log.warn(`hub ws: ${preAuthBytes} bytes before hello was authenticated from ${sock.remoteAddress || 'peer'}; dropped`);
      ws.terminate();
    }
  };
  if (sock && typeof sock.on === 'function') sock.on('data', preAuthBudget);

  ws.on('error', (e) => {
    log.warn(`hub ws error from ${deviceId || 'unknown'}: ${e.message}`);
  });

  ws.on('close', () => {
    if (pingTimer) clearInterval(pingTimer);
    if (deviceId) {
      hubConn.unregister(deviceId, ws);
      cameraTunnel.cancelAllForHub(deviceId);
      cameraPtz.cancelAllForHub(deviceId);
      log.info(`hub disconnected: ${deviceId}`);
    }
  });

  // Hard limit: if no hello in 5 seconds, drop the connection.
  const helloTimeout = setTimeout(() => {
    if (!authed) {
      rejectAndClose(ws, 'handshake_timeout', 'hello not received');
    }
  }, 5000);

  ws.on('message', (data) => {
    const msg = safeJson(data.toString());
    if (!msg || !msg.type) return rejectAndClose(ws, 'bad_message');
    let inspected;
    try {
      inspected = wire.inspect(msg, inboundWire, { target: 'vps', allowLegacy: true, allowDuplicate: true });
    } catch (e) {
      log.warn(`hub wire message rejected from ${deviceId || 'unknown'}: ${e.code || e.message}`);
      return rejectAndClose(ws, e.code || 'wire_message_invalid', e.message);
    }

    if (!authed) {
      if (msg.type !== 'hello') return rejectAndClose(ws, 'expected_hello');
      clearTimeout(helloTimeout);

      const { device_id, timestamp, nonce, version, signature } = msg;
      const components = msg.components && typeof msg.components === 'object' ? msg.components : {};
      const peerCompatibility = msg.compatibility && typeof msg.compatibility === 'object' ? msg.compatibility : {};
      const peerCompatibilitySignature = msg.compatibility_signature;
      if (!device_id || !timestamp || !nonce || !signature) {
        return rejectAndClose(ws, 'hello_incomplete');
      }

      const dev = db.prepare('SELECT id, device_type, enabled FROM devices WHERE id = ?')
                    .get(device_id);
      if (!dev || !dev.enabled) {
        log.warn(`hub auth rejected: unknown or disabled device ${device_id}`);
        return rejectAndClose(ws, 'device_not_authorized');
      }
      if (dev.device_type !== 'hub') {
        return rejectAndClose(ws, 'device_not_hub');
      }

      const freshErr = handshakeIsFresh(device_id, timestamp, nonce);
      if (freshErr) {
        log.warn(`hub auth rejected: ${freshErr} for ${device_id}`);
        return rejectAndClose(ws, freshErr);
      }

      const secret = loadDeviceSecret(device_id);
      if (!secret) {
        log.error(`hub ${device_id} has no secret file on disk`);
        return rejectAndClose(ws, 'secret_missing');
      }

      const fields = { type: 'hello', device_id, timestamp, nonce, version };
      if (!verify(secret, fields, signature)) {
        log.warn(`hub auth signature mismatch for ${device_id}`);
        return rejectAndClose(ws, 'bad_signature');
      }
      if (!verifyPayload(secret, peerCompatibility, peerCompatibilitySignature)) {
        log.warn(`hub compatibility signature mismatch for ${device_id}`);
        return rejectAndClose(ws, 'bad_compatibility_signature');
      }
      const compatibilityStatus = compatibility.evaluateHub(peerCompatibility);

      // Authentication can remain available for state/diagnostics, but remote
      // configuration is disabled unless the full SECURITYCOMPAT1 manifest is
      // compatible. This avoids turning a version mismatch into an outage.
      authed = true;
      deviceId = device_id;
      const sessionId = crypto.randomBytes(8).toString('hex');
      hubConn.register(device_id, ws, {
        sessionId,
        version,
        build: peerCompatibility.hub_build || null,
        compatibility: peerCompatibility,
        compatibilityStatus,
        components,
        remoteAddress: req.socket?.remoteAddress,
      });
      log.info(`hub connected: ${device_id} v${version} session=${sessionId} compatible=${compatibilityStatus.compatible}`);
      audit.record({
        action: 'hub.connect', targetType: 'device', targetId: device_id,
        payload: { session_id: sessionId, version, compatibility: compatibilityStatus }, ip: req.socket?.remoteAddress,
      });

      send(ws, {
        type: 'welcome',
        session_id: sessionId,
        server_time: now(),
        compatibility: compatibility.manifest(),
        hub_compatibility: compatibilityStatus,
        remote_config_enabled: compatibilityStatus.compatible,
        node_control_bootstrap_supported: true,
      });

      try { require('../services/updateControl').dispatchPendingForDevice?.(device_id); } catch (_) {}

      // Touch last_seen_at on connect.
      db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(now(), device_id);

      // Physical motion must never be blindly replayed across a session loss:
      // relative/JOG commands are non-idempotent and even absolute targets need
      // fresh operator/runtime validation. Safety commands such as STOP remain
      // replayable and all other non-motion commands keep the legacy retry path.
      failSessionScopedMotion(device_id);
      db.prepare(`
        UPDATE commands SET status = 'pending', sent_at = NULL
        WHERE device_id = ? AND status IN ('sent', 'executing')
      `).run(device_id);

      // Drain non-motion/safety work now. New physical motion is re-issued only
      // after fresh telemetry passes the normal readiness path.
      pushPendingCommands(device_id);

      // Heartbeat.
      pingTimer = setInterval(() => {
        if (Date.now() - lastPongAt > DEAD_AFTER_MS) {
          log.warn(`hub ${device_id} heartbeat timeout, closing`);
          try { ws.close(4002, 'heartbeat_timeout'); } catch (_) {}
          return;
        }
        send(ws, { type: 'ping', timestamp: now() });
      }, PING_INTERVAL_MS);

      return;
    }

    hubConn.noteReceived(deviceId);

    // Authenticated ACS-WIRE delivery handling. A transport ACK is sent only
    // after the message has passed the local handler below. If an ACK was lost,
    // a retry receives the stored receipt and is not processed twice.
    if (msg.type === 'wire_ack') {
      hubConn.handleAck(msg);
      return;
    }
    const wireMeta = inspected?.meta || null;
    if (wireMeta) {
      const previousAck = hubConn.receipt(wireMeta.message_id);
      if (previousAck) {
        hubConn.noteDuplicate();
        sendDecorated(ws, previousAck);
        return;
      }
      if (inspected.duplicate) {
        hubConn.noteDuplicate();
        const ack = hubConn.makeAck(ws._acsWireSession, wireMeta, 'received');
        sendDecorated(ws, ack);
        return;
      }
    }

    // Authenticated messages.
    switch (msg.type) {
      case 'pong':
        lastPongAt = Date.now();
        db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(now(), deviceId);
        break;

      case 'node_control_bootstrap_request': {
        const requested = String(msg.node_id || deviceId);
        if (requested !== deviceId) {
          log.warn(`hub node-control bootstrap id mismatch: authenticated=${deviceId} requested=${requested}`);
          send(ws, { type: 'error', code: 'node_id_mismatch' });
          break;
        }
        try {
          const desired = nodeControl.desiredFor(deviceId);
          if (Number(desired.revision || 0) === 0 && String(desired.profile || 'unmanaged') === 'unmanaged') {
            nodeControl.prepareProfile(deviceId, process.env.ACS_HUB_BOOTSTRAP_PROFILE || 'worker-test', 'authenticated-hub-ws');
          }
          const issued = nodeControl.issueNodeBootstrapToken(deviceId, 'authenticated-hub-ws');
          send(ws, {
            type: 'node_control_bootstrap',
            node_id: deviceId,
            node_token: issued.node_token,
            protocol: issued.protocol,
            issued_at: issued.issued_at,
          });
          audit.record({
            action: 'hub.node_control.bootstrap', targetType: 'device', targetId: deviceId,
            payload: { protocol: issued.protocol }, ip: req.socket?.remoteAddress,
          });
          log.info(`node-control bootstrap issued for ${deviceId}`);
        } catch (e) {
          log.error(`node-control bootstrap failed for ${deviceId}: ${e.message}`);
          send(ws, { type: 'error', code: 'node_control_bootstrap_failed' });
        }
        break;
      }

      case 'state': {
        // Detect a transition into a hard-stop state to auto-clear the queue so
        // nothing resumes driving into a tripped limit after the e-stop.
        const prev = db.prepare('SELECT system_state FROM device_state WHERE device_id = ?').get(deviceId);
        const prevState = prev?.system_state || null;
        const newState = msg.system_state || null;
        const HARD_STOP = new Set(['LIMIT_FAULT', 'EMERGENCY']);
        try { stampPostReceipts(deviceId, msg.state); }
        catch (e) { log.warn(`post telemetry receipt stamp failed for ${deviceId}: ${e.message}`); }
        db.prepare(`
          INSERT INTO device_state (device_id, state_json, system_state, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(device_id) DO UPDATE SET
            state_json   = excluded.state_json,
            system_state = excluded.system_state,
            updated_at   = excluded.updated_at
        `).run(
          deviceId,
          msg.state ? JSON.stringify(msg.state) : null,
          newState,
          now(),
        );
        db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(now(), deviceId);
        // B339: append passive AZ/EL speed, pointing, command and limit
        // samples directly from authenticated HUB state on the VPS. No motor
        // control RPC, polling loop or browser session is involved.
        try { require('../services/antennaMotionJournal').ingest(deviceId, msg.state || {}); }
        catch (e) { log.warn(`antenna motion journal ingest failed for ${deviceId}: ${e.message}`); }
        try {
          embeddedMoverRegistry.syncFromHubState(deviceId, msg.state || {}, newState);
        } catch (e) { log.warn(`embedded mover registry sync failed for ${deviceId}: ${e.message}`); }
        try {
          const session = hubConn.list().find(item => item.device_id === deviceId) || null;
          observability.ingest(deviceId, { ...(msg.state || {}), system_state: newState }, session);
        } catch (e) { log.warn(`observability ingest failed for ${deviceId}: ${e.message}`); }
        try { require('../services/predictive').ingestState(deviceId, msg.state || {}); }
        catch (e) { log.warn(`predictive ingest failed for ${deviceId}: ${e.message}`); }
        try { require('../services/pun9Diagnostics').ingestState(deviceId, msg.state || {}); }
        catch (e) { log.warn(`pun9 diagnostics ingest failed for ${deviceId}: ${e.message}`); }
        if (HARD_STOP.has(newState) && !HARD_STOP.has(prevState)) {
          const r = db.prepare(`
            UPDATE commands SET status = 'cancelled', completed_at = ?
            WHERE device_id = ? AND status IN ('pending', 'sent', 'executing')
          `).run(now(), deviceId);
          if (r.changes > 0) {
            log.warn(`device ${deviceId} entered ${newState}: cancelled ${r.changes} queued command(s)`);
          }
          audit.record({
            action: 'antenna.limit_fault', targetType: 'device', targetId: deviceId,
            payload: { state: newState, cancelled: r.changes },
          });
        }
        break;
      }

      case 'alert': {
        // Unified alarm layer: hub reports a limit/fault/e-stop/comms alert.
        try {
          const alerts = require('../services/alerts');
          const a = alerts.raise({
            level: msg.level, source: msg.source, device_id: msg.device_id || deviceId,
            message: msg.message || '', meta: msg.meta || null,
          });
          if (a && msg.level === 'critical') {
            const to = process.env.ACS_DUTY_EMAIL;
            if (to) {
              require('../services/mailer').sendMail({
                to, subject: `[ACS] КРИТИЧЕСКАЯ ТРЕВОГА: ${msg.source}`,
                text: `Источник: ${msg.source}\nУстройство: ${msg.device_id || deviceId}\n` +
                      `Сообщение: ${msg.message || ''}\nВремя: ${new Date().toISOString()}`,
              }).catch(e => log.warn(`alert email failed: ${e.message}`));
            }
            require('../services/telegram').sendAlert({
              level: msg.level, source: msg.source,
              message: msg.message, device_id: msg.device_id || deviceId,
            }).catch(e => log.warn(`alert telegram failed: ${e.message}`));
          }
        } catch (e) { log.error(`alert ingest failed: ${e.message}`); }
        break;
      }

      case 'capture_result': {
        // Long-exposure frame relayed from rx via the hub.
        try { require('../services/captures').complete(msg.request_id, msg); } catch (_) {}
        break;
      }

      case 'update_status': {
        try { require('../services/updateControl').handleStatus(deviceId, msg); }
        catch (e) { log.warn(`update status failed for ${deviceId}: ${e.message}`); }
        break;
      }

      case 'config_response': {
        try { require('../services/configBridge').handleResponse(deviceId, msg); }
        catch (e) { log.warn(`config response failed for ${deviceId}: ${e.message}`); }
        break;
      }

      case 'command_ack': {
        const { command_id, status, error, details } = msg;
        if (!command_id || !status) break;
        const valid = ['executing', 'done', 'failed'];
        if (!valid.includes(status)) break;
        const ts = now();
        if (status === 'done' || status === 'failed') {
          db.prepare(`
            UPDATE commands SET status = ?, completed_at = ?, error = ?, result_json = ?
            WHERE id = ? AND device_id = ? AND status != 'cancelled'
          `).run(status, ts, error || null, details ? JSON.stringify(details) : null, command_id, deviceId);
          // Serialize queued work: only after the current command is terminal
          // may the next pending command be delivered.
          pushPendingCommands(deviceId);
        } else {
          db.prepare(`
            UPDATE commands SET status = ?
            WHERE id = ? AND device_id = ? AND status IN ('sent', 'pending')
          `).run(status, command_id, deviceId);
        }
        break;
      }

      case 'log': {
        const { timestamp, level, category, message, meta } = msg;
        if (!message || typeof message !== 'string') break;
        if (!['DEBUG', 'INFO', 'WARN', 'ERROR'].includes(level)) break;
        db.prepare(`
          INSERT INTO hub_logs (device_id, level, category, message, meta_json, hub_timestamp, received_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          deviceId, level, category || null,
          message.slice(0, 2000),
          meta ? JSON.stringify(meta).slice(0, 4000) : null,
          timestamp || null, now(),
        );
        break;
      }

      case 'ping':
        send(ws, { type: 'pong', timestamp: now() });
        break;


      case 'camera_stream_headers':
        cameraTunnel.onHeaders(deviceId, msg);
        break;

      case 'camera_stream_chunk':
        cameraTunnel.onChunk(deviceId, msg);
        break;

      case 'camera_stream_end':
        cameraTunnel.onEnd(deviceId, msg);
        break;

      case 'camera_stream_error':
        cameraTunnel.onError(deviceId, msg);
        break;

      case 'camera_ptz_result':
        cameraPtz.onResult(deviceId, msg);
        break;

      case 'sync_request': {
        // Hub asks for a data snapshot to replicate locally.
        try {
          const snapshot = buildSnapshot(deviceId);
          send(ws, { type: 'sync_data', snapshot });
        } catch (e) {
          log.error(`sync snapshot for ${deviceId} failed: ${e.message}`);
          send(ws, { type: 'error', code: 'sync_failed' });
        }
        break;
      }

      default:
        // Unknown messages get silently ignored to keep forward-compat.
        break;
    }
    if (wireMeta && String(wireMeta.ack_policy || 'none') !== 'none') {
      const ack = hubConn.makeAck(ws._acsWireSession, wireMeta, 'received');
      sendDecorated(ws, ack);
    }
  });
}

// Whenever a command is enqueued for a hub that's currently connected,
// push it immediately. Hooked from server.js.
function onCommandEnqueued(deviceId) {
  if (hubConn.has(deviceId)) pushPendingCommands(deviceId);
}

module.exports = { handleConnection, onCommandEnqueued, pushPendingCommands, _stampPostReceipts: stampPostReceipts };
