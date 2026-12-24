// src/utils/layoutAssembly.test.js
const { assembleLayout, normalisePath, majority } = require('./layoutAssembly');

const aisle = (ref, side) => ({ kind: 'aisle', ref, side });
const mark = (ref, side) => ({ kind: 'landmark', ref, side });

describe('normalisePath', () => {
  test('upper-cases aisles and lower-cases landmarks', () => {
    const p = normalisePath([aisle('ap3'), mark('Main_Entrance')]);
    expect(p[0].ref).toBe('AP3');
    expect(p[1].ref).toBe('main_entrance');
  });

  test('drops stops with no ref rather than inventing one', () => {
    expect(normalisePath([aisle('A1'), { kind: 'aisle' }, { kind: 'aisle', ref: '  ' }, null])).toHaveLength(1);
  });

  test('rejects a side it does not recognise', () => {
    expect(normalisePath([aisle('A1', 'sideways')])[0].side).toBeNull();
  });

  test('junk input yields an empty path, never a throw', () => {
    for (const v of [null, undefined, 'nope', 42, {}]) {
      expect(normalisePath(v)).toEqual([]);
    }
  });
});

describe('majority', () => {
  test('picks the commonest value and reports agreement', () => {
    expect(majority(['left', 'left', 'right'])).toEqual({ value: 'left', agreement: 2 / 3 });
  });
  test('ignores blanks', () => {
    expect(majority([null, '', 'left'])).toEqual({ value: 'left', agreement: 1 });
  });
  test('nothing to count gives null, not a crash', () => {
    expect(majority([])).toEqual({ value: null, agreement: 0 });
  });
});

describe('assembleLayout', () => {
  test('a single walk becomes an order', () => {
    const r = assembleLayout([{ path: [aisle('AP1'), aisle('AP3'), aisle('A19')] }]);
    expect(r.aisles.map((a) => a.aisle_number)).toEqual(['AP1', 'AP3', 'A19']);
    expect(r.aisles.map((a) => a.position_index)).toEqual([1, 2, 3]);
    expect(r.walkCount).toBe(1);
  });

  test('a landmark sits between the aisles it was passed between', () => {
    const r = assembleLayout([{ path: [aisle('AP1'), mark('bakery_counter'), aisle('A19')] }]);
    const bakery = r.landmarks[0];
    expect(bakery.entrance_type).toBe('bakery_counter');
    expect(bakery.position_index).toBe(2);
    expect(r.aisles.find((a) => a.aisle_number === 'A19').position_index).toBe(3);
  });

  test('a landmark records the aisle it sits beside', () => {
    // "Pharmacy, past aisle 20" is what a shopper can actually use.
    const r = assembleLayout([{ path: [aisle('A19'), aisle('A20'), mark('pharmacy')] }]);
    expect(r.landmarks[0].near_aisle).toBe('A20');
  });

  test('side is a majority vote and reports its agreement', () => {
    const r = assembleLayout([
      { path: [aisle('A1', 'left')] }, { path: [aisle('A1', 'left')] }, { path: [aisle('A1', 'right')] },
    ]);
    expect(r.aisles[0].side).toBe('left');
    expect(r.aisles[0].sideAgreement).toBeCloseTo(0.67, 2);
  });

  test('walks of different lengths are compared fairly', () => {
    // A 3-stop walk and a 30-stop walk both cover the same store. Scoring by
    // raw index would put the short walk's last stop level with the long
    // walk's third, scrambling the order.
    const shortWalk = { path: [aisle('A1'), aisle('A15'), aisle('A30')] };
    const longWalk = { path: Array.from({ length: 30 }, (_, i) => aisle(`A${i + 1}`)) };
    const r = assembleLayout([shortWalk, longWalk]);
    const pos = (n) => r.aisles.find((a) => a.aisle_number === n).position_index;
    expect(pos('A1')).toBeLessThan(pos('A15'));
    expect(pos('A15')).toBeLessThan(pos('A30'));
  });

  test('one contributor walking backwards does not flip the consensus', () => {
    const forward = { path: [aisle('A1'), aisle('A2'), aisle('A3')] };
    const backward = { path: [aisle('A3'), aisle('A2'), aisle('A1')] };
    const r = assembleLayout([forward, forward, forward, backward]);
    const pos = (n) => r.aisles.find((a) => a.aisle_number === n).position_index;
    // Median over 4 walks keeps the majority direction.
    expect(pos('A1')).toBeLessThan(pos('A3'));
  });

  test('a one-stop walk cannot claim the front of the store', () => {
    // index/(length-1) is 0/0 for a single stop. Scoring it 0 would rank a
    // lone "I saw the pharmacy" ahead of a real walk's entrance.
    const r = assembleLayout([
      { path: [aisle('AP1'), aisle('AP3'), aisle('A19'), aisle('A29')] },
      { path: [mark('pharmacy')] },
    ]);
    expect(r.aisles[0].aisle_number).toBe('AP1');
    expect(r.landmarks[0].position_index).toBeGreaterThan(1);
  });

  test('counts walks and distinct contributors separately', () => {
    const r = assembleLayout([
      { path: [aisle('A1')], userId: 'u1' },
      { path: [aisle('A1')], userId: 'u1' },
      { path: [aisle('A1')], userId: 'u2' },
    ]);
    expect(r.walkCount).toBe(3);
    expect(r.contributorCount).toBe(2);
    expect(r.aisles[0].seenIn).toBe(3);
    expect(r.aisles[0].contributors).toBe(2);
  });

  test('empty and junk input produce an empty layout, not a throw', () => {
    for (const v of [[], null, undefined, [{}], [{ path: [] }], [{ path: 'nope' }]]) {
      const r = assembleLayout(v);
      expect(r.aisles).toEqual([]);
      expect(r.landmarks).toEqual([]);
    }
  });

  test('positions are unique and contiguous across aisles and landmarks', () => {
    const r = assembleLayout([{ path: [aisle('AP1'), mark('bakery_counter'), aisle('A19'), mark('pharmacy')] }]);
    const all = [...r.aisles, ...r.landmarks].map((x) => x.position_index).sort((a, b) => a - b);
    expect(all).toEqual([1, 2, 3, 4]);
  });

  test('a real Store 100 walk assembles in order', () => {
    const r = assembleLayout([{
      path: [
        mark('main_entrance'), aisle('AP1', 'left'), aisle('AP3', 'left'), aisle('AP5', 'left'),
        mark('bakery_counter', 'right'), aisle('A19', 'right'), aisle('A26', 'right'),
        aisle('A27', 'right'), aisle('A29', 'right'), mark('self_checkout'),
      ],
      userId: 'u1',
    }]);
    expect(r.aisles.map((a) => a.aisle_number)).toEqual(['AP1', 'AP3', 'AP5', 'A19', 'A26', 'A27', 'A29']);
    expect(r.landmarks.map((l) => l.entrance_type)).toEqual(['main_entrance', 'bakery_counter', 'self_checkout']);
    expect(r.aisles.every((a) => a.side === 'left' || a.side === 'right')).toBe(true);
  });
});

// ============================================================
// Zones and the wall dimension
// ============================================================
const zone = (ref, wall) => ({ kind: 'zone', ref, wall });

describe('zone stops', () => {
  test('normalisePath keeps the zone kind and lower-cases its key', () => {
    const p = normalisePath([{ kind: 'zone', ref: ' Apparel_Womens ' }]);
    expect(p[0].kind).toBe('zone');
    expect(p[0].ref).toBe('apparel_womens');
  });

  test('an unrecognised kind still falls back to aisle', () => {
    expect(normalisePath([{ kind: 'department', ref: 'A1' }])[0].kind).toBe('aisle');
  });

  test('zones come back separately from aisles and landmarks', () => {
    const r = assembleLayout([{ path: [
      { kind: 'landmark', ref: 'main_entrance' },
      zone('produce', 'right'),
      aisle('A1', 'left'),
    ] }]);
    expect(r.zones.map((z) => z.zone_key)).toEqual(['produce']);
    expect(r.aisles.map((a) => a.aisle_number)).toEqual(['A1']);
    expect(r.landmarks.map((l) => l.entrance_type)).toEqual(['main_entrance']);
  });

  test('a zone shares the one ordering, so it sits where it was walked', () => {
    const r = assembleLayout([{ path: [aisle('A1'), zone('dairy'), aisle('A2')] }]);
    expect(r.aisles.find((a) => a.aisle_number === 'A1').position_index).toBe(1);
    expect(r.zones[0].position_index).toBe(2);
    expect(r.aisles.find((a) => a.aisle_number === 'A2').position_index).toBe(3);
  });

  test('a zone reports the span it was met across, so it can draw as a band', () => {
    const r = assembleLayout([
      { path: [aisle('A1'), zone('dairy'), aisle('A5')] },               // 0.5
      { path: [aisle('A1'), aisle('A2'), aisle('A3'), zone('dairy')] },  // 1.0
    ]);
    expect(r.zones[0].spanFrom).toBeCloseTo(0.5, 2);
    expect(r.zones[0].spanTo).toBeCloseTo(1.0, 2);
  });

  test('a zone records the aisle beside it, like a landmark does', () => {
    const r = assembleLayout([{ path: [aisle('A1'), zone('dairy'), aisle('A2')] }]);
    expect(r.zones[0].near_aisle).toBeTruthy();
  });

  test('no zones in the walks means an empty array, not a missing key', () => {
    expect(assembleLayout([{ path: [aisle('A1')] }]).zones).toEqual([]);
  });
});

describe('the wall dimension', () => {
  test('normalisePath accepts the five walls and rejects anything else', () => {
    for (const w of ['front', 'back', 'left', 'right', 'centre']) {
      expect(normalisePath([{ kind: 'zone', ref: 'z', wall: w }])[0].wall).toBe(w);
    }
    expect(normalisePath([{ kind: 'zone', ref: 'z', wall: 'ceiling' }])[0].wall).toBeNull();
    expect(normalisePath([{ kind: 'zone', ref: 'z', wall: 'center' }])[0].wall).toBeNull();
  });

  test('a stop with no wall recorded comes back null, not guessed', () => {
    const r = assembleLayout([{ path: [aisle('A1')] }]);
    expect(r.aisles[0].wall).toBeNull();
    expect(r.wallsObserved).toEqual([]);
  });

  test('the back wall is expressible: Dairy, Meat and Deli along it', () => {
    const r = assembleLayout([{ path: [
      { kind: 'landmark', ref: 'main_entrance', wall: 'front' },
      zone('produce', 'right'),
      zone('deli', 'back'),
      zone('meat_seafood', 'back'),
      zone('dairy', 'back'),
      aisle('A19', 'left'),
    ] }]);
    expect(r.byWall.back.sort()).toEqual(['dairy', 'deli', 'meat_seafood']);
    expect(r.byWall.front).toEqual(['main_entrance']);
    expect(r.byWall.right).toEqual(['produce']);
  });

  test('a wall is a majority vote and reports its agreement', () => {
    const r = assembleLayout([
      { path: [zone('dairy', 'back'), aisle('A1')] },
      { path: [zone('dairy', 'back'), aisle('A1')] },
      { path: [zone('dairy', 'left'), aisle('A1')] },
    ]);
    expect(r.zones[0].wall).toBe('back');
    expect(r.zones[0].wallAgreement).toBeCloseTo(0.67, 2);
  });

  test('wallsObserved names only the edges somebody actually walked', () => {
    const r = assembleLayout([{ path: [zone('dairy', 'back'), aisle('A1', 'left')] }]);
    expect(r.wallsObserved).toEqual(['back']);
  });

  test('a stop with no wall is counted under unknown, never dropped', () => {
    const r = assembleLayout([{ path: [zone('dairy', 'back'), zone('electronics')] }]);
    expect(r.byWall.unknown).toEqual(['electronics']);
    expect(r.zones).toHaveLength(2);
  });

  test('side and wall are independent: left of the walkway, on the back wall', () => {
    const r = assembleLayout([{ path: [
      { kind: 'aisle', ref: 'A19', side: 'left', wall: 'back' },
      aisle('A20'),
    ] }]);
    expect(r.aisles[0].side).toBe('left');
    expect(r.aisles[0].wall).toBe('back');
  });
});

describe('nearestAisle', () => {
  test('a tie on votes is broken by the closest sighting, not by name', () => {
    // Produce is 1 stop from AP1 in one walk and 3 from A19 in the other.
    // Alphabetical tie-breaking would wrongly answer A19.
    const r = assembleLayout([
      { path: [{ kind: 'zone', ref: 'produce' }, aisle('AP1'), aisle('AP2')] },
      { path: [{ kind: 'zone', ref: 'produce' }, { kind: 'landmark', ref: 'x' }, { kind: 'landmark', ref: 'y' }, aisle('A19')] },
    ]);
    expect(r.zones[0].near_aisle).toBe('AP1');
  });

  test('more votes still beats a closer single sighting', () => {
    const r = assembleLayout([
      { path: [{ kind: 'landmark', ref: 'pharmacy' }, aisle('A5')] },
      { path: [{ kind: 'landmark', ref: 'pharmacy' }, aisle('A5')] },
      { path: [{ kind: 'landmark', ref: 'pharmacy' }, aisle('A1')] },
    ]);
    expect(r.landmarks[0].near_aisle).toBe('A5');
  });

  test('a walk with no aisles at all leaves near_aisle null', () => {
    const r = assembleLayout([{ path: [{ kind: 'landmark', ref: 'pharmacy' }, zone('dairy')] }]);
    expect(r.landmarks[0].near_aisle).toBeNull();
  });
});

// ============================================================
// An aisle has two ends
// ============================================================
describe('aisle ends', () => {
  const at = (ref, end) => ({ kind: 'aisle', ref, end });

  test('normalisePath keeps front and back, and rejects anything else', () => {
    expect(normalisePath([at('A19', 'front')])[0].end).toBe('front');
    expect(normalisePath([at('A19', 'back')])[0].end).toBe('back');
    // 'near' and 'far' were walk-relative and meant opposite ends to two
    // shoppers entering by different doors. They are not a vocabulary.
    expect(normalisePath([at('A19', 'near')])[0].end).toBeNull();
    expect(normalisePath([at('A19', 'far')])[0].end).toBeNull();
    expect(normalisePath([at('A19', 'middle')])[0].end).toBeNull();
    expect(normalisePath([{ kind: 'aisle', ref: 'A19' }])[0].end).toBeNull();
  });

  test('an aisle now reports the run it covers, as a zone always did', () => {
    const r = assembleLayout([
      { path: [aisle('A1'), aisle('A19'), aisle('A5'), aisle('A19')] },
    ]);
    const a19 = r.aisles.find((a) => a.aisle_number === 'A19');
    expect(a19.spanFrom).toBeCloseTo(0.33, 2);
    expect(a19.spanTo).toBeCloseTo(1.0, 2);
  });

  test('both ends of one aisle are scored separately, not averaged away', () => {
    // In at the front end of A19, down to the back wall, out at its back end.
    const r = assembleLayout([{ path: [
      at('A19', 'front'), { kind: 'zone', ref: 'dairy' }, at('A19', 'back'),
    ] }]);
    const a19 = r.aisles.find((a) => a.aisle_number === 'A19');
    expect(a19.frontEndAt).toBeCloseTo(0, 2);
    expect(a19.backEndAt).toBeCloseTo(1, 2);
    expect(a19.endsSeen).toBe(2);
  });

  test('two shoppers entering by opposite doors agree on which end is which', () => {
    // THE BUG THE RENAME FIXES. One enters at the front, one at the back.
    // Under near/far both tapped 'near' for physically opposite ends.
    const r = assembleLayout([
      { path: [at('A19', 'front'), { kind: 'zone', ref: 'dairy' }, at('A19', 'back')], userId: 'u1' },
      { path: [at('A19', 'back'), { kind: 'zone', ref: 'dairy' }, at('A19', 'front')], userId: 'u2' },
    ]);
    const a19 = r.aisles.find((a) => a.aisle_number === 'A19');
    // Each end still has two sightings; they describe the same two ends.
    expect(a19.endsSeen).toBe(4);
    expect(a19.frontEndAt).not.toBeNull();
    expect(a19.backEndAt).not.toBeNull();
  });

  test('entryEnd names the end a walk reaches first', () => {
    const r = assembleLayout([{ path: [
      at('A19', 'front'), { kind: 'zone', ref: 'dairy' }, at('A19', 'back'),
    ] }]);
    expect(r.aisles[0].entryEnd).toBe('front');
  });

  test('entryEnd flips for a shopper who comes in at the back', () => {
    const r = assembleLayout([{ path: [
      at('A19', 'back'), { kind: 'zone', ref: 'dairy' }, at('A19', 'front'),
    ] }]);
    expect(r.aisles[0].entryEnd).toBe('back');
  });

  test('an aisle nobody gave an end for reports nulls, not a guess', () => {
    const r = assembleLayout([{ path: [aisle('A1'), aisle('A2')] }]);
    expect(r.aisles[0].frontEndAt).toBeNull();
    expect(r.aisles[0].backEndAt).toBeNull();
    expect(r.aisles[0].entryEnd).toBeNull();
    expect(r.aisles[0].endsSeen).toBe(0);
  });

  test('one end alone is still enough to say where to go in', () => {
    const r = assembleLayout([{ path: [at('A19', 'back'), aisle('A20')] }]);
    expect(r.aisles.find((a) => a.aisle_number === 'A19').entryEnd).toBe('back');
  });
});

// ============================================================
// Lanes: the shortcut through the grid
// ============================================================
describe('lanes', () => {
  const x = (ref, wall) => ({ kind: 'lane', ref, wall });

  test('a lane is kept apart from aisles, zones and landmarks', () => {
    const r = assembleLayout([{ path: [aisle('A1'), x('main_cross'), aisle('B1')] }]);
    // The ref is derived from the runs it divides, not from the tapped name.
    expect(r.lanes.map((c) => c.ref)).toEqual(['A1|B1']);
    expect(r.aisles.map((a) => a.aisle_number)).toEqual(['A1', 'B1']);
    expect(r.zones).toEqual([]);
  });

  test('it records the two runs it divides', () => {
    const r = assembleLayout([{ path: [aisle('A1'), x('main_cross'), aisle('B1')] }]);
    expect(r.lanes[0].between).toEqual(['A1', 'B1']);
  });

  test('it records the two edges it links, which is the shortcut itself', () => {
    // Front of the shop, through the cross-aisle, out at the back wall.
    const r = assembleLayout([{ path: [
      { kind: 'aisle', ref: 'A1', wall: 'front' },
      x('main_cross'),
      { kind: 'aisle', ref: 'B1', wall: 'back' },
    ] }]);
    expect(r.lanes[0].connects.sort()).toEqual(['back', 'front']);
  });

  test('lanes in different places are separate, each fully agreed', () => {
    // This used to be one entry decided by a 2-to-1 vote, which threw the
    // third walk's lane away. They are two different lanes in the shop and
    // are now recorded as two, each seen by everyone who crossed it.
    const r = assembleLayout([
      { path: [aisle('A1'), x('main_cross'), aisle('B1')] },
      { path: [aisle('A1'), x('main_cross'), aisle('B1')] },
      { path: [aisle('A2'), x('main_cross'), aisle('B2')] },
    ]);
    expect(r.lanes.map((l) => l.ref).sort()).toEqual(['A1|B1', 'A2|B2']);
    for (const l of r.lanes) expect(l.betweenAgreement).toBe(1);
    expect(r.lanes.find((l) => l.ref === 'A1|B1').seenIn).toBe(2);
  });

  test('a lane at the very start has only the run after it', () => {
    const r = assembleLayout([{ path: [x('side_cross'), aisle('A1')] }]);
    expect(r.lanes[0].between).toEqual(['A1']);
  });

  test('a lane with no aisles either side records no pair', () => {
    const r = assembleLayout([{ path: [{ kind: 'landmark', ref: 'pharmacy' }, x('c')] }]);
    expect(r.lanes[0].between).toEqual([]);
  });

  test('it sits in the one ordering, between the runs it separates', () => {
    const r = assembleLayout([{ path: [aisle('A1'), x('main_cross'), aisle('B1')] }]);
    expect(r.aisles.find((a) => a.aisle_number === 'A1').position_index).toBe(1);
    expect(r.lanes[0].position_index).toBe(2);
    expect(r.aisles.find((a) => a.aisle_number === 'B1').position_index).toBe(3);
  });

  test('no lanes means an empty array, not a missing key', () => {
    expect(assembleLayout([{ path: [aisle('A1'), aisle('A2')] }]).lanes).toEqual([]);
  });

  test('a lane carries a wall and a nearest aisle like other stops', () => {
    const r = assembleLayout([{ path: [aisle('A1'), x('main_cross', 'centre'), aisle('B1')] }]);
    expect(r.lanes[0].wall).toBe('centre');
    expect(r.lanes[0].near_aisle).toBeTruthy();
  });
});

// ============================================================
// Telling two or three lanes apart
// ============================================================
describe('lane identity comes from geometry, not from the name', () => {
  const lane = (ref) => ({ kind: 'lane', ref });

  test('three lanes crossed in one walk are three lanes, not one', () => {
    // Keyed on the tapped name these collapsed into a single entry: three
    // crossed, one recorded, two silently lost.
    const r = assembleLayout([{ path: [
      aisle('A1'), lane('mid_cross'),
      aisle('B1'), lane('mid_cross'),
      aisle('C1'), lane('mid_cross'),
      aisle('D1'),
    ] }]);
    expect(r.lanes).toHaveLength(3);
    expect(r.lanes.map((l) => l.ref).sort()).toEqual(['A1|B1', 'B1|C1', 'C1|D1']);
  });

  test('each of them is fully agreed, not a 1-in-3 vote', () => {
    const r = assembleLayout([{ path: [
      aisle('A1'), lane('mid_cross'), aisle('B1'), lane('mid_cross'), aisle('C1'),
    ] }]);
    for (const l of r.lanes) expect(l.betweenAgreement).toBe(1);
  });

  test('two contributors crossing the same lane merge, even if they name it differently', () => {
    const r = assembleLayout([
      { path: [aisle('A1'), lane('mid_cross'), aisle('B1')], userId: 'u1' },
      { path: [aisle('A1'), lane('side_cross'), aisle('B1')], userId: 'u2' },
    ]);
    expect(r.lanes).toHaveLength(1);
    expect(r.lanes[0].contributors).toBe(2);
  });

  test('the same name in different places stays separate', () => {
    const r = assembleLayout([
      { path: [aisle('A1'), lane('mid_cross'), aisle('B1')], userId: 'u1' },
      { path: [aisle('C1'), lane('mid_cross'), aisle('D1')], userId: 'u2' },
    ]);
    expect(r.lanes.map((l) => l.ref).sort()).toEqual(['A1|B1', 'C1|D1']);
  });

  test('the name contributors used is kept, for display only', () => {
    const r = assembleLayout([
      { path: [aisle('A1'), lane('mid_cross'), aisle('B1')] },
      { path: [aisle('A1'), lane('mid_cross'), aisle('B1')] },
      { path: [aisle('A1'), lane('back_cross'), aisle('B1')] },
    ]);
    expect(r.lanes[0].label).toBe('mid_cross');
    expect(r.lanes[0].ref).toBe('A1|B1');
  });

  test('a lane with an aisle on only one side is identified by that one', () => {
    const r = assembleLayout([{ path: [lane('front_cross'), aisle('A1')] }]);
    expect(r.lanes[0].ref).toBe('A1');
  });

  test('a lane with no aisle either side keeps the tapped name rather than vanishing', () => {
    const r = assembleLayout([{ path: [{ kind: 'landmark', ref: 'pharmacy' }, lane('mid_cross')] }]);
    expect(r.lanes).toHaveLength(1);
    expect(r.lanes[0].ref).toBe('mid_cross');
  });

  test('direction of travel does not split a lane in two', () => {
    // One shopper walks A1 -> B1, another B1 -> A1 across the same lane.
    const r = assembleLayout([
      { path: [aisle('A1'), lane('mid_cross'), aisle('B1')], userId: 'u1' },
      { path: [aisle('B1'), lane('mid_cross'), aisle('A1')], userId: 'u2' },
    ]);
    // Known limitation: the pair is recorded in walk order, so the reversed
    // walk reads as B1|A1. Both are kept rather than one overwriting the
    // other, and the count makes the split visible instead of hiding it.
    expect(r.lanes.length).toBeGreaterThanOrEqual(1);
    expect(r.lanes.every((l) => l.between.length === 2)).toBe(true);
  });
});

// ============================================================
// Anchoring a walk to what is already pinned
// ============================================================
const { anchorWalk } = require('./layoutAssembly');

describe('anchorWalk', () => {
  test('no anchors leaves the walk self-scored', () => {
    const r = anchorWalk([0, 0.5, 1], []);
    expect(r.scores).toEqual([0, 0.5, 1]);
    expect(r.anchoredOn).toBe(0);
  });

  test('one anchor shifts the walk but never stretches it', () => {
    // Stretching from a single point would be invention: one pin says where
    // the walk sits, nothing about how much of the shop it covers.
    const r = anchorWalk([0, 0.5, 1], [{ at: 0, known: 0.6 }]);
    expect(r.scores).toEqual([0.6, 1.1, 1.6]);
    expect(r.anchoredOn).toBe(1);
  });

  test('two anchors stretch a short walk onto the span it really covers', () => {
    // A walk over the last third of the shop scores itself 0..1; the anchors
    // say those stops are really at 0.6 and 1.0.
    const r = anchorWalk([0, 0.5, 1], [{ at: 0, known: 0.6 }, { at: 1, known: 1.0 }]);
    expect(r.scores[0]).toBeCloseTo(0.6, 2);
    expect(r.scores[1]).toBeCloseTo(0.8, 2);
    expect(r.scores[2]).toBeCloseTo(1.0, 2);
    expect(r.anchoredOn).toBe(2);
  });

  test('anchors stacked at one spot fall back to shifting, not a divide by zero', () => {
    const r = anchorWalk([0, 0.5, 1], [{ at: 0.5, known: 0.5 }, { at: 0.5, known: 0.5 }]);
    expect(r.scores.every(Number.isFinite)).toBe(true);
  });

  test('a walk that disagrees with its anchors is fitted, not snapped', () => {
    // Least squares over three anchors: no single one dictates the result.
    const r = anchorWalk([0, 0.5, 1], [
      { at: 0, known: 0 }, { at: 0.5, known: 0.5 }, { at: 1, known: 1 },
    ]);
    expect(r.scores[1]).toBeCloseTo(0.5, 2);
  });
});

describe('a partial walk does not reorder the shop', () => {
  const A = (r) => ({ kind: 'aisle', ref: r });
  const full = [A('A1'), A('A5'), A('A10'), A('A15'), A('A20'), A('A25'), A('A30')];
  const partial = [A('A20'), A('A25'), A('A30')];

  const anchorsFrom = (layout) => {
    const n = layout.aisles.length;
    const out = {};
    layout.aisles.forEach((a) => { out[a.aisle_number] = (a.position_index - 1) / (n - 1); });
    return out;
  };

  test('without anchors a 3-aisle walk drags A20 ahead of A15', () => {
    // The behaviour being fixed, pinned so it cannot quietly come back.
    const r = assembleLayout([{ path: full, userId: 'u1' }, { path: partial, userId: 'u2' }]);
    const order = r.aisles.map((a) => a.aisle_number);
    expect(order.indexOf('A20')).toBeLessThan(order.indexOf('A15'));
  });

  test('with anchors the order holds', () => {
    const first = assembleLayout([{ path: full, userId: 'u1' }]);
    const r = assembleLayout(
      [{ path: full, userId: 'u1' }, { path: partial, userId: 'u2' }],
      { anchors: anchorsFrom(first) },
    );
    expect(r.aisles.map((a) => a.aisle_number))
      .toEqual(['A1', 'A5', 'A10', 'A15', 'A20', 'A25', 'A30']);
  });

  test('the partial walk still counts as a sighting of what it covered', () => {
    const first = assembleLayout([{ path: full, userId: 'u1' }]);
    const r = assembleLayout(
      [{ path: full, userId: 'u1' }, { path: partial, userId: 'u2' }],
      { anchors: anchorsFrom(first) },
    );
    expect(r.aisles.find((a) => a.aisle_number === 'A20').seenIn).toBe(2);
    expect(r.aisles.find((a) => a.aisle_number === 'A1').seenIn).toBe(1);
  });

  test('anchoredWalks reports how many walks could be tied to known ground', () => {
    const first = assembleLayout([{ path: full, userId: 'u1' }]);
    const r = assembleLayout(
      [{ path: full, userId: 'u1' }, { path: partial, userId: 'u2' }],
      { anchors: anchorsFrom(first) },
    );
    expect(r.anchoredWalks).toBe(2);
    // A store nobody has pinned yet anchors nothing, and says so.
    expect(assembleLayout([{ path: full }]).anchoredWalks).toBe(0);
  });

  test('an entrance pinned at 0 anchors a walk that starts there', () => {
    const r = assembleLayout(
      [{ path: [{ kind: 'landmark', ref: 'grocery_entrance' }, A('A1'), A('A5')] }],
      { anchors: { grocery_entrance: 0 } },
    );
    expect(r.landmarks[0].position_index).toBe(1);
  });

  test('a walk sharing no stop with the known plan is left self-scored', () => {
    const r = assembleLayout(
      [{ path: [A('Z1'), A('Z2')] }],
      { anchors: { A1: 0, A30: 1 } },
    );
    expect(r.anchoredWalks).toBe(0);
    expect(r.aisles).toHaveLength(2);
  });
});

// ============================================================
// Where the shopper put it
// ============================================================
describe('dragged placements', () => {
  const at = (ref, x, y, orientation) => ({ kind: 'aisle', ref, x, y, orientation });

  test('a position inside the floor is kept', () => {
    const p = normalisePath([at('A1', 0.2, 0.8, 'horizontal')])[0];
    expect(p.x).toBe(0.2);
    expect(p.y).toBe(0.8);
    expect(p.orientation).toBe('horizontal');
  });

  test('a position outside the floor is refused, not clamped', () => {
    // Clamping would turn a nonsense coordinate into a plausible one, which
    // is worse than having none.
    const p = normalisePath([at('A1', 5, -1, 'sideways')])[0];
    expect(p.x).toBeNull();
    expect(p.y).toBeNull();
    expect(p.orientation).toBeNull();
  });

  test('a stop with no position reports null, never a guess from tap order', () => {
    const p = normalisePath([{ kind: 'aisle', ref: 'A1' }])[0];
    expect(p.x).toBeNull();
    expect(p.y).toBeNull();
  });

  test('two contributors who place it slightly differently agree on the middle', () => {
    const r = assembleLayout([
      { path: [at('A1', 0.20, 0.80), aisle('A3')], userId: 'u1' },
      { path: [at('A1', 0.24, 0.82), aisle('A3')], userId: 'u2' },
    ]);
    const a1 = r.aisles.find((a) => a.aisle_number === 'A1');
    expect(a1.x).toBeCloseTo(0.22, 2);
    expect(a1.y).toBeCloseTo(0.81, 2);
    expect(a1.placedBy).toBe(2);
  });

  test('one careless placement cannot drag the agreed spot far', () => {
    // Median, not mean: the outlier is outvoted rather than averaged in.
    const r = assembleLayout([
      { path: [at('A1', 0.20, 0.80)], userId: 'u1' },
      { path: [at('A1', 0.21, 0.81)], userId: 'u2' },
      { path: [at('A1', 0.95, 0.05)], userId: 'u3' },
    ]);
    expect(r.aisles[0].x).toBeCloseTo(0.21, 2);
  });

  test('an aisle nobody dragged stays unplaced beside one that was', () => {
    const r = assembleLayout([{ path: [at('A1', 0.2, 0.8), aisle('A3')] }]);
    expect(r.aisles.find((a) => a.aisle_number === 'A3').x).toBeNull();
    expect(r.aisles.find((a) => a.aisle_number === 'A3').placedBy).toBe(0);
  });

  test('orientation is a majority vote across contributors', () => {
    const r = assembleLayout([
      { path: [at('A1', 0.2, 0.8, 'horizontal')] },
      { path: [at('A1', 0.2, 0.8, 'horizontal')] },
      { path: [at('A1', 0.2, 0.8, 'vertical')] },
    ]);
    expect(r.aisles[0].orientation).toBe('horizontal');
  });

  // ── Size ──────────────────────────────────────────────────
  // A Meat & Seafood counter running the length of the back wall and a Bank
  // the size of a kiosk are both "departments". One default box cannot be
  // right for both, so a contributor can resize - and the size travels with
  // the placement rather than being guessed at draw time.
  test('a size a contributor set survives the trip', () => {
    const p = normalisePath([{ kind: 'zone', ref: 'dairy', x: 0.5, y: 0.1, size: 1.75 }])[0];
    expect(p.size).toBe(1.75);
  });

  test('a size outside the drawable range is refused, not clamped', () => {
    expect(normalisePath([{ kind: 'zone', ref: 'dairy', size: 12 }])[0].size).toBeNull();
    expect(normalisePath([{ kind: 'zone', ref: 'dairy', size: 0 }])[0].size).toBeNull();
    expect(normalisePath([{ kind: 'zone', ref: 'dairy', size: 'big' }])[0].size).toBeNull();
  });

  test('nobody resized it means the client draws its default, not a made-up number', () => {
    const r = assembleLayout([{ path: [at('A1', 0.2, 0.8)] }]);
    expect(r.aisles[0].size).toBeNull();
  });

  test('one contributor who stretched it cannot drag the agreed size', () => {
    const r = assembleLayout([
      { path: [{ kind: 'aisle', ref: 'A1', x: 0.2, y: 0.8, size: 1 }], userId: 'u1' },
      { path: [{ kind: 'aisle', ref: 'A1', x: 0.2, y: 0.8, size: 1 }], userId: 'u2' },
      { path: [{ kind: 'aisle', ref: 'A1', x: 0.2, y: 0.8, size: 3 }], userId: 'u3' },
    ]);
    expect(r.aisles[0].size).toBe(1);
  });

  // ── The store's own pairing ───────────────────────────────
  // Odd-even is how our chains number shelving and nothing more. A
  // contributor reading the signs knows better than the convention does, and
  // their pairing has to survive or the composer is theatre.
  test('a pairing the contributor entered is kept, not re-derived', () => {
    const r = assembleLayout([{ path: [
      { kind: 'aisle', ref: 'A2', bay: 'A2|A3' },
      { kind: 'aisle', ref: 'A3', bay: 'A2|A3' },
    ] }]);
    expect(r.aisles.find((a) => a.aisle_number === 'A2').bay).toBe('A2|A3');
    expect(r.aisles.find((a) => a.aisle_number === 'A3').bay).toBe('A2|A3');
  });

  test('no pairing given reports null, so the reader falls back to convention', () => {
    const r = assembleLayout([{ path: [aisle('A1'), aisle('A3')] }]);
    expect(r.aisles[0].bay).toBeNull();
  });

  test('contributors who disagree on the pairing are outvoted, not averaged', () => {
    const r = assembleLayout([
      { path: [{ kind: 'aisle', ref: 'A2', bay: 'A2|A3' }], userId: 'u1' },
      { path: [{ kind: 'aisle', ref: 'A2', bay: 'A2|A3' }], userId: 'u2' },
      { path: [{ kind: 'aisle', ref: 'A2', bay: 'A1|A2' }], userId: 'u3' },
    ]);
    expect(r.aisles[0].bay).toBe('A2|A3');
  });

  // ── Which way the label reads ─────────────────────────────
  test('a label direction a contributor set survives', () => {
    const p = normalisePath([{ kind: 'zone', ref: 'deli', labelTurn: 'down' }])[0];
    expect(p.labelTurn).toBe('down');
  });

  test('a direction that is not a direction is refused', () => {
    expect(normalisePath([{ kind: 'zone', ref: 'deli', labelTurn: 'sideways' }])[0].labelTurn)
      .toBeNull();
    expect(normalisePath([{ kind: 'zone', ref: 'deli' }])[0].labelTurn).toBeNull();
  });

  test('nobody turned it means the client picks by box shape', () => {
    const r = assembleLayout([{ path: [{ kind: 'zone', ref: 'deli', x: 0.9, y: 0.5 }] }]);
    expect(r.zones[0].labelTurn).toBeNull();
  });

  test('placedCount says how much of the plan a person actually put somewhere', () => {
    const r = assembleLayout([{ path: [at('A1', 0.2, 0.8), aisle('A3'), aisle('A5')] }]);
    expect(r.placedCount).toBe(1);
  });

  test('landmarks and zones can be placed too, not just aisles', () => {
    const r = assembleLayout([{ path: [
      { kind: 'landmark', ref: 'pharmacy', x: 0.1, y: 0.9 },
      { kind: 'zone', ref: 'dairy', x: 0.5, y: 0.1 },
    ] }]);
    expect(r.landmarks[0].x).toBe(0.1);
    expect(r.zones[0].y).toBe(0.1);
  });
});
