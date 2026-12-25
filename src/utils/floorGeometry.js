// src/utils/floorGeometry.js
// ============================================================
// HOW DEEP TO DRAW A STORE.
//
// Placements are fractions of the operator's floor, so a fraction only
// means the same thing at both ends if both ends agree on the shape. The
// floor editor can size a store - stores.floor_w / floor_h, arriving as
// layout.floor - and this is the rule the phone uses to honour it.
//
// The WIDTH never changes. It is set by what a corridor label needs to be
// readable, not by the shop, so only the depth follows the store: the
// aspect comes out right and the labels stay legible.
//
// MIRRORED, like aisleSnap and aisleBays: the renderer is an ESM bundle
// this suite cannot require, so the function lives here too and
// floorGeometry.parity.test.js compares the two.
// ============================================================

/**
 * @param floorW  the renderer's fixed canvas width
 * @param floor   {w, h} from layout.floor, or null/undefined
 * @param defaultH  what to draw when the store has no floor of its own
 */
function floorDepth(floorW, floor, defaultH) {
  const w = Number(floor && floor.w);
  const h = Number(floor && floor.h);
  // Null, missing, non-numeric, zero or negative all mean "not sized", and
  // the answer is the default rather than a guess. NaN comparisons are
  // false, so this has to test finiteness rather than rely on the clamp.
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return defaultH;
  // Bounded for the same reason the column is: a floor twenty times deeper
  // than it is wide would be a scroll with nothing readable in it.
  const ratio = Math.min(Math.max(h / w, 0.3), 3);
  return Math.round(floorW * ratio);
}

module.exports = { floorDepth };
