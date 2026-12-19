// src/utils/layoutGraph.js
// ============================================================
// Turning an assembled layout into something a shopper can be walked through.
//
// WHY A GRAPH AND NOT A SORTED LIST
// routeOrder sorts a basket by aisle. That is useful and it is not
// navigation: it cannot say which END of an aisle to go in by, it cannot use
// a lane as a shortcut, and it has no idea which door you came in. All three
// are the difference between "aisle 26" and "down to the back wall, along to
// your right, milk is at the far end of 26".
//
// THE SHAPE OF A SHOP
//
//              FRONT - doors and tills
//     ┌────────────────────────────────────────┐
//     │  ···············front walkway········  │
//     │   A1.front    Lane.front    B1.front   │
//     │      ╷            ║            ╷       │
//     │     A1            ║           B1       │
//     │      ╵            ║            ╵       │
//     │   A1.back     Lane.back     B1.back    │
//     │  ···············back walkway·········  │
//     └────────────────────────────────────────┘
//              BACK WALL - dairy, meat, deli
//
// Every run has two ends. The walkways join the ends along the front and
// along the back. A lane is a rung between the two walkways in the MIDDLE of
// the shop, which is the only reason a shopper does not have to walk out to
// the edge to cross over. Without lanes the graph is a ladder with rungs only
// at its two extremes.
//
// WHAT IS REAL AND WHAT IS A CONSTANT
// The topology is observed: which runs exist, which ends they have, which
// lanes join them, in what order. The COSTS are a convention - we hold no
// metres - so one aisle-width of lateral travel is 1 and walking a run end to
// end is AISLE_TRAVERSAL. Changing them changes which route wins; it does not
// change the shape of the shop. Callers are told so.
// ============================================================

// A shop is deeper than one aisle is wide, so crossing a run costs more than
// stepping sideways to the next one. Three is a guess, and a tunable one.
const AISLE_TRAVERSAL = 3;

// WHY A LANE IS CHEAPER THAN AN AISLE OF THE SAME DEPTH
// Both cross the shop front to back, so geometrically they are the same
// distance - and if they cost the same, a lane is worth nothing and the
// router never prefers one. What makes it a shortcut is that it is EMPTY: no
// shelves to squeeze past, nobody stopped with a trolley, no reason to slow
// down and look. That is the whole reason shops build them, and it is why
// the cost is lower rather than the distance shorter.
const LANE_TRAVERSAL = 2;

const nodeId = (kind, ref, end) => `${kind}:${ref}:${end}`;

/**
 * Build a walkable graph from an assembled layout.
 *
 * @param {object} layout  assembleLayout() output (aisles, lanes, landmarks)
 * @param {object} [opts]
 * @param {number} [opts.aisleTraversal]
 * @returns {{nodes: Map, edges: Map, aisleTraversal: number, costsAreConvention: true}}
 */
function buildGraph(layout, opts = {}) {
  const aisleTraversal = opts.aisleTraversal ?? AISLE_TRAVERSAL;
  const laneTraversal = opts.laneTraversal ?? LANE_TRAVERSAL;
  const nodes = new Map();   // id -> { id, kind, ref, end, at }
  const edges = new Map();   // id -> [{ to, cost, how }]

  const addNode = (kind, ref, end, at) => {
    const id = nodeId(kind, ref, end);
    if (!nodes.has(id)) nodes.set(id, { id, kind, ref, end, at });
    return id;
  };
  const link = (a, b, cost, how) => {
    if (!edges.has(a)) edges.set(a, []);
    if (!edges.has(b)) edges.set(b, []);
    edges.get(a).push({ to: b, cost, how });
    edges.get(b).push({ to: a, cost, how });
  };

  // ── Runs: two ends each, joined by their own length ──────────────
  for (const a of layout.aisles || []) {
    const at = a.position_index;
    const f = addNode('aisle', a.aisle_number, 'front', at);
    const b = addNode('aisle', a.aisle_number, 'back', at);
    link(f, b, aisleTraversal, `walk the length of aisle ${a.aisle_number}`);
  }

  // ── Lanes: a rung between the two walkways, mid-shop ─────────────
  for (const l of layout.lanes || []) {
    const at = l.position_index;
    const f = addNode('lane', l.ref, 'front', at);
    const b = addNode('lane', l.ref, 'back', at);
    link(f, b, laneTraversal, `cut through the lane between ${(l.between || []).join(' and ') || 'the runs'}`);
  }

  // ── The two walkways: join neighbouring ends along each edge ─────
  for (const end of ['front', 'back']) {
    const along = [...nodes.values()]
      .filter((n) => n.end === end && typeof n.at === 'number')
      .sort((x, y) => x.at - y.at);
    for (let i = 0; i + 1 < along.length; i += 1) {
      const a = along[i]; const b = along[i + 1];
      // Lateral cost is how many runs apart they are.
      link(a.id, b.id, Math.max(1, Math.abs(b.at - a.at)), `along the ${end} of the store`);
    }
  }

  // ── Doors: a shopper starts at one, on the front walkway ─────────
  for (const d of layout.landmarks || []) {
    if (!/entrance/.test(d.entrance_type || '')) continue;
    const at = d.position_index;
    const id = addNode('door', d.entrance_type, 'front', at);
    // Join it to the nearest front node, which is what "you come in beside
    // aisle 3" actually means.
    const front = [...nodes.values()]
      .filter((n) => n.end === 'front' && n.kind !== 'door' && typeof n.at === 'number');
    if (front.length) {
      const nearest = front.reduce((best, n) =>
        Math.abs(n.at - at) < Math.abs(best.at - at) ? n : best);
      link(id, nearest.id, Math.max(1, Math.abs(nearest.at - at)), 'from the entrance');
    }
  }

  return { nodes, edges, aisleTraversal, laneTraversal, costsAreConvention: true };
}

/** Dijkstra from one node to every other. */
function distancesFrom(graph, startId) {
  const dist = new Map([[startId, 0]]);
  const prev = new Map();
  const seen = new Set();
  const queue = [startId];

  while (queue.length) {
    // Small graphs: a linear scan beats the complexity of a heap here.
    let bi = 0;
    for (let i = 1; i < queue.length; i += 1) {
      if ((dist.get(queue[i]) ?? Infinity) < (dist.get(queue[bi]) ?? Infinity)) bi = i;
    }
    const cur = queue.splice(bi, 1)[0];
    if (seen.has(cur)) continue;
    seen.add(cur);

    for (const e of graph.edges.get(cur) || []) {
      const alt = (dist.get(cur) ?? Infinity) + e.cost;
      if (alt < (dist.get(e.to) ?? Infinity)) {
        dist.set(e.to, alt);
        prev.set(e.to, { from: cur, how: e.how });
        queue.push(e.to);
      }
    }
  }
  return { dist, prev };
}

/** Rebuild the steps taken to reach a node. */
function pathTo(prev, target) {
  const steps = [];
  let cur = target;
  while (prev.has(cur)) {
    const p = prev.get(cur);
    steps.unshift({ to: cur, how: p.how });
    cur = p.from;
  }
  return steps;
}

/**
 * Walk a basket through the shop, starting at a door.
 *
 * Greedy nearest-neighbour: from where you are, go to the closest aisle you
 * still need. Optimal ordering is a travelling-salesman problem and not worth
 * solving against costs that are themselves a convention - the win here is
 * using the real topology, and greedy already takes the lanes and picks the
 * nearer end of each run.
 *
 * @param {object} graph
 * @param {string} startNodeId  e.g. 'door:grocery_entrance:front'
 * @param {string[]} aisleRefs  aisles the basket needs
 */
function routeThrough(graph, startNodeId, aisleRefs) {
  const need = new Set((aisleRefs || []).filter((r) =>
    graph.nodes.has(nodeId('aisle', r, 'front')) || graph.nodes.has(nodeId('aisle', r, 'back'))));

  const legs = [];
  let at = graph.nodes.has(startNodeId) ? startNodeId : null;
  if (!at) {
    return { legs: [], unreachable: [...need], startedAt: null, costsAreConvention: true };
  }

  const unreachable = [];
  while (need.size) {
    const { dist, prev } = distancesFrom(graph, at);
    let best = null;
    for (const ref of need) {
      for (const end of ['front', 'back']) {
        const id = nodeId('aisle', ref, end);
        const d = dist.get(id);
        if (d === undefined) continue;
        if (!best || d < best.cost) best = { ref, end, id, cost: d };
      }
    }
    if (!best) { unreachable.push(...need); break; }

    legs.push({
      aisle: best.ref,
      // Which END to go in by - the thing a sorted list can never tell you.
      enterAt: best.end,
      cost: Number(best.cost.toFixed(2)),
      steps: pathTo(prev, best.id).map((s) => s.how).filter((h, i, arr) => h !== arr[i - 1]),
    });
    need.delete(best.ref);
    // You come out of a run at its other end, which is what makes the next
    // leg cheap and the whole walk serpentine.
    at = nodeId('aisle', best.ref, best.end === 'front' ? 'back' : 'front');
    if (!graph.nodes.has(at)) at = best.id;
  }

  return {
    legs,
    unreachable,
    startedAt: startNodeId,
    totalCost: Number(legs.reduce((a, l) => a + l.cost, 0).toFixed(2)),
    // The order is real; the distances behind it are a convention.
    costsAreConvention: true,
  };
}

module.exports = { buildGraph, routeThrough, distancesFrom, nodeId, AISLE_TRAVERSAL, LANE_TRAVERSAL };
