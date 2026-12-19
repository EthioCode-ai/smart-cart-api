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
 * @returns {{items: Array<object>, located: number, unlocated: number,
 *            prefixOrderIsConvention: boolean}}
 */
function routeOrder(items, opts = {}) {
  const order = Array.isArray(opts.prefixOrder) && opts.prefixOrder.length
    ? opts.prefixOrder.map((p) => String(p).toUpperCase())
    : DEFAULT_PREFIX_ORDER;
  const key = opts.aisleKey || 'aisle';
  const list = Array.isArray(items) ? items : [];

  const decorated = list.map((item, index) => {
    const parsed = parseAisle(item?.[key] ?? item?.aisleNumber);
    return { item, index, parsed };
  });

  decorated.sort((a, b) => {
    // Items we cannot place go last, keeping their relative order.
    if (!a.parsed && !b.parsed) return a.index - b.index;
    if (!a.parsed) return 1;
    if (!b.parsed) return -1;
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
  return {
    items: decorated.map((d, i) => ({ ...d.item, walkOrder: i + 1, aisleLocated: !!d.parsed })),
    located,
    unlocated: decorated.length - located,
    // Within a run the order is physical. Across runs it is a convention, and
    // the caller should not present it as a verified route.
    prefixOrderIsConvention: !(Array.isArray(opts.prefixOrder) && opts.prefixOrder.length),
  };
}

module.exports = { routeOrder, parseAisle, DEFAULT_PREFIX_ORDER };
