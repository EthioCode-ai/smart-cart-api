// src/utils/layoutAssembly.js
// ============================================================
// Turns shoppers' walks into a store layout.
//
// A contribution is one walk: an ordered list of stops, each an aisle or a
// landmark, in the order the contributor passed them, with which side of the
// walkway it was on. One tap per stop - no typing, no camera, no indoor GPS.
//
//   [ {kind:'landmark', ref:'main_entrance', wall:'front'},
//     {kind:'aisle', ref:'AP1', side:'left'},
//     {kind:'zone',  ref:'produce', wall:'right'},
//     {kind:'aisle', ref:'AP3', side:'left'},
//     {kind:'landmark', ref:'bakery_counter', side:'right'},
//     {kind:'zone',  ref:'dairy', wall:'back'},
//     {kind:'aisle', ref:'A19', side:'right'}, ... ]
//
// THREE KINDS OF STOP, NOT TWO
//   aisle    - a numbered run in the grid, ordered, left or right of the walkway
//   landmark - a point: the entrance, the pharmacy counter, the restrooms
//   lane     - a walkway CROSSING the runs: how you get from the front of
//              the shop to the back without walking an aisle end to end
//   zone     - an AREA with no aisle number: Dairy along the back wall,
//              Women's Clothing, Electronics. A Supercenter and a Target are
//              mostly zones by floor area, and store_aisles cannot hold them.
//
// THE WALL DIMENSION
// An order with left/right sides describes ONE walkway. A real Supercenter is
// a loop around the outer edges with a grid inside it, so each stop also
// carries which outer edge it sits on: front, back, left, right, or centre for
// the interior. This is what makes Dairy's back wall expressible, and it has a
// routing consequence - a back-wall department is reached from the far end of
// any centre aisle, so a route can cut to it instead of walking the sequence.
// Walls are voted on exactly like sides, and a stop nobody recorded a wall for
// comes back with wall:null rather than a guess; storeZones.applyPresumedWalls
// fills the format's convention in afterwards and labels it as one.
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

// Mirrors storeZones.WALLS. Duplicated rather than imported so this module
// stays free of store-format knowledge: it assembles walks, it does not know
// what a Supercenter is.
const WALLS = ['front', 'back', 'left', 'right', 'centre'];

const median = (nums) => {
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * The nearest aisle to a landmark or zone.
 *
 * A plain majority vote is wrong here. If one walk meets Produce one stop from
 * AP1 and another meets it three stops from A19, both have one vote and the
 * tie breaks alphabetically to A19 - telling the shopper "Produce, near aisle
 * A19" when AP1 is the aisle beside it. So votes are counted first and ties
 * broken by the closest sighting, not by name.
 */
function nearestAisle(entries) {
  if (!entries || entries.length === 0) return null;
  const agg = new Map();
  for (const { ref, dist } of entries) {
    const cur = agg.get(ref) || { count: 0, best: Infinity };
    agg.set(ref, { count: cur.count + 1, best: Math.min(cur.best, dist) });
  }
  return [...agg.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[1].best - b[1].best || a[0].localeCompare(b[0]))[0][0];
}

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

const KINDS = ['aisle', 'landmark', 'zone', 'lane'];

// An aisle has two ends and the model used to treat it as a dot. Which end a
// shopper stands at is what makes a serpentine route possible - down 19, up
// 21, down 23 - instead of trudging back to the front after every aisle.
//   near - the end the shopper met first on this walk
//   far  - the other end, after walking its length
const ENDS = ['near', 'far'];

/**
 * The identity of a lane: the two runs it separates, as "A1|B1".
 *
 * Returns null when there is no aisle on either side of it - a lane crossed
 * with nothing tapped around it cannot be placed, and inventing an identity
 * for it would merge unrelated lanes together.
 */
function laneIdentity(path, i) {
  let before = null;
  for (let j = i - 1; j >= 0; j -= 1) { if (path[j].kind === 'aisle') { before = path[j].ref; break; } }
  let after = null;
  for (let j = i + 1; j < path.length; j += 1) { if (path[j].kind === 'aisle') { after = path[j].ref; break; } }
  if (!before && !after) return null;
  return [before, after].filter(Boolean).join('|');
}

function normalisePath(path) {
  if (!Array.isArray(path)) return [];
  return path
    .filter((s) => s && typeof s.ref === 'string' && s.ref.trim())
    .map((s) => {
      const kind = KINDS.includes(s.kind) ? s.kind : 'aisle';
      return {
        kind,
        // Aisle numbers are upper-case (A19, AP1); landmark and zone keys are
        // lower-case slugs matching storeLandmarks and storeZones.
        ref: kind === 'aisle' ? String(s.ref).trim().toUpperCase() : String(s.ref).trim().toLowerCase(),
        side: ['left', 'right', 'front', 'back'].includes(s.side) ? s.side : null,
        wall: WALLS.includes(s.wall) ? s.wall : null,
        end: ENDS.includes(s.end) ? s.end : null,
      };
    });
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
      // A LANE IS IDENTIFIED BY WHAT IT DIVIDES, NOT BY ITS NAME.
      // A wide shop has two or three lanes cutting the grid. Keyed on the
      // name a contributor tapped, all of them collapsed into one entry:
      // three lanes crossed, one recorded, the other two silently lost and
      // nothing but a 0.33 agreement score to show for it. The pair of runs
      // either side is geometric and contributor-independent, so two people
      // crossing the same lane agree without having to name it the same.
      let identity = stop.ref;
      if (stop.kind === 'lane') {
        const pair = laneIdentity(walk.path, i);
        if (pair) identity = pair;
      }
      const key = `${stop.kind}|${identity}`;
      if (!stops.has(key)) stops.set(key, { kind: stop.kind, ref: identity, fractions: [], sides: [], walls: [], near: [], users: new Set(), ends: { near: [], far: [] }, between: [], connects: [], names: [] });
      if (stop.kind === 'lane') stops.get(key).names.push(stop.ref);
      const e = stops.get(key);
      // A single-stop walk carries no ordering information; score it mid-walk
      // rather than letting it claim position 0 and outrank real sequences.
      e.fractions.push(n === 1 ? 0.5 : i / (n - 1));
      if (stop.side) e.sides.push(stop.side);
      if (stop.wall) e.walls.push(stop.wall);
      // Score each end where it was actually met, so an aisle becomes a run
      // with two positions rather than one averaged midpoint.
      if (stop.end) e.ends[stop.end].push(n === 1 ? 0.5 : i / (n - 1));
      if (walk.userId) e.users.add(walk.userId);

      // A lane (the cross-aisle, Walmart's Action Alley) is a CONNECTOR: it runs
      // perpendicular to the shelving
      // and divides one run from the next, which is how a shopper crosses
      // from the front of the shop to the back without walking an aisle end
      // to end. What identifies it is the pair of runs it separates, so we
      // record the nearest aisle on each side of it in this walk.
      if (stop.kind === 'lane') {
        let before = null;
        for (let j = i - 1; j >= 0; j -= 1) { if (walk.path[j].kind === 'aisle') { before = walk.path[j].ref; break; } }
        let after = null;
        for (let j = i + 1; j < n; j += 1) { if (walk.path[j].kind === 'aisle') { after = walk.path[j].ref; break; } }
        if (before || after) e.between.push([before, after].filter(Boolean).join('|'));
        // The walls on either side of it in the walk are the ones it links.
        const wallsSeen = [];
        for (let j = i - 1; j >= 0; j -= 1) { if (walk.path[j].wall) { wallsSeen.push(walk.path[j].wall); break; } }
        for (let j = i + 1; j < n; j += 1) { if (walk.path[j].wall) { wallsSeen.push(walk.path[j].wall); break; } }
        const link = [...new Set(wallsSeen)].sort();
        if (link.length === 2) e.connects.push(link.join('|'));
      }
      if (stop.kind === 'landmark' || stop.kind === 'zone' || stop.kind === 'lane') {
        // Nearest aisle in the same walk, for "Pharmacy, past aisle 20".
        let best = null; let bestDist = Infinity;
        walk.path.forEach((other, j) => {
          if (other.kind !== 'aisle') return;
          const d = Math.abs(j - i);
          if (d < bestDist) { bestDist = d; best = other.ref; }
        });
        if (best) e.near.push({ ref: best, dist: bestDist });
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
  const zones = [];
  const lanes = [];
  // ref -> wall, so the caller can ask "what is on the back wall of this store"
  // without walking three arrays.
  const byWall = { front: [], back: [], left: [], right: [], centre: [], unknown: [] };

  scored.forEach((e, index) => {
    const side = majority(e.sides);
    const wall = majority(e.walls);
    const position = index + 1;
    byWall[wall.value || 'unknown'].push(e.ref);

    const common = {
      position_index: position,
      side: side.value,
      sideAgreement: Number(side.agreement.toFixed(2)),
      wall: wall.value,
      wallAgreement: Number(wall.agreement.toFixed(2)),
      seenIn: e.seenIn,
      contributors: e.users.size,
    };

    if (e.kind === 'aisle') {
      // An aisle is a RUN, not a dot. The span is where it was met at its
      // widest; nearEnd/farEnd are the two ends when a contributor said which
      // they were standing at. entryEnd is the end walks tend to reach first,
      // which is the end a route should send someone in by.
      const nearAt = e.ends.near.length ? median(e.ends.near) : null;
      const farAt = e.ends.far.length ? median(e.ends.far) : null;
      let entryEnd = null;
      if (nearAt !== null && farAt !== null) entryEnd = nearAt <= farAt ? 'near' : 'far';
      else if (nearAt !== null) entryEnd = 'near';
      else if (farAt !== null) entryEnd = 'far';
      aisles.push({
        aisle_number: e.ref,
        ...common,
        spanFrom: Number(Math.min(...e.fractions).toFixed(2)),
        spanTo: Number(Math.max(...e.fractions).toFixed(2)),
        nearEndAt: nearAt === null ? null : Number(nearAt.toFixed(2)),
        farEndAt: farAt === null ? null : Number(farAt.toFixed(2)),
        entryEnd,
        endsSeen: e.ends.near.length + e.ends.far.length,
      });
    } else if (e.kind === 'lane') {
      const between = majority(e.between);
      const connects = majority(e.connects);
      lanes.push({
        // Derived: the pair of runs it divides, e.g. "A1|B1".
        ref: e.ref,
        // What contributors called it, for display only.
        label: majority(e.names).value,
        ...common,
        // The two runs it divides, e.g. ['A1','B1'].
        between: between.value ? between.value.split('|') : [],
        betweenAgreement: Number(between.agreement.toFixed(2)),
        // The two edges it links, e.g. ['back','front'] - this is the
        // shortcut a route can take instead of going round the perimeter.
        connects: connects.value ? connects.value.split('|') : [],
        near_aisle: nearestAisle(e.near),
      });
    } else if (e.kind === 'zone') {
      // A zone is a RUN, not a point: Dairy spans the back wall. Reporting the
      // earliest and latest fraction it was ever met at lets the map draw it as
      // a band rather than a dot, which a single position_index cannot.
      zones.push({
        zone_key: e.ref,
        ...common,
        spanFrom: Number(Math.min(...e.fractions).toFixed(2)),
        spanTo: Number(Math.max(...e.fractions).toFixed(2)),
        near_aisle: nearestAisle(e.near),
      });
    } else {
      landmarks.push({
        entrance_type: e.ref,
        ...common,
        near_aisle: nearestAisle(e.near),
      });
    }
  });

  const contributors = new Set();
  list.forEach((w) => { if (w.userId) contributors.add(w.userId); });

  return {
    aisles,
    landmarks,
    zones,
    // Lanes: connectors cutting across the runs. A route may take one to
    // reach the back wall directly instead of walking the aisle grid.
    lanes,
    byWall,
    // The outer edges a shopper actually walked. Empty until someone records a
    // wall, which is the honest answer for every store we hold today.
    wallsObserved: WALLS.filter((w) => byWall[w].length > 0),
    walkCount: list.length,
    contributorCount: contributors.size,
  };
}

module.exports = { assembleLayout, normalisePath, majority, nearestAisle, WALLS, KINDS, ENDS };
