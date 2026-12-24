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
//
// ANCHORED TO THE BUILDING, NOT TO THE WALKER.
// These were 'near' and 'far', meaning the end met first on that walk. That
// is not a definition of anything in the shop: enter by the Grocery door and
// A1.near is its front end, enter by Garden and A1.near is its BACK end. Two
// contributors then record the same word for opposite ends and the median
// blends contradictory positions into mush. The tills are always at the
// front, so every shopper can name these the same way.
const ENDS = ['front', 'back'];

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
        // WHERE THE SHOPPER PUT IT.
        // A fraction of the floor, 0..1, and only present when somebody
        // dragged the piece there. Everything else in this file DEDUCES a
        // position from the order stops were met in; this is the one field
        // that does not have to, so it outranks all of it.
        x: typeof s.x === 'number' && s.x >= 0 && s.x <= 1 ? s.x : null,
        y: typeof s.y === 'number' && s.y >= 0 && s.y <= 1 ? s.y : null,
        orientation: s.orientation === 'horizontal' ? 'horizontal'
          : s.orientation === 'vertical' ? 'vertical' : null,
        // HOW BIG THE SHOPPER DREW IT.
        // A multiplier on the kind's default box, not an absolute size: a
        // Meat & Seafood counter running the length of the back wall and a
        // Bank the size of a kiosk are both departments. Bounded because a
        // piece scaled past the floor is a drawing error, not an observation.
        size: typeof s.size === 'number' && s.size >= 0.5 && s.size <= 3 ? s.size : null,
        // WHICH WAY THE LABEL READS.
        // A counter standing against a side wall is 29 points across, so its
        // name has to run ALONG it - and which end it starts from is the
        // contributor's call, not a convention we can derive. Cosmetic, but
        // it is set by hand and so it has to survive, or setting it is a lie.
        labelTurn: ['up', 'down', 'flat'].includes(s.labelTurn) ? s.labelTurn : null,
        // HOW THIS STORE PAIRS ITS FACES.
        // Odd-even - (1,2), (3,4) - is the convention our chains use, and it
        // is only a convention. A store that numbers its shelving differently
        // pairs differently, and the shopper reading the sign is the one who
        // knows. Recorded as given so the pairing they entered is the pairing
        // they see again, instead of being silently re-derived.
        bay: typeof s.bay === 'string' && s.bay.trim()
          ? s.bay.trim().toUpperCase()
          : null,
      };
    });
}

/**
 * Put one walk's stops on the shared scale of the whole shop.
 *
 * A walk is scored as a fraction of ITSELF, which is right for the first
 * walk and wrong for every one after it. A shopper who maps only the dairy
 * corner scores its first aisle 0.0 - "the first aisle in the shop" - and
 * drags it to the front of the plan, reordering aisles nobody re-walked.
 * Measured: adding a 3-aisle partial walk moved A20 ahead of A15.
 *
 * So when stops in this walk ALREADY have known positions - pinned by an
 * earlier contributor, or by the entrance the walk started at - the walk is
 * stretched and shifted to line those up. Two anchors give a full fit; one
 * gives an origin to hang the walk from; none leaves it self-scored, which
 * is correct because nothing is yet known to disagree with.
 *
 * @param {number[]} local   fractions within this walk, 0..1
 * @param {Array<{at: number, known: number}>} fixed  local vs known position
 * @returns {{scores: number[], anchoredOn: number}}
 */
function anchorWalk(local, fixed) {
  if (!fixed || fixed.length === 0) return { scores: local, anchoredOn: 0 };

  if (fixed.length === 1) {
    // One anchor fixes WHERE the walk sits but not how much of the shop it
    // covers. Shifting alone is honest; stretching from one point would be
    // invention.
    const shift = fixed[0].known - fixed[0].at;
    return { scores: local.map((v) => v + shift), anchoredOn: 1 };
  }

  // Two or more: least-squares fit of local -> known, so a walk covering a
  // quarter of the shop occupies a quarter of the scale instead of all of it.
  const n = fixed.length;
  const mx = fixed.reduce((a, f) => a + f.at, 0) / n;
  const my = fixed.reduce((a, f) => a + f.known, 0) / n;
  let num = 0; let den = 0;
  for (const f of fixed) { num += (f.at - mx) * (f.known - my); den += (f.at - mx) ** 2; }
  // Anchors all at the same spot carry no scale; fall back to shifting.
  const slope = den === 0 ? 1 : num / den;
  const intercept = my - slope * mx;
  return { scores: local.map((v) => slope * v + intercept), anchoredOn: n };
}

/**
 * Assemble walks into positions.
 *
 * @param {Array<{path: Array, userId?: string}>} walks
 * @returns {{aisles: Array, landmarks: Array, walkCount: number, contributorCount: number}}
 *   aisles:    [{ aisle_number, position_index, side, sideAgreement, seenIn }]
 *   landmarks: [{ entrance_type, position_index, side, near_aisle, seenIn }]
 */
function assembleLayout(walks, opts) {
  const list = (Array.isArray(walks) ? walks : [])
    .map((w) => ({ path: normalisePath(w?.path), userId: w?.userId || null }))
    .filter((w) => w.path.length > 0);

  // ref -> { fractions:[], sides:[], neighbours:[] }
  // Positions already agreed for this store, as ref -> 0..1. Lets a later,
  // partial walk be placed against what is already known instead of
  // pretending it covers the whole shop.
  const anchors = (opts && opts.anchors) || {};
  const haveAnchors = Object.keys(anchors).length > 0;

  const stops = new Map();
  for (const walk of list) {
    const n = walk.path.length;

    // Score locally first, then stretch onto the shared scale.
    const local = walk.path.map((_, i) => (n === 1 ? 0.5 : i / (n - 1)));
    const fixed = [];
    if (haveAnchors) {
      walk.path.forEach((stop, i) => {
        const known = anchors[stop.ref];
        if (typeof known === 'number') fixed.push({ at: local[i], known });
      });
    }
    const { scores: walkScores, anchoredOn } = anchorWalk(local, fixed);
    walk.anchoredOn = anchoredOn;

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
      if (!stops.has(key)) stops.set(key, { kind: stop.kind, ref: identity, fractions: [], sides: [], walls: [], near: [], users: new Set(), ends: { front: [], back: [] }, between: [], connects: [], names: [], points: [], orientations: [], sizes: [], bays: [], labelTurns: [] });
      if (stop.kind === 'lane') stops.get(key).names.push(stop.ref);
      const e = stops.get(key);
      // A single-stop walk carries no ordering information; score it mid-walk
      // rather than letting it claim position 0 and outrank real sequences.
      e.fractions.push(walkScores[i]);
      if (stop.side) e.sides.push(stop.side);
      if (stop.wall) e.walls.push(stop.wall);
      // Score each end where it was actually met, so an aisle becomes a run
      // with two positions rather than one averaged midpoint.
      if (stop.end) e.ends[stop.end].push(walkScores[i]);
      if (stop.x !== null && stop.y !== null) e.points.push({ x: stop.x, y: stop.y });
      if (stop.orientation) e.orientations.push(stop.orientation);
      if (stop.size !== null) e.sizes.push(stop.size);
      if (stop.bay) e.bays.push(stop.bay);
      if (stop.labelTurn) e.labelTurns.push(stop.labelTurn);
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

    // The median of what people dragged it to. One contributor placing it
    // carelessly cannot drag the agreed spot far, and a stop nobody placed
    // reports null rather than a position invented from tap order.
    const placedAt = e.points.length
      ? { x: Number(median(e.points.map((q) => q.x)).toFixed(3)),
          y: Number(median(e.points.map((q) => q.y)).toFixed(3)),
          placedBy: e.points.length }
      : { x: null, y: null, placedBy: 0 };

    const common = {
      ...placedAt,
      orientation: majority(e.orientations).value,
      // Median, like the position: one contributor who stretched it cannot
      // drag the agreed size. Null means nobody resized it, so the client
      // draws the kind's default rather than a number we made up.
      size: e.sizes.length ? Number(median(e.sizes).toFixed(2)) : null,
      // Null means nobody told us, so the reader falls back to the odd-even
      // convention rather than to a pairing we invented.
      bay: majority(e.bays).value || null,
      // Null means nobody turned it, so the client picks by box shape rather
      // than being handed a direction we invented.
      labelTurn: majority(e.labelTurns).value || null,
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
      const frontAt = e.ends.front.length ? median(e.ends.front) : null;
      const backAt = e.ends.back.length ? median(e.ends.back) : null;
      // The end walks tend to reach first. Unlike the end names themselves
      // this IS walk-relative, and legitimately so: it describes how the
      // shop is usually approached, which is what a route wants to know.
      let entryEnd = null;
      if (frontAt !== null && backAt !== null) entryEnd = frontAt <= backAt ? 'front' : 'back';
      else if (frontAt !== null) entryEnd = 'front';
      else if (backAt !== null) entryEnd = 'back';
      aisles.push({
        aisle_number: e.ref,
        ...common,
        spanFrom: Number(Math.min(...e.fractions).toFixed(2)),
        spanTo: Number(Math.max(...e.fractions).toFixed(2)),
        frontEndAt: frontAt === null ? null : Number(frontAt.toFixed(2)),
        backEndAt: backAt === null ? null : Number(backAt.toFixed(2)),
        entryEnd,
        endsSeen: e.ends.front.length + e.ends.back.length,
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
    // How much of this plan is somewhere a person put it, rather than
    // somewhere the order of their taps implied.
    placedCount: scored.filter((e) => e.points.length > 0).length,
    // How many walks could be tied to what was already known. A store where
    // this stays 0 is being mapped by people whose walks never overlap, and
    // its plan is a guess stitched from unrelated fragments.
    anchoredWalks: list.filter((w) => w.anchoredOn > 0).length,
  };
}

module.exports = { assembleLayout, anchorWalk, normalisePath, majority, nearestAisle, WALLS, KINDS, ENDS };
