'use strict';

// A single orbital position near the minimum elevation is not proof of LOS:
// small clock/orbit errors can cross the threshold for one or two ticks.
// While below threshold the caller MUST withhold new motion targets; only the
// session terminal decision is debounced.
function advance(previousBelow, elevationDeg, minimumDeg, hadVisible, samplesRequired = 3) {
  if (!Number.isFinite(elevationDeg) || !Number.isFinite(minimumDeg)) {
    const e = new Error('satellite_look_invalid'); e.code = 'satellite_look_invalid'; throw e;
  }
  const limit = Math.max(1, Math.min(10, Math.trunc(Number(samplesRequired) || 3)));
  const below = elevationDeg < minimumDeg;
  const samples = below ? Math.min(limit, Math.max(0, Number(previousBelow) || 0) + 1) : 0;
  return { below, samples, confirmedLos: below && !!hadVisible && samples >= limit };
}
module.exports = { advance };
