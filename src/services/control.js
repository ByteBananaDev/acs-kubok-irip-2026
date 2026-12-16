// src/services/control.js
//
// Exclusive manual control of the antenna ("кто сейчас за рулём").
//
// At most one user drives a given hub at a time. Control is resolved as:
//   1. An explicit manual lock (someone pressed "take control") — highest.
//   2. Otherwise the holder of the active booking slot (derived from bookings).
//   3. Otherwise nobody — and any manager+ may drive freely (auto-acquiring).
//
// Override (#8): a manager or higher may SEIZE control from the current holder,
// but only if they strictly outrank them (level >). Equal/higher rank cannot
// be overridden. Admin stays above manager; superadmin stays above admin.
//
// The explicit lock lives in memory (single-process VPS). It auto-expires after
// an idle period so a forgotten lock doesn't pin the antenna forever; booking-
// derived control is time-based and needs no lock.

'use strict';

const db = require('../db');
const roles = require('../auth/roles');

const IDLE_SEC = Number(process.env.ACS_CONTROL_IDLE_SEC || 900); // 15 min
const locks = new Map(); // hubId -> { userId, username, level, acquiredAt, lastUsed }

// B458 (Кубок ИРИП): a competition test account never outranks real staff at the
// antenna: its lock has precedence 0, so any eligible staff member can take over.
function rank(user) {
  try { if (require('../auth/demoAccounts').isDemo(user)) return 0; } catch (_) {}
  return roles.levelOfUser(user);
}

function nowMs() { return Date.now(); }

function booking() {
  try { return require('./booking'); } catch (_) { return null; }
}

function userBrief(userId) {
  const u = db.prepare('SELECT id, username, level FROM users WHERE id = ?').get(userId);
  return u || null;
}

function activeBookingHolderId(hubId) {
  const b = booking();
  if (!b || typeof b.currentHolder !== 'function') return null;
  const h = b.currentHolder(hubId);
  return h ? h.user_id : null;
}

function pruneExpired(hubId) {
  const l = locks.get(hubId);
  if (l && (nowMs() - l.lastUsed) > IDLE_SEC * 1000) { locks.delete(hubId); return; }
  // B458: a lock taken on the strength of a booking ends with that booking.
  if (l && l.viaBooking && activeBookingHolderId(hubId) !== l.userId) locks.delete(hubId);
}

// The user currently in control, or null if the antenna is free.
function effectiveController(hubId) {
  pruneExpired(hubId);
  const l = locks.get(hubId);
  if (l) {
    return {
      user_id: l.userId, username: l.username, level: l.level,
      source: 'manual',
      since: Math.floor(l.acquiredAt / 1000),
      last_used_at: Math.floor(l.lastUsed / 1000),
      expires_at: Math.floor((l.lastUsed + IDLE_SEC * 1000) / 1000),
    };
  }
  const b = booking();
  const bh = b && typeof b.currentHolder === 'function' ? b.currentHolder(hubId) : null;
  const bhId = bh ? bh.user_id : null;
  if (bhId) {
    const u = userBrief(bhId);
    return {
      user_id: bhId,
      username: u?.username || null,
      level: u ? roles.levelOfUser(u) : 0,
      source: 'booking',
      since: bh.start_at || null,
      expires_at: bh.end_at || null,
      booking_id: bh.id || null,
      booking_status: bh.status || null,
    };
  }
  return null;
}

// Detailed decision for whether `user` may drive `hubId` right now.
function canDriveDetailed(user, hubId) {
  const ctrl = effectiveController(hubId);
  if (!ctrl) {
    if (roles.isAtLeast(user, roles.MANUAL_DRIVE_MIN_LEVEL)) return { allowed: true, free: true };
    return { allowed: false, reason: 'manual_drive_requires_admin_or_booking' };
  }
  if (ctrl.user_id === user.id) return { allowed: true, holder: ctrl };
  const canOverride = roles.isAtLeast(user, roles.MANUAL_DRIVE_MIN_LEVEL)
    && rank(user) > (ctrl.level || 0);
  return { allowed: false, reason: 'control_held', holder: ctrl, can_override: canOverride };
}

function canDrive(user, hubId) {
  return canDriveDetailed(user, hubId).allowed;
}

// Called after a successful manual command: if the antenna was free, record the
// driver as controller (so others see who's at the wheel); otherwise refresh the
// idle timer on their own lock.
function noteDrive(user, hubId) {
  const l = locks.get(hubId);
  if (l && l.userId === user.id) { l.lastUsed = nowMs(); return; }
  if (!l && !activeBookingHolderId(hubId)) {
    // Free antenna, eligible driver (already checked) → auto-acquire.
    locks.set(hubId, {
      userId: user.id, username: user.username, level: rank(user),
      acquiredAt: nowMs(), lastUsed: nowMs(),
    });
  }
}

// Explicitly take (or override) control.
function take(user, hubId) {
  const ctrl = effectiveController(hubId);
  const isBookingHolder = activeBookingHolderId(hubId) === user.id;
  const eligible = roles.isAtLeast(user, roles.MANUAL_DRIVE_MIN_LEVEL) || isBookingHolder;
  if (!eligible) return { error: 'not_eligible' };

  if (ctrl && ctrl.user_id !== user.id) {
    // Overriding someone else — need admin+ and strictly higher rank.
    if (!roles.isAtLeast(user, roles.MANUAL_DRIVE_MIN_LEVEL)) {
      return { error: 'forbidden' };
    }
    if (!(rank(user) > (ctrl.level || 0))) {
      return { error: 'cannot_override_senior', holder: ctrl };
    }
  }
  locks.set(hubId, {
    userId: user.id, username: user.username, level: rank(user),
    acquiredAt: nowMs(), lastUsed: nowMs(),
    viaBooking: !roles.isAtLeast(user, roles.MANUAL_DRIVE_MIN_LEVEL),
  });
  return { ok: true, controller: effectiveController(hubId), overrode: ctrl && ctrl.user_id !== user.id ? ctrl : null };
}

// Release my explicit lock (control falls back to booking/none). Booking-based
// control can't be released here — it's time-bound.
function release(user, hubId) {
  const l = locks.get(hubId);
  if (l && l.userId === user.id) {
    locks.delete(hubId);
    return { ok: true, controller: effectiveController(hubId) };
  }
  if (l) return { error: 'not_holder' };
  return { ok: true, controller: effectiveController(hubId) };
}

module.exports = {
  effectiveController, canDrive, canDriveDetailed, noteDrive, take, release,
};
