'use strict';
// B356: diagnostic classification only. NEVER authorizes motion or exempts
// any post from the HUB-wide LIMIT_FAULT / EMERGENCY interlock.
// A software observation of separate controllers is NOT evidence that the
// physical E-stop / motor power / limit circuits are independent.
function ternary(v) { return typeof v === 'boolean' ? v : null; }
function diagnose(rootState, systemState, postId='post1') {
  const root = rootState && typeof rootState === 'object' ? rootState : {};
  const mover = root.mover_telemetry && typeof root.mover_telemetry === 'object'
    ? root.mover_telemetry : {};
  const post2 = ((mover.posts || {}).post2 || {}).telemetry || {};
  const globalLimit = ternary(root.limit_fault);
  const primaryLimit = ternary(mover.limit_fault);
  const secondaryLimit = ternary(post2.limit_fault);
  const system = String(systemState || 'UNKNOWN');
  let origin = 'none', scope = 'clear';
  if (system === 'EMERGENCY' || system === 'FAULT' || system === 'FROZEN') {
    origin = 'site_or_unknown'; scope = 'site_blocked';
  } else if (globalLimit === true) {
    origin = 'site_limit_channel'; scope = 'site_blocked';
  } else if (primaryLimit === true && secondaryLimit === true) {
    origin = 'multiple_posts'; scope = 'unverified';
  } else if (system === 'LIMIT_FAULT' && primaryLimit === true &&
             secondaryLimit === false && globalLimit === false) {
    origin = 'post1_indicated'; scope = 'unverified_local';
  } else if (system === 'LIMIT_FAULT' && secondaryLimit === true &&
             primaryLimit === false && globalLimit === false) {
    origin = 'post2_indicated'; scope = 'unverified_local';
  } else if (system === 'LIMIT_FAULT') {
    origin = 'unknown'; scope = 'unverified';
  } else if (primaryLimit === true || secondaryLimit === true) {
    origin = 'inconsistent_telemetry'; scope = 'unverified';
  }
  // This field is intentionally always false for any active fault.
  // No caller may interpret a local-looking fault as permission to drive.
  return {
    post_id: postId,
    system_state: system,
    origin, scope,
    redundant_limit_fault: globalLimit,
    post1_limit_fault: primaryLimit,
    post2_limit_fault: secondaryLimit,
    independent_interlock_verified: false,
    motion_exemption_granted: false,
    operator_action_required: scope !== 'clear',
  };
}
module.exports = { diagnose };
