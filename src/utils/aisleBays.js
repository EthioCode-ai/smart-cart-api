// src/utils/aisleBays.js
// ============================================================
// A BAY IS A CORRIDOR. AN AISLE NUMBER IS ONE SIDE OF IT.
//
// Walmart numbers each FACE of a corridor: you stand in one walkway with A1
// on your left and A2 on your right. So A1 and A2 are not two places to
// walk, they are two sides of one place. Store 100 holds 26 A-numbers, which
// is about 16 corridors - and the map was drawing 26.
//
// This matters for routing more than for drawing. Milk in A1 and cereal in
// A2 is ONE visit: walk the corridor and look both ways. Treated as two
// aisles it is two visits, and a route built that way sends a shopper up and
// down the same corridor twice.
//
// WHY THE PAIRING IS A CONVENTION, AND SAYS SO
// Odd-even pairing - (1,2), (3,4), (5,6) - is how the chains we hold number
// their shelving, but it is a convention and not a measurement. A store that
// numbers differently will pair wrongly until somebody maps it, and a
// contributor pinning both faces at one corridor is the evidence that
// settles it. Every bay therefore reports how it was decided.
// ============================================================

/** Split "AP11" into its run prefix and number. Null when it is not numbered. */
function parseAisle(label) {
  if (label === null || label === undefined) return null;
  const s = String(label).trim().toUpperCase();
  const m = s.match(/^([A-Z]*)\s*(\d+)$/);
  if (!m) return null;
  return { prefix: m[1], number: parseInt(m[2], 10), label: s };
}

/**
 * Sort aisle labels the way a shopper reads them: A1, A2, ... A9, A10.
 *
 * Plain string sort gives A1, A10, A11, A2 - and the API was returning
 * A2, A3, ... A25, A1, A26, which is neither sequential nor positional.
 * Unnumbered labels ("Specialty Cheese") keep their order at the end.
 */
function sortAisles(labels) {
  const parsed = (labels || []).map((l, i) => ({ l, i, p: parseAisle(l) }));
  parsed.sort((a, b) => {
    if (!a.p && !b.p) return a.i - b.i;
    if (!a.p) return 1;
    if (!b.p) return -1;
    if (a.p.prefix !== b.p.prefix) return a.p.prefix < b.p.prefix ? -1 : 1;
    return a.p.number - b.p.number;
  });
  return parsed.map((x) => x.l);
}

/** The corridor an aisle face belongs to: A1 and A2 both give "A1|A2". */
function bayOf(label) {
  const p = parseAisle(label);
  if (!p) return null;
  // (1,2) (3,4) (5,6): the odd number names the bay's first face.
  const low = p.number % 2 === 1 ? p.number : p.number - 1;
  return `${p.prefix}${low}|${p.prefix}${low + 1}`;
}

/**
 * Group aisle faces into the corridors they belong to.
 *
 * @param {string[]} labels
 * @returns {Array<{bay, prefix, low, faces, facesSeen, pairing}>}
 *   facesSeen 2 means both sides are in the catalogue; 1 means only one is,
 *   which is normal - a store holds no products on the other face, or we
 *   have simply never priced it.
 */
function groupIntoBays(labels) {
  const bays = new Map();
  for (const label of sortAisles(labels)) {
    const key = bayOf(label);
    if (!key) continue;
    const p = parseAisle(label);
    if (!bays.has(key)) {
      bays.set(key, {
        bay: key,
        prefix: p.prefix,
        low: p.number % 2 === 1 ? p.number : p.number - 1,
        faces: [],
        // Odd-even is how these chains number shelving; a contributor who
        // pins both faces at one corridor is what turns it into a fact.
        pairing: 'convention',
      });
    }
    bays.get(key).faces.push(label);
  }
  return [...bays.values()]
    .map((b) => ({ ...b, facesSeen: b.faces.length }))
    .sort((a, b) => (a.prefix < b.prefix ? -1 : a.prefix > b.prefix ? 1 : a.low - b.low));
}

/**
 * Place bays nobody has pinned, between the ones somebody has.
 *
 * A contributor who maps A1|A2 and A5|A6 but walks past A3|A4 has still told
 * us where A3|A4 is: between them, in number order. Leaving it off the plan
 * entirely would be throwing away what the numbering already says - and the
 * shopper would see a hole in the map where a real corridor stands.
 *
 * Interpolated bays are marked `inferred`, never passed off as walked.
 *
 * @param {Array<{bay:string, position:number}>} pinned  bays with positions
 * @param {string[]} allBays  every bay the store is known to have, in order
 */
function interpolateBays(pinned, allBays) {
  const known = new Map((pinned || []).filter((p) => p && p.bay).map((p) => [p.bay, p.position]));
  const ordered = allBays || [];
  const out = [];

  for (let i = 0; i < ordered.length; i += 1) {
    const bay = ordered[i];
    if (known.has(bay)) {
      out.push({ bay, position: known.get(bay), source: 'pinned' });
      continue;
    }
    // Nearest pinned bay on each side, by position in the number sequence.
    let before = null;
    for (let j = i - 1; j >= 0; j -= 1) {
      if (known.has(ordered[j])) { before = { at: j, pos: known.get(ordered[j]) }; break; }
    }
    let after = null;
    for (let j = i + 1; j < ordered.length; j += 1) {
      if (known.has(ordered[j])) { after = { at: j, pos: known.get(ordered[j]) }; break; }
    }

    if (before && after) {
      // Share the gap evenly across the bays nobody pinned.
      const span = after.pos - before.pos;
      const steps = after.at - before.at;
      out.push({
        bay,
        position: Number((before.pos + (span * (i - before.at)) / steps).toFixed(3)),
        source: 'inferred',
      });
    } else if (before) {
      // Past the last pin: keep stepping by the spacing we have seen.
      out.push({ bay, position: Number((before.pos + (i - before.at)).toFixed(3)), source: 'inferred' });
    } else if (after) {
      out.push({ bay, position: Number((after.pos - (after.at - i)).toFixed(3)), source: 'inferred' });
    } else {
      // Nothing pinned anywhere: the numbering is all we have.
      out.push({ bay, position: i, source: 'unplaced' });
    }
  }
  return out;
}

/**
 * Every bay a store's numbering IMPLIES, not only the ones we hold stock for.
 *
 * WHY THIS EXISTS
 * groupIntoBays only knows the aisle faces that appear in the catalogue, and
 * the catalogue only holds a face once something has been priced in it. Store
 * 100 reaches A31 but holds 26 A-numbers, so A14 and A24 are simply absent -
 * and a contributor standing in front of A14 had no button to tap. The
 * corridor is there; our price data is what is missing.
 *
 * WHY IT CANNOT INVENT SHELVING
 * The ladder stops at the HIGHEST number the catalogue already knows for each
 * prefix. If a store reaches A31 then A33 is never offered, so a mistyped tap
 * cannot conjure a run that does not exist - the bound is the store's own
 * data, not the contributor's typing. A gap bay is marked `gap` and carries
 * facesSeen 0, so nothing downstream can mistake it for a priced aisle.
 *
 * @returns the same shape as groupIntoBays, plus:
 *   source        'catalogue' (we hold stock on at least one face) | 'gap'
 *   impliedFaces  the aisle numbers this bay covers, catalogued or not
 */
function ladderBays(labels) {
  const have = groupIntoBays(labels);
  const byPrefix = new Map();
  for (const b of have) {
    if (!byPrefix.has(b.prefix)) byPrefix.set(b.prefix, { max: 0, bays: new Map() });
    const g = byPrefix.get(b.prefix);
    g.bays.set(b.low, b);
    if (b.low + 1 > g.max) g.max = b.low + 1;
  }

  const out = [];
  const prefixes = [...byPrefix.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  for (const prefix of prefixes) {
    const g = byPrefix.get(prefix);
    const span = Math.ceil(g.max / 2);

    // TWO GUARDS, AND BOTH WERE EARNED BY REAL DATA.
    //
    // DENSITY. Filling 1..max is only safe where the catalogue already covers
    // most of a run. Store 100 holds 15 of 16 A-bays, so the one hole is
    // plainly an unpriced corridor - but it holds 6 F-bays reaching F34 and 4
    // H-bays reaching H31, where those numbers are far likelier to be section
    // codes than a run starting at 1. Filling those conjured 23 corridors.
    const dense = g.bays.size >= 3 && g.bays.size / span >= 0.6;

    // GAP LENGTH. Density alone is not enough. Store 100's J aisles run
    // J1-J9, J14, J15 and then J26 - dense enough to pass - and filling it
    // invented J17 through J23. One missing bay between priced ones is an
    // unpriced corridor; four in a row means the far number is a one-off
    // label, not four aisles we somehow never saw.
    const MAX_GAP_RUN = 2;

    // Work out which gaps are short enough to fill BEFORE emitting anything,
    // so the loop below has no index arithmetic to get wrong.
    const fillable = new Set();
    if (dense) {
      for (let low = 1; low <= g.max; low += 2) {
        if (g.bays.has(low)) continue;
        let run = [];
        let k = low;
        while (k <= g.max && !g.bays.has(k)) { run.push(k); k += 2; }
        if (run.length <= MAX_GAP_RUN) run.forEach((n) => fillable.add(n));
        low = k - 2;                       // skip past the run just measured
      }
    }

    for (let low = 1; low <= g.max; low += 2) {
      const impliedFaces = [`${prefix}${low}`, `${prefix}${low + 1}`];
      const known = g.bays.get(low);
      if (known) {
        out.push({ ...known, source: 'catalogue', impliedFaces });
      } else if (fillable.has(low)) {
        out.push({
          bay: `${prefix}${low}|${prefix}${low + 1}`,
          prefix,
          low,
          faces: [],
          facesSeen: 0,
          pairing: 'convention',
          source: 'gap',
          impliedFaces,
        });
      }
    }
  }
  return out;
}

module.exports = {
  parseAisle, sortAisles, bayOf, groupIntoBays, interpolateBays, ladderBays,
};
