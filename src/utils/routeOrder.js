// src/utils/routeOrder.js
// ============================================================
// Walk order for a shopping list.
//
// WHAT THIS IS, AND WHAT IT IS NOT
// This is not a store map. We hold no coordinates, no entrance, no landmarks -
// the Store 100 aisle directory contains aisle codes and their contents and
// nothing else. What the codes DO carry is real structure: a prefix that names
// a run of shelving ("A" the centre grocery grid, "AP" produce, "J" a second
// run) and a number that increases along it. Sorting by prefix, then number,
// walks each run once instead of criss-crossing it. That is most of the
// practical value of a map and needs no new data.
//
// What it cannot know is how the runs relate to each other in space: whether A
// and J are parallel or opposite, which end the entrance is. So the ORDER OF
// PREFIXES is a convention, not a fact. The default puts perimeter departments
// first because that is how most supermarkets flow - produce, then meat, then
// the centre aisles, then chilled - and a caller who learns a store's real
// layout can pass its own order. Within a prefix the ordering is physical and
// reliable; across prefixes it is a reasonable guess, and the API says so by
// returning `prefixOrderIsConvention: true`.
//
// Aisle shapes this has to cope with, all live in the catalogue today:
//   "A27", "AP11", "AB5"  Walmart - letters + number
//   "G43"                 Target - letter + number
//   "13"                  Whole Foods - bare number
//   "Specialty Cheese"    Whole Foods - a named department, no number at all
// The last kind cannot be placed in a run, so those items sort to the end
// rather than being given a position they do not have.
// ============================================================

// Perimeter-first, a common supermarket flow. Anything unlisted keeps its
// alphabetical place after these.
const DEFAULT_PREFIX_ORDER = ['AP', 'GR', 'H', 'F', 'A', 'AB', 'AC', 'J'];

// ============================================================
// WALKING THE OUTER EDGES
//
// The prefix order above is a guess about how runs relate in space. When the
// caller knows which WALL each aisle is on - from storeZones, which infers it
// from what the store stocks - that guess can be replaced with the real shape
// of the building: a loop around the perimeter with a grid inside it.
//
// The default loop is how a shopper actually moves: in at the front, up the
// produce side, along the back wall where the coolers put Dairy, Meat and
// Deli, down the far side, and the centre grid last. It is still a convention
// about which way round the loop runs - a store whose entrance is on the other
// side runs it mirrored - so a caller that knows better passes its own, and
// the result says which it used.
//
// Within a wall the existing prefix+number ordering still applies, because
// that part was always physical rather than guessed.
// ============================================================
const DEFAULT_WALL_ORDER = ['front', 'right', 'back', 'left', 'centre'];

/** Resolve the wall for an aisle label from a map or a function. */
function wallFor(wallOf, label) {
  if (!wallOf || label === null || label === undefined) return null;
  const key = String(label).trim().toUpperCase();
  if (typeof wallOf === 'function') return wallOf(key) || null;
  // Accept both the raw label and its upper-cased form.
  return wallOf[key] || wallOf[String(label).trim()] || null;
}

/**
 * Split an aisle label into the run it belongs to and its place along it.
 * Returns null when the label names no run (a department name, or empty).
 */
function parseAisle(label) {
  if (label === null || label === undefined) return null;
  const s = String(label).trim().toUpperCase();
  if (!s) return null;
  // Letters then digits: A27, AP11, G43. Or bare digits: 13.
  const m = s.match(/^([A-Z]*)\s*(\d+)$/);
  if (!m) return null;
  const [, prefix, digits] = m;
  return { prefix, number: parseInt(digits, 10) };
}

/**
 * Rank a prefix. Listed prefixes come first in the given order; unlisted ones
 * follow, alphabetically, so a new store's codes degrade predictably instead
 * of landing in an arbitrary spot.
 */
function prefixRank(prefix, order) {
  const i = order.indexOf(prefix);
  return i === -1 ? order.length : i;
}

/**
 * Sort items into walk order.
 *
 * Pure and non-mutating: returns a new array. Items keep their own fields; the
 * caller decides whether to use the order or just read `walkOrder`.
 *
 * @param {Array<object>} items     anything with an `aisle` (or `aisleNumber`)
 * @param {object} [opts]
 * @param {string[]} [opts.prefixOrder] store's real run order, if known
 * @param {string}  [opts.aisleKey]     field holding the aisle label
 * @param {Object|Function} [opts.wallOf] aisle label -> wall, from storeZones.
 *        When given, the perimeter loop drives the order and the prefix order
 *        only breaks ties within a wall.
 * @param {string[]} [opts.wallOrder]   the loop, if the store's is known
 * @returns {{items: Array<object>, located: number, unlocated: number,
 *            prefixOrderIsConvention: boolean, wallOrderIsConvention: boolean|null,
 *            wallsUsed: string[]}}
 */
function routeOrder(items, opts = {}) {
  const order = Array.isArray(opts.prefixOrder) && opts.prefixOrder.length
    ? opts.prefixOrder.map((p) => String(p).toUpperCase())
    : DEFAULT_PREFIX_ORDER;
  const key = opts.aisleKey || 'aisle';
  const list = Array.isArray(items) ? items : [];

  const wallOrder = Array.isArray(opts.wallOrder) && opts.wallOrder.length
    ? opts.wallOrder.map((w) => String(w).toLowerCase())
    : DEFAULT_WALL_ORDER;
  const haveWalls = !!opts.wallOf;

  const decorated = list.map((item, index) => {
    const label = item?.[key] ?? item?.aisleNumber;
    const parsed = parseAisle(label);
    const wall = haveWalls ? wallFor(opts.wallOf, label) : null;
    // An aisle we know nothing about sorts with the centre grid rather than
    // being dropped out of the loop entirely.
    const wallRank = wall ? wallOrder.indexOf(wall) : -1;
    return {
      item, index, parsed, wall,
      wallRank: wallRank === -1 ? wallOrder.length : wallRank,
    };
  });

  decorated.sort((a, b) => {
    // Items we cannot place go last, keeping their relative order.
    if (!a.parsed && !b.parsed) return a.index - b.index;
    if (!a.parsed) return 1;
    if (!b.parsed) return -1;
    // The building's shape beats a guess about how its runs line up.
    if (haveWalls && a.wallRank !== b.wallRank) return a.wallRank - b.wallRank;
    const ra = prefixRank(a.parsed.prefix, order);
    const rb = prefixRank(b.parsed.prefix, order);
    if (ra !== rb) return ra - rb;
    // Same rank but different unlisted prefixes: alphabetical, so the result
    // is stable rather than dependent on input order.
    if (a.parsed.prefix !== b.parsed.prefix) {
      return a.parsed.prefix < b.parsed.prefix ? -1 : 1;
    }
    if (a.parsed.number !== b.parsed.number) return a.parsed.number - b.parsed.number;
    return a.index - b.index;
  });

  const located = decorated.filter((d) => d.parsed).length;
  const wallsUsed = haveWalls
    ? [...new Set(decorated.map((d) => d.wall).filter(Boolean))]
        .sort((x, y) => wallOrder.indexOf(x) - wallOrder.indexOf(y))
    : [];

  return {
    items: decorated.map((d, i) => ({
      ...d.item,
      walkOrder: i + 1,
      aisleLocated: !!d.parsed,
      ...(haveWalls ? { wall: d.wall } : {}),
    })),
    located,
    unlocated: decorated.length - located,
    // Within a run the order is physical. Across runs it is a convention, and
    // the caller should not present it as a verified route.
    prefixOrderIsConvention: !(Array.isArray(opts.prefixOrder) && opts.prefixOrder.length),
    // Which way round the loop runs is still a convention unless the caller
    // supplied one. null when walls were not used at all.
    wallOrderIsConvention: haveWalls
      ? !(Array.isArray(opts.wallOrder) && opts.wallOrder.length)
      : null,
    // The outer edges this particular basket touches.
    wallsUsed,
  };
}

module.exports = { routeOrder, parseAisle, wallFor, DEFAULT_PREFIX_ORDER, DEFAULT_WALL_ORDER };
