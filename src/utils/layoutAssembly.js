// src/utils/layoutAssembly.js
// ============================================================
// Turns shoppers' walks into a store layout.
//
// A contribution is one walk: an ordered list of stops, each an aisle or a
// landmark, in the order the contributor passed them, with which side of the
// walkway it was on. One tap per stop - no typing, no camera, no indoor GPS.
//
//   [ {kind:'landmark', ref:'main_entrance'},
//     {kind:'aisle', ref:'AP1', side:'left'},
//     {kind:'aisle', ref:'AP3', side:'left'},
//     {kind:'landmark', ref:'bakery_counter', side:'right'},
//     {kind:'aisle', ref:'A19', side:'right'}, ... ]
//
// WHY A FRACTION, NOT A RANK
// Walks differ in length: one contributor maps the whole store, another only
// produce. Using raw index would put the 3rd stop of a 4-stop walk level with
// the 3rd stop of a 40-stop walk. Each stop is therefore scored as its
// position along ITS OWN walk (index / (length-1)), and aisles are ordered by
// the MEDIAN of those fractions across all walks. Median, not mean, so one
// contributor who walks the store backwards cannot drag everything.
//
// WHAT THIS IS HONEST ABOUT
// The output is an ORDER and a SIDE, not metres. It is correct about which
// aisle neighbours which and which side of the walkway it is on, and says
// nothing about distance. A surveyed floor plan would need coordinates that
// indoor GPS cannot supply - 10-30 m error inside a steel-framed store is
// wider than an aisle - so inventing them would be false precision.
//
// Agreement across contributors is reported per stop, so a plan built from one
// walk is not presented with the same confidence as one built from ten.
// ============================================================

const median = (nums) => {
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** The commonest value, with ties broken deterministically. */
function majority(values) {
  const counts = new Map();
  for (const v of values) {
    if (v === null || v === undefined || v === '') continue;
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  if (counts.size === 0) return { value: null, agreement: 0 };
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  return { value: sorted[0][0], agreement: sorted[0][1] / total };
}

function normalisePath(path) {
  if (!Array.isArray(path)) return [];
  return path
    .filter((s) => s && typeof s.ref === 'string' && s.ref.trim())
    .map((s) => ({
      kind: s.kind === 'landmark' ? 'landmark' : 'aisle',
      ref: s.kind === 'landmark' ? String(s.ref).trim().toLowerCase() : String(s.ref).trim().toUpperCase(),
      side: ['left', 'right', 'front', 'back'].includes(s.side) ? s.side : null,
    }));
}

/**
 * Assemble walks into positions.
 *
 * @param {Array<{path: Array, userId?: string}>} walks
 * @returns {{aisles: Array, landmarks: Array, walkCount: number, contributorCount: number}}
 *   aisles:    [{ aisle_number, position_index, side, sideAgreement, seenIn }]
 *   landmarks: [{ entrance_type, position_index, side, near_aisle, seenIn }]
 */
function assembleLayout(walks) {
  const list = (Array.isArray(walks) ? walks : [])
    .map((w) => ({ path: normalisePath(w?.path), userId: w?.userId || null }))
    .filter((w) => w.path.length > 0);

  // ref -> { fractions:[], sides:[], neighbours:[] }
  const stops = new Map();
  for (const walk of list) {
    const n = walk.path.length;
    walk.path.forEach((stop, i) => {
      const key = `${stop.kind}|${stop.ref}`;
      if (!stops.has(key)) stops.set(key, { kind: stop.kind, ref: stop.ref, fractions: [], sides: [], near: [], users: new Set() });
      const e = stops.get(key);
      // A single-stop walk carries no ordering information; score it mid-walk
      // rather than letting it claim position 0 and outrank real sequences.
      e.fractions.push(n === 1 ? 0.5 : i / (n - 1));
      if (stop.side) e.sides.push(stop.side);
      if (walk.userId) e.users.add(walk.userId);
      if (stop.kind === 'landmark') {
        // Nearest aisle in the same walk, for "Pharmacy, past aisle 20".
        let best = null; let bestDist = Infinity;
        walk.path.forEach((other, j) => {
          if (other.kind !== 'aisle') return;
          const d = Math.abs(j - i);
          if (d < bestDist) { bestDist = d; best = other.ref; }
        });
        if (best) e.near.push(best);
      }
    });
  }

  const scored = [...stops.values()].map((e) => ({
    ...e,
    score: median(e.fractions),
    seenIn: e.fractions.length,
  }));

  // One ordering across aisles AND landmarks, so a landmark sits between the
  // aisles it was actually passed between.
  scored.sort((a, b) => a.score - b.score || a.ref.localeCompare(b.ref));

  const aisles = [];
  const landmarks = [];
  scored.forEach((e, index) => {
    const side = majority(e.sides);
    const position = index + 1;
    if (e.kind === 'aisle') {
      aisles.push({
        aisle_number: e.ref,
        position_index: position,
        side: side.value,
        sideAgreement: Number(side.agreement.toFixed(2)),
        seenIn: e.seenIn,
        contributors: e.users.size,
      });
    } else {
      landmarks.push({
        entrance_type: e.ref,
        position_index: position,
        side: side.value,
        near_aisle: majority(e.near).value,
        seenIn: e.seenIn,
        contributors: e.users.size,
      });
    }
  });

  const contributors = new Set();
  list.forEach((w) => { if (w.userId) contributors.add(w.userId); });

  return {
    aisles,
    landmarks,
    walkCount: list.length,
    contributorCount: contributors.size,
  };
}

module.exports = { assembleLayout, normalisePath, majority };
