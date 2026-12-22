// src/utils/storeLandmarks.js
// ============================================================
// The landmarks a shopper should be offered, per store format.
//
// Contribution has to be one tap. Typing "Customer Service" on a phone while
// standing in a shop is the reason the 9 Store 100 landmarks took as long as
// they did and still arrived with no position. So the app offers the landmarks
// a store of that format actually has, as buttons, and the shopper taps them
// in the order they walk past them.
//
// Keyed on stores.format_key, which 2026_12_market_price_store_scope.sql put
// on all 150 stores. A format we have no preset for falls back to the generic
// set rather than offering nothing.
//
// entrance_type values match what store_entrances already holds for Store 100:
// main_entrance, customer_service, pharmacy, restrooms, cash_registers,
// self_checkout, bakery_counter.
//
// ADDING A TYPE HERE IS NOT ENOUGH.
// store_entrances.entrance_type is CHECK-constrained. An earlier version of
// this comment claimed it was not, and 16 of the types below were rejected on
// insert - which, because POST /:storeId/path writes in one transaction, threw
// away the contributor's entire walk. A new type must be added to
// 2026_12_entrance_type_vocabulary.sql as well, and storeLandmarks.test.js
// fails if the two ever drift apart.
//
// MORE THAN ONE DOOR
// A Supercenter has two or three entrances - Grocery, Home/General
// Merchandise and, seasonally, Garden - and which one a shopper walks in by
// decides the whole route. Store 100 carries three undifferentiated
// 'main_entrance' rows from three contributors precisely because there was
// only ever one button to tap. Formats with more than one door name them.
// ============================================================

// Ordered roughly by how early a shopper meets them, so the buttons read in a
// natural sequence rather than alphabetically.
const GENERIC = [
  { type: 'main_entrance', label: 'Entrance' },
  { type: 'shopping_carts', label: 'Carts' },
  { type: 'customer_service', label: 'Customer Service' },
  { type: 'restrooms', label: 'Restrooms' },
  { type: 'bakery_counter', label: 'Bakery' },
  { type: 'deli_counter', label: 'Deli' },
  { type: 'butcher_counter', label: 'Butcher' },
  { type: 'seafood_counter', label: 'Seafood' },
  { type: 'cash_registers', label: 'Registers' },
  { type: 'self_checkout', label: 'Self-Checkout' },
];

const PRESETS = {
  'walmart:supercenter': [
    { type: 'grocery_entrance', label: 'Grocery Entrance' },
    { type: 'general_merchandise_entrance', label: 'Home / GM Entrance' },
    { type: 'garden_entrance', label: 'Garden Entrance' },
    { type: 'shopping_carts', label: 'Carts' },
    { type: 'customer_service', label: 'Customer Service' },
    { type: 'pharmacy', label: 'Pharmacy' },
    { type: 'vision_center', label: 'Vision Center' },
    { type: 'food_court', label: 'Food Court / Pizza' },
    { type: 'bank', label: 'Bank' },
    { type: 'restrooms', label: 'Restrooms' },
    { type: 'bakery_counter', label: 'Bakery' },
    { type: 'deli_counter', label: 'Deli' },
    { type: 'butcher_counter', label: 'Meat Counter' },
    { type: 'produce_section', label: 'Produce' },
    { type: 'garden_center', label: 'Garden Center' },
    { type: 'auto_care', label: 'Auto Care' },
    { type: 'money_services', label: 'Money Services' },
    { type: 'photo_center', label: 'Photo' },
    { type: 'grocery_pickup', label: 'Pickup' },
    { type: 'cash_registers', label: 'Registers' },
    { type: 'self_checkout', label: 'Self-Checkout' },
  ],
  // A Neighborhood Market is grocery-only: no vision centre, garden or auto.
  'walmart:neighborhood_market': [
    { type: 'main_entrance', label: 'Entrance' },
    { type: 'shopping_carts', label: 'Carts' },
    { type: 'customer_service', label: 'Customer Service' },
    { type: 'pharmacy', label: 'Pharmacy' },
    { type: 'restrooms', label: 'Restrooms' },
    { type: 'bakery_counter', label: 'Bakery' },
    { type: 'deli_counter', label: 'Deli' },
    { type: 'produce_section', label: 'Produce' },
    { type: 'grocery_pickup', label: 'Pickup' },
    { type: 'cash_registers', label: 'Registers' },
    { type: 'self_checkout', label: 'Self-Checkout' },
  ],
  'target:standard': [
    { type: 'main_entrance', label: 'Main Entrance' },
    { type: 'grocery_entrance', label: 'Grocery Entrance' },
    { type: 'shopping_carts', label: 'Carts' },
    { type: 'guest_services', label: 'Guest Services' },
    { type: 'pharmacy', label: 'Pharmacy' },
    { type: 'restrooms', label: 'Restrooms' },
    { type: 'cafe', label: 'Starbucks / Cafe' },
    { type: 'order_pickup', label: 'Order Pickup' },
    { type: 'fitting_rooms', label: 'Fitting Rooms' },
    { type: 'grocery_section', label: 'Grocery' },
    { type: 'cash_registers', label: 'Registers' },
    { type: 'self_checkout', label: 'Self-Checkout' },
  ],
  'whole_foods_market:standard': [
    { type: 'main_entrance', label: 'Entrance' },
    { type: 'shopping_carts', label: 'Carts' },
    { type: 'customer_service', label: 'Customer Service' },
    { type: 'restrooms', label: 'Restrooms' },
    { type: 'produce_section', label: 'Produce' },
    { type: 'bakery_counter', label: 'Bakery' },
    { type: 'butcher_counter', label: 'Meat' },
    { type: 'seafood_counter', label: 'Seafood' },
    { type: 'specialty_cheese', label: 'Specialty Cheese' },
    { type: 'prepared_foods', label: 'Prepared Foods' },
    { type: 'coffee_bar', label: 'Coffee Bar' },
    { type: 'cash_registers', label: 'Registers' },
    { type: 'self_checkout', label: 'Self-Checkout' },
  ],
};

/**
 * Landmarks to offer for a store format.
 * @param {string} formatKey stores.format_key, e.g. 'walmart:supercenter'
 * @returns {{landmarks: Array<{type:string,label:string}>, isPreset: boolean}}
 */
function landmarksForFormat(formatKey) {
  const key = String(formatKey || '').toLowerCase();
  const preset = PRESETS[key];
  return {
    landmarks: preset ? preset.slice() : GENERIC.slice(),
    // The client can say "we guessed this list" for an unknown format, and a
    // contributor can still add anything via the generic set.
    isPreset: !!preset,
  };
}

// ============================================================
// LANES (cross-aisles)
//
// A lane runs PERPENDICULAR to the shelving and divides one run of
// aisles from the next - Walmart calls the main one Action Alley. It matters
// because it is a SHORTCUT: it is how a shopper crosses from the front of the
// shop to the back wall without walking an aisle end to end. A route that
// does not know where they are can only go round the perimeter.
//
// WHY THESE ARE NAMED RATHER THAN NUMBERED
// A serial - lane_1, lane_2 - would be meaningless across
// contributors: my first lane is not yours, so the votes would never
// combine. Naming them by position gives every contributor the same handful
// of stable refs, and WHICH runs each one divides is then worked out from the
// aisles tapped either side of it.
// ============================================================
const LANES = [
  { type: 'front_cross', label: 'Front lane', hint: 'Runs along the tills' },
  { type: 'mid_cross', label: 'Middle lane', hint: 'Cuts through the aisles' },
  { type: 'back_cross', label: 'Back lane', hint: 'Runs along the back wall' },
  { type: 'side_cross', label: 'Side lane', hint: 'Along an end wall' },
];

// A Supercenter is wide enough to need a through-route between the grocery
// grid and the general merchandise floor; a small grocer rarely has one.
const WIDE_FORMAT_LANES = [
  { type: 'gm_cross', label: 'Grocery ↔ Home lane', hint: 'Between the two halves' },
];

const WIDE_FORMATS = ['walmart:supercenter', 'target:standard'];

/**
 * The lanes to offer for a store format.
 * @returns {{lanes: Array<{type:string,label:string,hint:string}>}}
 */
function lanesForFormat(formatKey) {
  const key = String(formatKey || '').toLowerCase();
  const extra = WIDE_FORMATS.includes(key) ? WIDE_FORMAT_LANES : [];
  return { lanes: [...LANES, ...extra].map((p) => ({ ...p })) };
}

module.exports = { landmarksForFormat, lanesForFormat, PRESETS, GENERIC, LANES };
