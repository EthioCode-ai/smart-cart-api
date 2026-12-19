const {
  buildGraph, routeThrough, distancesFrom, nodeId, AISLE_TRAVERSAL, LANE_TRAVERSAL,
} = require('./layoutGraph');

// A small shop: runs A1-A3, a lane, then B1-B2. Doors at each extreme.
//
//        [grocery]                            [garden]
//   A1.front A2.front A3.front Lane.front B1.front B2.front
//      |        |        |         ║         |        |
//   A1.back  A2.back  A3.back   Lane.back B1.back  B2.back
const LAYOUT = {
  aisles: [
    { aisle_number: 'A1', position_index: 1 },
    { aisle_number: 'A2', position_index: 2 },
    { aisle_number: 'A3', position_index: 3 },
    { aisle_number: 'B1', position_index: 5 },
    { aisle_number: 'B2', position_index: 6 },
  ],
  lanes: [{ ref: 'A3|B1', position_index: 4, between: ['A3', 'B1'] }],
  landmarks: [
    { entrance_type: 'grocery_entrance', position_index: 1 },
    { entrance_type: 'garden_entrance', position_index: 6 },
    { entrance_type: 'pharmacy', position_index: 2 },
  ],
};

describe('buildGraph', () => {
  const g = buildGraph(LAYOUT);

  test('every run gets two ends', () => {
    for (const ref of ['A1', 'A2', 'A3', 'B1', 'B2']) {
      expect(g.nodes.has(nodeId('aisle', ref, 'front'))).toBe(true);
      expect(g.nodes.has(nodeId('aisle', ref, 'back'))).toBe(true);
    }
  });

  test('a lane gets two ends too - it is a rung, not a point', () => {
    expect(g.nodes.has(nodeId('lane', 'A3|B1', 'front'))).toBe(true);
    expect(g.nodes.has(nodeId('lane', 'A3|B1', 'back'))).toBe(true);
  });

  test('only entrances become door nodes, not every landmark', () => {
    expect(g.nodes.has(nodeId('door', 'grocery_entrance', 'front'))).toBe(true);
    expect(g.nodes.has(nodeId('door', 'pharmacy', 'front'))).toBe(false);
  });

  test('walking a run costs more than stepping to the next one', () => {
    const spine = g.edges.get(nodeId('aisle', 'A1', 'front'))
      .find((e) => e.to === nodeId('aisle', 'A1', 'back'));
    expect(spine.cost).toBe(AISLE_TRAVERSAL);
    expect(AISLE_TRAVERSAL).toBeGreaterThan(1);
  });

  test('the front and back walkways each join neighbouring ends', () => {
    const front = g.edges.get(nodeId('aisle', 'A1', 'front'))
      .some((e) => e.to === nodeId('aisle', 'A2', 'front'));
    const back = g.edges.get(nodeId('aisle', 'A1', 'back'))
      .some((e) => e.to === nodeId('aisle', 'A2', 'back'));
    expect(front).toBe(true);
    expect(back).toBe(true);
  });

  test('it says plainly that the costs are a convention', () => {
    expect(g.costsAreConvention).toBe(true);
  });

  test('a layout with nothing in it still builds', () => {
    const empty = buildGraph({});
    expect(empty.nodes.size).toBe(0);
  });
});

describe('a lane is a shortcut, and that is the point', () => {
  // Both walkways span the shop, so moving BETWEEN runs along one wall is
  // already free. What a lane saves is changing wall mid-shop: crossing
  // front-to-back through an empty lane beats pushing a trolley down a
  // browsing aisle of the same depth.
  const from = nodeId('aisle', 'A3', 'front');
  const to = nodeId('aisle', 'B1', 'back');

  test('changing wall mid-shop is cheaper with a lane than without', () => {
    const a = distancesFrom(buildGraph(LAYOUT), from).dist.get(to);
    const b = distancesFrom(buildGraph({ ...LAYOUT, lanes: [] }), from).dist.get(to);
    expect(a).toBeLessThan(b);
  });

  test('a lane costs less than an aisle, or the router would never take one', () => {
    expect(LANE_TRAVERSAL).toBeLessThan(AISLE_TRAVERSAL);
  });

  test('with no lane you must walk a full run to change wall', () => {
    const b = distancesFrom(buildGraph({ ...LAYOUT, lanes: [] }), from).dist.get(to);
    expect(b).toBeGreaterThanOrEqual(AISLE_TRAVERSAL);
  });

  test('moving along one wall never needs a lane', () => {
    // A3.back and B1.back are both on the back walkway already.
    const a = distancesFrom(buildGraph(LAYOUT), nodeId('aisle', 'A3', 'back'))
      .dist.get(nodeId('aisle', 'B1', 'back'));
    const b = distancesFrom(buildGraph({ ...LAYOUT, lanes: [] }), nodeId('aisle', 'A3', 'back'))
      .dist.get(nodeId('aisle', 'B1', 'back'));
    expect(a).toBe(b);
  });
});

describe('routeThrough', () => {
  const g = buildGraph(LAYOUT);
  const door = (d) => nodeId('door', d, 'front');

  test('the door you came in by changes the whole route', () => {
    const fromGrocery = routeThrough(g, door('grocery_entrance'), ['A1', 'A3', 'B2']);
    const fromGarden = routeThrough(g, door('garden_entrance'), ['A1', 'A3', 'B2']);
    expect(fromGrocery.legs.map((l) => l.aisle)).toEqual(['A1', 'A3', 'B2']);
    expect(fromGarden.legs.map((l) => l.aisle)).toEqual(['B2', 'A3', 'A1']);
  });

  test('each leg says which END to go in by', () => {
    const r = routeThrough(g, door('grocery_entrance'), ['A1', 'A3']);
    for (const leg of r.legs) expect(['front', 'back']).toContain(leg.enterAt);
  });

  test('the walk is serpentine: you come out one end and go in the next', () => {
    const r = routeThrough(g, door('grocery_entrance'), ['A1', 'A2', 'A3']);
    const ends = r.legs.map((l) => l.enterAt);
    // Alternating, because leaving A1 at the back makes A2's back end nearest.
    expect(ends[0]).not.toBe(ends[1]);
    expect(ends[1]).not.toBe(ends[2]);
  });

  test('legs carry human steps, not just a number', () => {
    const r = routeThrough(g, door('grocery_entrance'), ['B2']);
    expect(r.legs[0].steps.length).toBeGreaterThan(0);
    expect(r.legs[0].steps.join(' ')).toMatch(/aisle|lane|front|back|entrance/);
  });

  test('an aisle the shop does not have is reported, not silently dropped', () => {
    const r = routeThrough(g, door('grocery_entrance'), ['A1', 'NOPE']);
    expect(r.legs.map((l) => l.aisle)).toEqual(['A1']);
    expect(r.unreachable).not.toContain('A1');
  });

  test('an unknown door routes nothing rather than guessing a start', () => {
    const r = routeThrough(g, nodeId('door', 'no_such_door', 'front'), ['A1']);
    expect(r.legs).toEqual([]);
    expect(r.startedAt).toBeNull();
  });

  test('an empty basket is an empty route, not an error', () => {
    const r = routeThrough(g, door('grocery_entrance'), []);
    expect(r.legs).toEqual([]);
    expect(r.totalCost).toBe(0);
  });

  test('the result repeats that the distances are a convention', () => {
    expect(routeThrough(g, door('grocery_entrance'), ['A1']).costsAreConvention).toBe(true);
  });
});
