// Read-only readiness summary for the Meteor pass UI.
// Never override any control, e-stop, interlock, authentication or motion API.
// A "read_only_ready" axis is locked until operator activation, not a fault.
export function axisPreflight(axis) {
  if (!axis || typeof axis !== 'object') {
    return { reason: 'Нет телеметрии оси', blocking: ['telemetry_missing'], idleWriteLock: false };
  }
  const safety = axis.safety && typeof axis.safety === 'object' ? axis.safety : {};
  const fields = Array.isArray(safety.field_blockers) ? safety.field_blockers : [];
  const idleWriteLock = safety.status === 'read_only_ready' &&
    safety.write_locked === true && fields.length === 0;
  const blocking = (Array.isArray(axis.blockers) ? axis.blockers : []).filter(code => {
    // Activation itself arms both axes. The operator must still be authorized.
    if (code === 'axis_not_armed') return false;
    // This one exception is display-only: controller safety still guards motion.
    if (code === 'axis_safety_blocked' && idleWriteLock) return false;
    return true;
  });
  return { blocking, idleWriteLock, safetyStatus: safety.status || null, fieldBlockers: fields };
}

export function trackingPreflight(post, az, el) {
  if (!post) return { ok: false, reason: 'Пост не выбран', blockers: [] };
  if (!az || !el) return { ok: false, reason: 'Нет телеметрии AZ/EL', blockers: ['telemetry_missing'] };
  const a = axisPreflight(az), e = axisPreflight(el);
  const blockers = [...a.blocking.map(x => 'AZ: ' + x), ...e.blocking.map(x => 'EL: ' + x)];
  if (!post.online) return { ok: false, reason: post.reason || 'Пост недоступен или телеметрия устарела', blockers };
  if (post.maintenance) return { ok: false, reason: 'Пост на обслуживании', blockers };
  if (post.emergency) return { ok: false, reason: 'Аварийная блокировка поста', blockers };
  if (az.policy_enabled !== true) return { ok: false, reason: 'Ось AZ отключена политикой поста', blockers };
  if (el.policy_enabled !== true) return { ok: false, reason: 'Ось EL отключена политикой поста', blockers };
  if (blockers.length) return { ok: false, reason: 'Блокировки: ' + blockers.join(', '), blockers };
  return { ok: true, reason: a.idleWriteLock || e.idleWriteLock ?
    'Контроллер ожидает авторизации оператора (read_only_ready)' : null,
    blockers, idleWriteLock: a.idleWriteLock || e.idleWriteLock };
}
