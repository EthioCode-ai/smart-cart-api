const {
  WALLS, zonesForFormat, zoneByKey, hasGeneralMerchandise,
  presumedWallForDepartment, backWallDepartments, applyPresumedWalls, shapeForZone,
} = require('./storeZones');

describe('zonesForFormat', () => {
  test('a Supercenter carries General Merchandise', () => {
    const r = zonesForFormat('walmart:supercenter');
    expect(r.isPreset).toBe(true);
    expect(r.hasGeneralMerchandise).toBe(true);
    const keys = r.zones.map((z) => z.key);
    expect(keys).toEqual(expect.arrayContaining([
      'apparel_womens', 'apparel_mens', 'apparel_girls', 'apparel_boys',
      'home_bedding', 'home_furniture', 'electronics', 'toys', 'auto_care',
    ]));
  });

  test('clothing is broken out by who wears it, not lumped as "Clothing"', () => {
    const keys = zonesForFormat('walmart:supercenter').zones.map((z) => z.key);
    expect(keys).toContain('apparel_womens');
    expect(keys).toContain('apparel_mens');
    // Children's, which the request named explicitly, is girls + boys + baby.
    expect(keys).toContain('apparel_girls');
    expect(keys).toContain('apparel_boys');
    expect(keys).toContain('apparel_baby');
  });

  test('a Neighborhood Market is offered its OWN departments, not a Supercenter\'s', () => {
    // It is not grocery-and-nothing-else: a Neighborhood Market really does
    // have a pharmacy, health and beauty, baby and pet sections, and a
    // shopper should be able to pin them. What it does NOT have is the
    // Supercenter's non-grocery half.
    const keys = zonesForFormat('walmart:neighborhood_market').zones.map((z) => z.key);
    expect(keys).toEqual(expect.arrayContaining(['pharmacy_counter', 'baby_care', 'pets']));
    for (const absent of ['electronics', 'apparel_womens', 'auto_care', 'tires',
      'garden_center', 'toys', 'home_furniture']) {
      expect(keys).not.toContain(absent);
    }
  });

  test('no department is filed under a word that means nothing', () => {
    // "Other" was a drawer holding crafts, party, office and pets, and
    // anything in it was effectively unmappable.
    for (const f of ['walmart:supercenter', 'walmart:neighborhood_market', 'target:standard']) {
      expect(zonesForFormat(f).groups).not.toContain('Other');
    }
  });

  test('Auto is its own department on a Supercenter, not a footnote', () => {
    const r = zonesForFormat('walmart:supercenter');
    expect(r.groups).toContain('Auto');
    const auto = r.zones.filter((z) => z.group === 'Auto').map((z) => z.key);
    expect(auto).toEqual(expect.arrayContaining(['auto_care', 'auto_parts', 'tires']));
  });

  test('the dry grocery aisles are offered, not just the fresh perimeter', () => {
    // Half the grocery department is in the centre aisles and there was
    // nowhere to pin any of it.
    const keys = zonesForFormat('walmart:supercenter').zones.map((z) => z.key);
    expect(keys).toEqual(expect.arrayContaining(['pantry', 'beverages', 'snacks', 'frozen']));
  });

  test('Target carries apparel and home as well as grocery', () => {
    const r = zonesForFormat('target:standard');
    expect(r.hasGeneralMerchandise).toBe(true);
    const keys = r.zones.map((z) => z.key);
    expect(keys).toEqual(expect.arrayContaining(['apparel_womens', 'apparel_kids', 'electronics', 'home_decor', 'dairy']));
  });

  test('an unknown format gets the fresh perimeter and no invented GM', () => {
    const r = zonesForFormat('costco:warehouse');
    expect(r.isPreset).toBe(false);
    expect(r.hasGeneralMerchandise).toBe(false);
    expect(r.zones.map((z) => z.key)).toContain('dairy');
  });

  test('zones are grouped so the contribution screen can nest them', () => {
    const r = zonesForFormat('walmart:supercenter');
    expect(r.groups).toEqual(expect.arrayContaining(['Fresh', 'Apparel', 'Home', 'Electronics']));
    expect(r.zones.every((z) => typeof z.group === 'string' && z.group)).toBe(true);
  });

  test('every zone declares a wall from the known vocabulary', () => {
    for (const fk of ['walmart:supercenter', 'walmart:neighborhood_market', 'target:standard', 'whole_foods_market:standard', 'x:y']) {
      for (const z of zonesForFormat(fk).zones) {
        expect(WALLS).toContain(z.wall);
      }
    }
  });

  test('the returned zones are copies, so a caller cannot mutate the preset', () => {
    zonesForFormat('walmart:supercenter').zones[0].label = 'MUTATED';
    expect(zonesForFormat('walmart:supercenter').zones[0].label).not.toBe('MUTATED');
  });

  test('format key matching is case-insensitive', () => {
    expect(zonesForFormat('WALMART:SUPERCENTER').isPreset).toBe(true);
  });
});

describe('the back wall', () => {
  test('Dairy, Meat and Deli are on the back wall of a Supercenter', () => {
    expect(backWallDepartments('walmart:supercenter').sort())
      .toEqual(['Dairy', 'Deli', 'Meat & Seafood']);
  });

  test('a Neighborhood Market has the same fresh back wall', () => {
    expect(backWallDepartments('walmart:neighborhood_market')).toContain('Dairy');
  });

  test('presumedWallForDepartment puts refrigerated fresh on the back', () => {
    expect(presumedWallForDepartment('Dairy')).toBe('back');
    expect(presumedWallForDepartment('Meat & Seafood')).toBe('back');
    expect(presumedWallForDepartment('Deli')).toBe('back');
  });

  test('the dry grocery grid is centre, not a wall', () => {
    expect(presumedWallForDepartment('Beverages')).toBe('centre');
    expect(presumedWallForDepartment('Snacks')).toBe('centre');
    expect(presumedWallForDepartment('Pantry')).toBe('centre');
  });

  test('produce and bakery are a side wall, floral is the front', () => {
    expect(presumedWallForDepartment('Fresh Produce')).toBe('right');
    expect(presumedWallForDepartment('Bakery & Bread')).toBe('right');
    expect(presumedWallForDepartment('Floral')).toBe('front');
  });

  test('department names are matched whatever their casing and spacing', () => {
    expect(presumedWallForDepartment('  dairy  ')).toBe('back');
    expect(presumedWallForDepartment('MEAT & SEAFOOD')).toBe('back');
  });

  test('an unknown department gets null, not a guess', () => {
    expect(presumedWallForDepartment('Sporting Goods')).toBeNull();
    expect(presumedWallForDepartment('')).toBeNull();
    expect(presumedWallForDepartment(null)).toBeNull();
  });

  test('every department in products.department resolves to a wall', () => {
    // The 15 values the catalogue actually holds. A new one must be mapped
    // here deliberately rather than silently falling through to null.
    const live = ['Fresh Produce', 'Meat & Seafood', 'Dairy', 'Beverages', 'Snacks',
      'Bakery & Bread', 'Pantry', 'Other', 'Household', 'Frozen',
      'Health & Beauty', 'Baby', 'Floral', 'Pharmacy', 'Deli'];
    for (const d of live) expect(presumedWallForDepartment(d)).not.toBeNull();
  });
});

describe('zoneByKey', () => {
  test('finds a zone within its format', () => {
    expect(zoneByKey('walmart:supercenter', 'dairy').wall).toBe('back');
  });
  test('does not find a GM zone in a grocery-only format', () => {
    expect(zoneByKey('walmart:neighborhood_market', 'electronics')).toBeNull();
  });
});

describe('applyPresumedWalls', () => {
  const layout = () => ({
    aisles: [{ aisle_number: 'A19', wall: null }, { aisle_number: 'AP1', wall: 'right' }],
    zones: [{ zone_key: 'dairy', wall: null }, { zone_key: 'produce', wall: 'left' }],
    landmarks: [{ entrance_type: 'pharmacy', wall: null }],
    walkCount: 1,
  });

  test('an observed wall is never overwritten and is labelled observed', () => {
    const r = applyPresumedWalls(layout(), 'walmart:supercenter');
    const produce = r.zones.find((z) => z.zone_key === 'produce');
    expect(produce.wall).toBe('left');          // the convention is 'right'
    expect(produce.wallSource).toBe('observed');
  });

  test('an unobserved zone wall falls back to the format convention, labelled', () => {
    const r = applyPresumedWalls(layout(), 'walmart:supercenter');
    const dairy = r.zones.find((z) => z.zone_key === 'dairy');
    expect(dairy.wall).toBe('back');
    expect(dairy.wallSource).toBe('convention');
  });

  test('zones are decorated with their label, kind and group', () => {
    const dairy = applyPresumedWalls(layout(), 'walmart:supercenter').zones
      .find((z) => z.zone_key === 'dairy');
    expect(dairy.label).toBe('Dairy, Milk & Eggs');
    expect(dairy.kind).toBe('perimeter_department');
    expect(dairy.group).toBe('Fresh');
  });

  test('an aisle with no recorded wall is presumed centre', () => {
    const r = applyPresumedWalls(layout(), 'walmart:supercenter');
    const a19 = r.aisles.find((a) => a.aisle_number === 'A19');
    expect(a19.wall).toBe('centre');
    expect(a19.wallSource).toBe('convention');
  });

  test('a landmark is never given a presumed wall - it has no convention', () => {
    const r = applyPresumedWalls(layout(), 'walmart:supercenter');
    expect(r.landmarks[0].wall).toBeNull();
    expect(r.landmarks[0].wallSource).toBeNull();
  });

  test('a zone key the format does not know keeps a null wall', () => {
    const r = applyPresumedWalls(
      { zones: [{ zone_key: 'electronics', wall: null }] },
      'walmart:neighborhood_market',
    );
    expect(r.zones[0].wall).toBeNull();
    expect(r.zones[0].label).toBeNull();
  });

  test('fields outside aisles/zones/landmarks are carried through', () => {
    expect(applyPresumedWalls(layout(), 'walmart:supercenter').walkCount).toBe(1);
  });
});

// ============================================================
// Inferring walls from what a store actually stocks
// ============================================================
const { inferWallForAisle, inferWallsFromStock, wallForProduct, resolveWall, WALL_SOURCE_RANK } = require('./storeZones');

describe('wallForProduct', () => {
  test('fresh counter stock keeps its department wall', () => {
    expect(wallForProduct('Marketside Coho Salmon Skin on Fillet', 'Meat & Seafood')).toBe('back');
    expect(wallForProduct('Great Value Whole Vitamin D Milk, Gallon', 'Dairy')).toBe('back');
    expect(wallForProduct('Fresh Lemons', 'Fresh Produce')).toBe('right');
  });

  test('frozen stock goes to the centre whatever department it is filed under', () => {
    // Store 100 A6: filed Meat & Seafood, actually in the freezers.
    expect(wallForProduct('Great Value Frozen Whole Snapper, 3 lb Bag', 'Meat & Seafood')).toBe('centre');
    expect(wallForProduct('Marketside Frozen Mussels, 2 lb', 'Meat & Seafood')).toBe('centre');
  });

  test('tinned stock goes to the centre, not the meat counter', () => {
    // Store 100 A9: filed Meat & Seafood, actually dry grocery.
    expect(wallForProduct('StarKist Chunk Light Tuna in Water', 'Meat & Seafood')).toBe('centre');
    expect(wallForProduct('Beach Cliff Wild Caught Sardines in Soybean Oil', 'Meat & Seafood')).toBe('centre');
    expect(wallForProduct('Great Value Evaporated Milk', 'Dairy')).toBe('centre');
  });

  test('the marker is matched on word boundaries, so lookalikes are safe', () => {
    expect(wallForProduct('Fresh Cannellini Beans', 'Fresh Produce')).toBe('right');
    expect(wallForProduct('Instantly Fresh Salmon', 'Meat & Seafood')).toBe('back');
  });

  test('a centre department is unaffected by the marker', () => {
    expect(wallForProduct('Great Value Frozen Pizza', 'Frozen')).toBe('centre');
  });

  test('an unmapped department gives null, not a guess', () => {
    expect(wallForProduct('Basketball', 'Sporting Goods')).toBeNull();
  });
});

describe('inferWallForAisle', () => {
  test('an aisle dominated by one wall is assigned to it', () => {
    const r = inferWallForAisle({ Dairy: 15, Pantry: 1 });
    expect(r.wall).toBe('back');
    expect(r.share).toBeGreaterThan(0.9);
  });

  test('a mixed aisle is left unassigned rather than guessed', () => {
    // Back 5, right 5, centre 4: no wall reaches 60%, so none is claimed.
    const r = inferWallForAisle({ Dairy: 5, 'Fresh Produce': 5, Pantry: 4 });
    expect(r.wall).toBeNull();
    expect(r.share).toBeLessThan(0.6);
  });

  test('a majority across several centre departments still reads as centre', () => {
    // Pantry and Snacks are both centre, so together they carry the aisle even
    // though neither alone outnumbers the dairy in it.
    expect(inferWallForAisle({ Dairy: 5, Pantry: 5, Snacks: 4 }).wall).toBe('centre');
  });

  test('a nearly empty aisle is not evidence of anything', () => {
    expect(inferWallForAisle({ Dairy: 2 }).wall).toBeNull();
    expect(inferWallForAisle({}).wall).toBeNull();
  });

  test('the threshold can be tightened or loosened', () => {
    const counts = { Dairy: 7, Pantry: 3 };
    expect(inferWallForAisle(counts, { minShare: 0.6 }).wall).toBe('back');
    expect(inferWallForAisle(counts, { minShare: 0.8 }).wall).toBeNull();
  });

  test('unmapped departments count towards the total but win nothing', () => {
    // 4 back out of 10 items is below the threshold once GM is counted.
    expect(inferWallForAisle({ Dairy: 4, 'Sporting Goods': 6 }).wall).toBeNull();
  });
});

describe('inferWallsFromStock', () => {
  const rows = [
    // Store 100's real shape: fresh milk high-numbered, frozen fish mid-grid.
    ...Array(12).fill({ aisle_number: 'A26', department: 'Dairy', name: 'Great Value Whole Milk' }),
    ...Array(12).fill({ aisle_number: 'A6', department: 'Meat & Seafood', name: 'Great Value Frozen Snapper' }),
    ...Array(8).fill({ aisle_number: 'AP1', department: 'Fresh Produce', name: 'Fresh Lemons' }),
  ];

  test('fresh milk puts its aisle on the back wall', () => {
    expect(inferWallsFromStock(rows).A26.wall).toBe('back');
  });

  test('an aisle of frozen fish is centre, not the back wall', () => {
    // This is the A6 defect: without names it infers 'back' and tells the
    // shopper frozen snapper is at the meat counter.
    expect(inferWallsFromStock(rows).A6.wall).toBe('centre');
  });

  test('produce lands on a side wall', () => {
    expect(inferWallsFromStock(rows).AP1.wall).toBe('right');
  });

  test('pre-aggregated rows without names still work', () => {
    const agg = [{ aisle_number: 'A26', department: 'Dairy', n: 15 }];
    expect(inferWallsFromStock(agg).A26.wall).toBe('back');
  });

  test('aisle numbers are normalised to upper case', () => {
    const r = inferWallsFromStock([{ aisle_number: ' a26 ', department: 'Dairy', n: 9 }]);
    expect(r.A26.wall).toBe('back');
  });

  test('unaisled stock is ignored, never bucketed under a blank aisle', () => {
    const r = inferWallsFromStock([
      { aisle_number: null, department: 'Dairy', n: 20 },
      { aisle_number: 'A26', department: 'Dairy', n: 9 },
    ]);
    expect(Object.keys(r)).toEqual(['A26']);
  });

  test('empty input gives an empty map, not a throw', () => {
    expect(inferWallsFromStock([])).toEqual({});
    expect(inferWallsFromStock(null)).toEqual({});
  });
});

describe('resolveWall', () => {
  test('an observed wall beats an inferred one, which beats the convention', () => {
    expect(WALL_SOURCE_RANK.observed).toBeGreaterThan(WALL_SOURCE_RANK.inferred);
    expect(WALL_SOURCE_RANK.inferred).toBeGreaterThan(WALL_SOURCE_RANK.convention);
    const r = resolveWall([
      { wall: 'centre', wallSource: 'convention' },
      { wall: 'back', wallSource: 'inferred', share: 0.9 },
      { wall: 'right', wallSource: 'observed' },
    ]);
    expect(r.wall).toBe('right');
    expect(r.wallSource).toBe('observed');
  });

  test('inference wins when nobody has walked it', () => {
    const r = resolveWall([
      { wall: 'centre', wallSource: 'convention' },
      { wall: 'back', wallSource: 'inferred', share: 0.9 },
    ]);
    expect(r).toMatchObject({ wall: 'back', wallSource: 'inferred', wallShare: 0.9 });
  });

  test('order does not matter', () => {
    expect(resolveWall([
      { wall: 'right', wallSource: 'observed' },
      { wall: 'back', wallSource: 'inferred' },
    ]).wall).toBe('right');
  });

  test('no evidence at all gives a null wall, not a default', () => {
    expect(resolveWall([]).wall).toBeNull();
    expect(resolveWall([{ wall: null, wallSource: 'observed' }]).wall).toBeNull();
    expect(resolveWall(null).wall).toBeNull();
  });
});

// ============================================================
// A department is not one shape
// ============================================================
describe('shapeForZone', () => {
  test('service counters are strips, not blocks', () => {
    // A few feet deep, running along a wall for as far as the refrigeration
    // does. Drawn as a block each one swallowed a quarter of the canvas.
    ['deli', 'meat_seafood', 'dairy', 'specialty_cheese', 'prepared_foods']
      .forEach((k) => expect(shapeForZone(k)).toBe('counter'));
  });

  test('the places you walk into are sections', () => {
    ['produce', 'bakery', 'frozen', 'pantry', 'electronics', 'apparel_women']
      .forEach((k) => expect(shapeForZone(k)).toBe('section'));
  });

  test('an unknown department is a section, which is the safer wrong answer', () => {
    // Too big is visible and draggable; a strip where an area belongs reads
    // as a shop with nothing in it.
    expect(shapeForZone('something_new')).toBe('section');
    expect(shapeForZone(null)).toBe('section');
  });

  test('every zone a format serves carries a shape', () => {
    const { zones } = zonesForFormat('walmart:supercenter');
    expect(zones.length).toBeGreaterThan(40);
    zones.forEach((z) => expect(['counter', 'section']).toContain(z.shape));
    expect(zones.find((z) => z.key === 'deli').shape).toBe('counter');
    expect(zones.find((z) => z.key === 'produce').shape).toBe('section');
  });
});
