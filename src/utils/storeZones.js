// src/utils/storeZones.js
// ============================================================
// ZONES: the parts of a store that are not a numbered aisle.
//
// store_aisles covers the numbered grocery grid. It cannot describe:
//   - a Supercenter's General Merchandise half (Clothing, Home, Electronics),
//     which has departments and no aisle numbers a shopper can read;
//   - a perimeter department (Dairy, Meat, Deli, Produce), which is a RUN
//     along a wall, not a stop between two aisles.
//
// WHY THE WALL MATTERS, AND WHY IT IS NOT DECORATION
// Fresh departments sit on the back wall because the walk-in coolers and the
// loading dock sit directly behind them. That is a routing fact: a back-wall
// department is reached from the far end of ANY centre aisle, so a route may
// cut straight to it instead of walking the aisle sequence to get there. A
// centre-aisle item, by contrast, is only reached by entering that aisle.
//
// WHAT IS CONVENTION AND WHAT IS OBSERVED
// Every wall in this file is the CONVENTION for the format, not a measurement
// of any particular store. A contributor's taps override it, and anything
// still carrying a convention is reported as wallSource:'convention' so the
// client can show it differently from a wall shoppers actually walked. Same
// discipline as routeOrder's prefixOrderIsConvention: a plausible guess is
// labelled as a guess.
// ============================================================

// front  - the checkout/entrance wall the shopper comes in through
// back   - the far wall, backed by coolers and the stockroom
// left   - the side wall to the left of someone facing in from the entrance
// right  - the side wall to the right
// centre - the interior: the numbered aisle grid and GM floor, no wall
const WALLS = ['front', 'back', 'left', 'right', 'centre'];

// Where a grocery department conventionally sits. Keys are the department
// strings that actually occur in products.department and aisle_departments,
// lower-cased; aliases follow.
const DEPARTMENT_WALL = {
  // Perimeter, needing plumbing or refrigeration against an outside wall.
  'dairy': 'back',
  'meat & seafood': 'back',
  'meat': 'back',
  'seafood': 'back',
  'deli': 'back',
  'fresh produce': 'right',
  'produce': 'right',
  'bakery & bread': 'right',
  'bakery': 'right',
  'floral': 'front',
  // Interior grid.
  'frozen': 'centre',
  'beverages': 'centre',
  'snacks': 'centre',
  'pantry': 'centre',
  'household': 'centre',
  'health & beauty': 'centre',
  'baby': 'centre',
  'pharmacy': 'front',
  'other': 'centre',
};

const perimeter = (key, label, wall, departments) =>
  ({ key, label, kind: 'perimeter_department', wall, group: 'Fresh', departments });

const gm = (key, label, wall, group) =>
  ({ key, label, kind: 'general_merchandise', wall, group, departments: [] });

// EVERY DEPARTMENT, UNDER ITS OWN NAME.
// The groups were Fresh / Apparel / Home / Electronics / Toys & Sports /
// Seasonal & Outdoor / Other / Health & Beauty - and "Other" was a drawer
// holding crafts, party, office and pets, while Auto Care was filed under
// Seasonal. A shopper looking for the auto department could not find it, and
// anything in the drawer was effectively unmappable.
//
// Groups are now the departments a shopper would actually name, and nothing
// is filed under a word that means nothing.

// The fresh perimeter every grocery format shares. Dairy last: it is the
// deepest point of the loop, which is why milk is the longest walk in the shop.
const FRESH_PERIMETER = [
  perimeter('produce', 'Produce', 'right', ['Fresh Produce']),
  perimeter('bakery', 'Bakery & Bread', 'right', ['Bakery & Bread']),
  perimeter('deli', 'Deli', 'back', ['Deli']),
  perimeter('meat_seafood', 'Meat & Seafood', 'back', ['Meat & Seafood']),
  perimeter('dairy', 'Dairy, Milk & Eggs', 'back', ['Dairy']),
];

// The dry grocery a shopper walks the centre aisles for. These were missing
// entirely: only the fresh perimeter was offered, so there was nowhere to pin
// the half of the grocery department that sits in the middle of the shop.
const GROCERY_CENTRE = [
  { key: 'pantry', label: 'Pantry & Canned', kind: 'perimeter_department', wall: 'centre', group: 'Grocery', departments: ['Pantry'] },
  { key: 'beverages', label: 'Beverages', kind: 'perimeter_department', wall: 'centre', group: 'Grocery', departments: ['Beverages'] },
  { key: 'snacks', label: 'Snacks', kind: 'perimeter_department', wall: 'centre', group: 'Grocery', departments: ['Snacks'] },
  { key: 'breakfast', label: 'Breakfast & Cereal', kind: 'perimeter_department', wall: 'centre', group: 'Grocery', departments: [] },
  { key: 'frozen', label: 'Frozen', kind: 'perimeter_department', wall: 'centre', group: 'Grocery', departments: ['Frozen'] },
];

// A Supercenter's non-grocery half, by department rather than by drawer.
const SUPERCENTER_GM = [
  gm('apparel_womens', "Women's Clothing", 'left', 'Apparel'),
  gm('apparel_mens', "Men's Clothing", 'left', 'Apparel'),
  gm('apparel_girls', "Girls' Clothing", 'left', 'Apparel'),
  gm('apparel_boys', "Boys' Clothing", 'left', 'Apparel'),
  gm('apparel_baby', 'Baby Clothing', 'left', 'Apparel'),
  gm('shoes', 'Shoes', 'left', 'Apparel'),
  gm('jewelry_accessories', 'Jewelry & Accessories', 'front', 'Apparel'),

  gm('home_bedding', 'Bedding', 'centre', 'Home'),
  gm('home_bath', 'Bath', 'centre', 'Home'),
  gm('home_kitchen', 'Kitchen & Dining', 'centre', 'Home'),
  gm('home_furniture', 'Furniture', 'centre', 'Home'),
  gm('home_decor', 'Home Decor', 'centre', 'Home'),
  gm('home_storage', 'Storage & Organization', 'centre', 'Home'),
  gm('home_appliances', 'Appliances', 'centre', 'Home'),

  gm('electronics', 'Electronics', 'centre', 'Electronics'),
  gm('video_games', 'Video Games', 'centre', 'Electronics'),
  gm('cell_phones', 'Cell Phones', 'centre', 'Electronics'),
  gm('movies_music', 'Movies & Music', 'centre', 'Electronics'),

  gm('toys', 'Toys', 'centre', 'Toys'),
  gm('sporting_goods', 'Sporting Goods', 'back', 'Sporting Goods'),
  gm('outdoor_rec', 'Outdoor Recreation', 'back', 'Sporting Goods'),

  // Its own department, not a footnote to Seasonal.
  gm('auto_care', 'Auto Care Center', 'back', 'Auto'),
  gm('auto_parts', 'Auto Parts & Accessories', 'back', 'Auto'),
  gm('tires', 'Tires & Batteries', 'back', 'Auto'),

  gm('garden_center', 'Garden Center', 'back', 'Garden & Outdoor'),
  gm('outdoor_patio', 'Patio & Grills', 'back', 'Garden & Outdoor'),
  gm('hardware', 'Hardware', 'back', 'Hardware & Paint'),
  gm('paint', 'Paint', 'back', 'Hardware & Paint'),

  gm('pharmacy_counter', 'Pharmacy', 'front', 'Pharmacy'),
  gm('vision_center', 'Vision Center', 'front', 'Pharmacy'),
  gm('health_wellness', 'Health & Wellness', 'centre', 'Health & Beauty'),
  gm('beauty', 'Beauty', 'centre', 'Health & Beauty'),
  gm('personal_care', 'Personal Care', 'centre', 'Health & Beauty'),

  gm('baby_care', 'Baby Care', 'centre', 'Baby'),
  gm('pets', 'Pet Supplies', 'centre', 'Pets'),
  gm('crafts_sewing', 'Crafts & Sewing', 'centre', 'Crafts'),
  gm('party_occasions', 'Party & Occasions', 'centre', 'Party'),
  gm('office_school', 'Office & School Supplies', 'centre', 'Office & School'),
  gm('seasonal', 'Seasonal', 'centre', 'Seasonal'),
];

// Target runs a smaller grocery and a larger apparel/home floor, and puts
// apparel at the front where Walmart puts registers.
const TARGET_GM = [
  gm('apparel_womens', "Women's Clothing", 'front', 'Apparel'),
  gm('apparel_mens', "Men's Clothing", 'front', 'Apparel'),
  gm('apparel_kids', "Kids' Clothing", 'front', 'Apparel'),
  gm('apparel_baby', 'Baby Clothing', 'front', 'Apparel'),
  gm('shoes', 'Shoes', 'front', 'Apparel'),
  gm('accessories', 'Accessories', 'front', 'Apparel'),
  gm('beauty', 'Beauty', 'centre', 'Health & Beauty'),
  gm('health_wellness', 'Health & Wellness', 'centre', 'Health & Beauty'),
  gm('pharmacy_counter', 'Pharmacy', 'front', 'Pharmacy'),
  gm('baby_care', 'Baby Care', 'centre', 'Baby'),
  gm('home_decor', 'Home Decor', 'centre', 'Home'),
  gm('home_kitchen', 'Kitchen & Dining', 'centre', 'Home'),
  gm('home_bedding', 'Bedding & Bath', 'centre', 'Home'),
  gm('home_furniture', 'Furniture', 'centre', 'Home'),
  gm('home_storage', 'Storage & Organization', 'centre', 'Home'),
  gm('electronics', 'Electronics', 'centre', 'Electronics'),
  gm('video_games', 'Video Games', 'centre', 'Electronics'),
  gm('toys', 'Toys', 'centre', 'Toys'),
  gm('sporting_goods', 'Sporting Goods', 'centre', 'Sporting Goods'),
  gm('stationery_office', 'Stationery & Office', 'centre', 'Office & School'),
  gm('party_occasions', 'Party & Occasions', 'centre', 'Party'),
  gm('pets', 'Pet Supplies', 'centre', 'Pets'),
  gm('luggage', 'Luggage', 'centre', 'Seasonal'),
  gm('seasonal', 'Seasonal', 'centre', 'Seasonal'),
];

// A Neighborhood Market is grocery plus the few small non-grocery sections it
// genuinely has. Listing them is the point: a shopper should see its real
// departments, not a Supercenter's list with most of it missing.
const NEIGHBORHOOD_EXTRAS = [
  gm('pharmacy_counter', 'Pharmacy', 'front', 'Pharmacy'),
  gm('health_wellness', 'Health & Wellness', 'centre', 'Health & Beauty'),
  gm('beauty', 'Beauty & Personal Care', 'centre', 'Health & Beauty'),
  gm('baby_care', 'Baby Care', 'centre', 'Baby'),
  gm('pets', 'Pet Supplies', 'centre', 'Pets'),
  gm('household', 'Household & Cleaning', 'centre', 'Household'),
];

const ZONE_PRESETS = {
  // Grocery perimeter plus the full General Merchandise half.
  'walmart:supercenter': [
    ...FRESH_PERIMETER,
    ...GROCERY_CENTRE,
    ...SUPERCENTER_GM,
  ],
  // Grocery only. A Neighborhood Market has NO general merchandise, so it gets
  // no GM zones - offering Clothing here would invite wrong contributions.
  'walmart:neighborhood_market': [
    ...FRESH_PERIMETER,
    ...GROCERY_CENTRE,
    ...NEIGHBORHOOD_EXTRAS,
  ],
  'target:standard': [
    perimeter('produce', 'Produce', 'back', ['Fresh Produce']),
    perimeter('bakery', 'Bakery & Bread', 'back', ['Bakery & Bread']),
    perimeter('dairy', 'Dairy, Milk & Eggs', 'back', ['Dairy']),
    ...GROCERY_CENTRE.filter((z) => z.key !== 'frozen'),
    perimeter('frozen', 'Frozen', 'back', ['Frozen']),
    ...TARGET_GM,
  ],
  'whole_foods_market:standard': [
    ...FRESH_PERIMETER,
    perimeter('frozen', 'Frozen', 'centre', ['Frozen']),
    { key: 'prepared_foods', label: 'Prepared Foods', kind: 'perimeter_department', wall: 'front', group: 'Fresh', departments: [] },
    { key: 'specialty_cheese', label: 'Specialty Cheese', kind: 'perimeter_department', wall: 'back', group: 'Fresh', departments: [] },
    { key: 'wellness_bodycare', label: 'Whole Body / Wellness', kind: 'general_merchandise', wall: 'centre', group: 'Health & Beauty', departments: [] },
    { key: 'floral', label: 'Floral', kind: 'perimeter_department', wall: 'front', group: 'Fresh', departments: ['Floral'] },
  ],
};

// Any other format: the fresh perimeter is safe to assume of any grocer. GM is
// not, so an unknown format is offered none.
const GENERIC_ZONES = [
  ...FRESH_PERIMETER,
  perimeter('frozen', 'Frozen', 'centre', ['Frozen']),
];

/** Does this format carry non-grocery departments at all? */
function hasGeneralMerchandise(formatKey) {
  const zones = ZONE_PRESETS[String(formatKey || '').toLowerCase()];
  if (!zones) return false;
  return zones.some((z) => z.kind === 'general_merchandise');
}

/**
 * Zones to offer for a store format.
 * @returns {{zones: Array, groups: string[], isPreset: boolean, hasGeneralMerchandise: boolean}}
 */
// ── WHAT SHAPE A DEPARTMENT IS ON THE FLOOR ──────────────────
// A department is not one shape. The Deli, the meat case, the dairy wall and
// the cheese counter are SERVICE COUNTERS: a few feet deep, running along a
// wall for as far as the refrigeration does. Produce, Bakery, Frozen and the
// whole general-merchandise floor are AREAS a shopper walks into.
//
// Drawing both as the same box made the counters swallow a quarter of the
// canvas each and left no room for the sections that genuinely are that big.
// This is store knowledge, not a drawing preference, so it ships with the
// zone rather than being guessed in the app.
//
// Dairy is a counter even though it is long: it is a wall of coolers one
// person deep, not floor you cross.
const COUNTER_ZONES = new Set([
  'deli',
  'meat_seafood',
  'dairy',
  'specialty_cheese',
  'prepared_foods',
  'seafood',
  'butcher',
  'cheese',
]);

/** 'counter' - a strip along a wall. 'section' - an area you walk into. */
function shapeForZone(key) {
  return COUNTER_ZONES.has(String(key || '').toLowerCase()) ? 'counter' : 'section';
}

function zonesForFormat(formatKey) {
  const key = String(formatKey || '').toLowerCase();
  const preset = ZONE_PRESETS[key];
  const zones = (preset || GENERIC_ZONES).map((z) => ({ ...z, shape: shapeForZone(z.key) }));
  const groups = [];
  zones.forEach((z) => { if (z.group && !groups.includes(z.group)) groups.push(z.group); });
  return {
    zones,
    groups,
    isPreset: !!preset,
    hasGeneralMerchandise: hasGeneralMerchandise(key),
  };
}

/** The conventional wall for a grocery department name, or null if unknown. */
function presumedWallForDepartment(name) {
  if (!name) return null;
  const k = String(name).trim().toLowerCase();
  return DEPARTMENT_WALL[k] || null;
}

/**
 * The departments a shopper will find along the back wall of this format.
 * Used to tell a route "cut to the back" instead of walking the aisle grid.
 */
function backWallDepartments(formatKey) {
  const { zones } = zonesForFormat(formatKey);
  return zones
    .filter((z) => z.wall === 'back' && z.kind === 'perimeter_department')
    .flatMap((z) => z.departments);
}

/** Zone lookup by key, within one format. */
function zoneByKey(formatKey, key) {
  const want = String(key || '').trim().toLowerCase();
  return zonesForFormat(formatKey).zones.find((z) => z.key === want) || null;
}

/**
 * Fill in a convention for every stop an assembled layout left without a wall,
 * and label which is which. Observed walls are never overwritten.
 *
 * @param {object} layout  assembleLayout() output
 * @param {string} formatKey
 */
function applyPresumedWalls(layout, formatKey) {
  const byKey = new Map(zonesForFormat(formatKey).zones.map((z) => [z.key, z]));
  const stamp = (row, presumed) => {
    if (row.wall) return { ...row, wallSource: 'observed' };
    if (!presumed) return { ...row, wall: null, wallSource: null };
    return { ...row, wall: presumed, wallSource: 'convention' };
  };
  return {
    ...layout,
    aisles: (layout.aisles || []).map((a) => stamp(a, 'centre')),
    zones: (layout.zones || []).map((z) => {
      const preset = byKey.get(z.zone_key);
      return { ...stamp(z, preset ? preset.wall : null), label: preset ? preset.label : null, kind: preset ? preset.kind : null, group: preset ? preset.group : null };
    }),
    landmarks: (layout.landmarks || []).map((l) => stamp(l, null)),
  };
}

// ============================================================
// INFERRING A WALL FROM WHAT AN AISLE STOCKS
//
// Walls do not have to wait for a contributor. Store 100's catalogue already
// says where its outer edges are: Dairy sits in A25-A29, Meat in A28-A29 and
// AC1-AC4, Bakery in A30 and AB4-AB6, while Produce holds A1 and AP1-AP12.
// The refrigerated fresh departments occupy the HIGHEST aisle numbers, which
// is what happens when numbering runs across the grid and finishes at the back
// wall, and produce holds the lowest with a prefix of its own at the front.
//
// So an aisle whose stock is mostly a back-wall department is very probably on
// the back wall. That is evidence, not observation, and it ranks between the
// two: a contributor who walked it wins, and it beats the format convention.
//
//   observed   - somebody walked it and tapped the wall
//   inferred   - this store's own stock implies it
//   convention - the format usually looks like this
// ============================================================

const WALL_SOURCE_RANK = { observed: 3, inferred: 2, convention: 1 };

// WHY THE DEPARTMENT ALONE IS NOT ENOUGH
// products.department conflates three states that live in three places.
// Store 100's A6 is Great Value FROZEN Whole Snapper and Marketside FROZEN
// Mussels; A9 is StarKist CANNED tuna and Beach Cliff sardines. All of it is
// filed under 'Meat & Seafood', so inferring from the department alone put
// both aisles on the back wall - telling a shopper that tinned tuna is at the
// meat counter. Frozen goes to the freezers and tinned to dry grocery, both in
// the centre, whatever department they are filed under.
//
// Matched on word boundaries so "Canned" is caught and "Cannellini" is not.
const NON_PERIMETER_MARKERS = /\b(frozen|canned|tinned|jarred|dried|dehydrated|shelf[- ]stable|instant|powdered|evaporated|condensed|jerky|pouch|in\s+(\w+\s+)?(water|oil|brine|syrup|sauce))\b/i;

/**
 * The wall a single product implies, which is its department's wall unless the
 * product is plainly not fresh.
 *
 * @param {string} name       products.name
 * @param {string} department products.department
 */
function wallForProduct(name, department) {
  const wall = presumedWallForDepartment(department);
  if (!wall) return null;
  // Only fresh perimeter walls can be overridden this way: a frozen pizza is
  // already centre, and tinned tomatoes in Pantry are already centre.
  if (wall === 'centre' || wall === 'front') return wall;
  if (NON_PERIMETER_MARKERS.test(String(name || ''))) return 'centre';
  return wall;
}

/**
 * The wall an aisle is probably on, from the departments it stocks.
 *
 * @param {Object<string, number>} departmentCounts e.g. { Dairy: 15, Pantry: 3 }
 * @param {{minShare?: number, minItems?: number}} [opts]
 *   minShare - how dominant one wall's departments must be before we claim it.
 *              Below it we return null rather than guess from a mixed aisle.
 * @returns {{wall: string|null, share: number, items: number}}
 */
function inferWallForAisle(departmentCounts, opts = {}) {
  const minShare = opts.minShare ?? 0.6;
  const minItems = opts.minItems ?? 3;

  const byWall = {};
  let total = 0;
  for (const [dept, count] of Object.entries(departmentCounts || {})) {
    const n = Number(count) || 0;
    if (n <= 0) continue;
    total += n;
    // Either a pre-resolved "wall:back" key from inferWallsFromStock, or a
    // raw department name when called directly.
    const wall = dept.startsWith('wall:') ? dept.slice(5) : presumedWallForDepartment(dept);
    if (!wall || !WALLS.includes(wall)) continue;  // unmapped: counted, unassigned
    byWall[wall] = (byWall[wall] || 0) + n;
  }
  // A two-item aisle is not evidence of anything.
  if (total < minItems) return { wall: null, share: 0, items: total };

  const ranked = Object.entries(byWall).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (ranked.length === 0) return { wall: null, share: 0, items: total };

  const [wall, count] = ranked[0];
  const share = count / total;
  if (share < minShare) return { wall: null, share: Number(share.toFixed(2)), items: total };
  return { wall, share: Number(share.toFixed(2)), items: total };
}

/**
 * Infer a wall for every aisle in a store from its stock.
 *
 * Rows may be pre-aggregated ({aisle_number, department, n}) or one per
 * product ({aisle_number, department, name}). Pass names when you have them:
 * without them, frozen and tinned fish drag their aisle onto the back wall.
 *
 * @param {Array<{aisle_number: string, department: string, n?: number, name?: string}>} rows
 * @returns {Object<string, {wall: string|null, share: number, items: number}>}
 */
function inferWallsFromStock(rows, opts) {
  const perAisle = new Map();
  for (const r of rows || []) {
    const aisle = r && r.aisle_number ? String(r.aisle_number).trim().toUpperCase() : null;
    if (!aisle) continue;             // unaisled stock says nothing about walls
    if (!perAisle.has(aisle)) perAisle.set(aisle, {});
    const counts = perAisle.get(aisle);
    // Bucket by the wall the product itself implies, under a synthetic key, so
    // a frozen salmon in Meat & Seafood counts towards centre, not the back.
    const wall = r.name !== undefined
      ? wallForProduct(r.name, r.department)
      : presumedWallForDepartment(r.department);
    const key = wall ? `wall:${wall}` : (r.department || 'Other');
    counts[key] = (counts[key] || 0) + (Number(r.n) || 1);
  }
  const out = {};
  for (const [aisle, counts] of perAisle) out[aisle] = inferWallForAisle(counts, opts);
  return out;
}

/**
 * Settle on one wall per stop from all three kinds of evidence.
 * Observed beats inferred beats convention; equal rank keeps the incumbent.
 */
function resolveWall(candidates) {
  let best = { wall: null, wallSource: null };
  for (const c of candidates || []) {
    if (!c || !c.wall || !c.wallSource) continue;
    if (!best.wall || WALL_SOURCE_RANK[c.wallSource] > WALL_SOURCE_RANK[best.wallSource]) {
      best = { wall: c.wall, wallSource: c.wallSource, ...(c.share !== undefined ? { wallShare: c.share } : {}) };
    }
  }
  return best;
}

module.exports = {
  WALLS,
  WALL_SOURCE_RANK,
  inferWallForAisle,
  inferWallsFromStock,
  wallForProduct,
  NON_PERIMETER_MARKERS,
  resolveWall,
  ZONE_PRESETS,
  GENERIC_ZONES,
  DEPARTMENT_WALL,
  zonesForFormat,
  shapeForZone,
  zoneByKey,
  hasGeneralMerchandise,
  presumedWallForDepartment,
  backWallDepartments,
  applyPresumedWalls,
};
