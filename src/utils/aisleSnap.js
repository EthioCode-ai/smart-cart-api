// src/utils/aisleSnap.js
// ============================================================
// WHERE A NEWLY PLACED AISLE BELONGS.
//
// The floor editor dropped everything at the centre of the floor, so an
// operator mapping Store 100 dragged twenty-six corridors into a run whose
// spacing the already-placed aisles state exactly. This reads that spacing
// back off them.
//
// MIRRORED. The editor is a Vite ESM bundle and this suite is CommonJS, so
// the same functions exist in admin/src/pages/Layout.jsx. aisleBays.js is
// mirrored the same way for the same reason. aisleSnap.parity.test.js
// compares the two bodies with comments stripped, so they cannot drift.
//
// WHAT IS INFERRED, AND WHAT IS NOT.
// Only from aisles sharing the same letter prefix: an A-run and an F-run
// are different corridors and their spacings have nothing to say about
// each other. Needs at least two placed aisles - one gives a point, not a
// direction - and returns null otherwise so the caller can fall back to
// the centre rather than invent a run from nothing.
// ============================================================

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const median = (xs) => {
  if (!xs.length) return null;
  const a = [...xs].sort((p, q) => p - q);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};

/** "A1|A2" or "A7" -> { prefix: 'A', n: 1 }. Null for anything else. */
function aisleKey(ref) {
  const first = String(ref || '').split('|')[0].trim().toUpperCase();
  const m = first.match(/^([A-Z]*)(\d+)$/);
  return m ? { prefix: m[1], n: Number(m[2]) } : null;
}

/**
 * @param items   every item in the editor, placed and parked
 * @param target  the one being placed
 * @returns {x, y, orientation, size} or null when there is nothing to follow
 */
function snapAisle(items, target) {
  const key = aisleKey(target.ref);
  if (!key) return null;

  const placed = (items || [])
    .filter((i) => i.kind === 'aisle' && i.id !== target.id
      && typeof i.x === 'number' && typeof i.y === 'number')
    .map((i) => ({ i, k: aisleKey(i.ref) }))
    .filter((p) => p.k && p.k.prefix === key.prefix && p.k.n !== key.n)
    .sort((a, b) => a.k.n - b.k.n);

  if (placed.length < 2) return null;          // no pitch to read

  // GAPS PER NUMBERING STEP, along each axis. Dividing by the step count
  // stops a hole in the numbering reading as a double-width bay.
  const gapsAlong = (ax) => {
    const out = [];
    for (let j = 1; j < placed.length; j += 1) {
      const steps = placed[j].k.n - placed[j - 1].k.n;
      if (steps > 0) out.push(Math.abs(placed[j].i[ax] - placed[j - 1].i[ax]) / steps);
    }
    return out;
  };

  // THE RUN AXIS IS THE CONSISTENTLY-SPACED ONE, NOT THE WIDEST ONE.
  //
  // Comparing max-minus-min picks whichever axis has the biggest outlier.
  // A run along x at y = 0.5 with ONE aisle misdropped at y = 0.9 spreads
  // 0.2 in x and 0.4 in y, so the wider-spread rule calls it a vertical
  // run and snaps the next aisle into the stray's column - following the
  // mistake instead of the twenty corridors that agree.
  //
  // A real run has gaps that look alike. Scoring each axis by its median
  // gap against how much those gaps vary picks the one the aisles actually
  // march along, and one stray cannot outvote a consistent line.
  const score = (gs) => {
    const med = median(gs) || 0;
    if (med <= 0.001) return 0;                // no movement along this axis
    const dev = median(gs.map((g) => Math.abs(g - med))) || 0;
    return med / (dev + 0.001);
  };

  const gx = gapsAlong('x');
  const gy = gapsAlong('y');
  const axis = score(gx) >= score(gy) ? 'x' : 'y';
  const cross = axis === 'x' ? 'y' : 'x';

  const pitch = median((axis === 'x' ? gx : gy).filter((g) => g > 0.001));
  if (!pitch) return null;                     // every aisle on one spot

  const before = [...placed].reverse().find((p) => p.k.n < key.n);
  const after = placed.find((p) => p.k.n > key.n);

  // POSITION COMES FROM THE NUMBER, NOT FROM "AFTER THE LAST ONE".
  // Adding A4 when A3 and A5 are down puts it between them; adding A7
  // after A6 extends the run. Appending blindly would stack A4 on the end
  // and leave the operator dragging it back into a gap the numbering had
  // already identified.
  let pos;
  if (before && after) {
    const span = after.k.n - before.k.n;
    const t = (key.n - before.k.n) / span;
    pos = before.i[axis] + (after.i[axis] - before.i[axis]) * t;
  } else if (before) {
    pos = before.i[axis] + pitch * (key.n - before.k.n);
  } else {
    pos = after.i[axis] - pitch * (after.k.n - key.n);
  }

  const orientations = placed.map((p) => p.i.orientation).filter(Boolean);
  const commonest = orientations.length
    ? orientations.slice().sort((a, b) =>
      orientations.filter((o) => o === b).length - orientations.filter((o) => o === a).length)[0]
    : null;

  const sizes = placed.map((p) => p.i.size).filter((v) => typeof v === 'number');

  return {
    [axis]: clamp(pos, 0.02, 0.98),
    [cross]: clamp(median(placed.map((p) => p.i[cross])), 0.02, 0.98),
    orientation: commonest || target.orientation || null,
    size: (sizes.length ? median(sizes) : null) ?? target.size ?? null,
  };
}

module.exports = { snapAisle, aisleKey, median, clamp };
