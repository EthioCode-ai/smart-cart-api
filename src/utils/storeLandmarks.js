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
// self_checkout, bakery_counter. New values extend that vocabulary; they are
// not constrained in the database, so adding one here is enough.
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
    { type: 'main_entrance', label: 'Entrance' },
    { type: 'shopping_carts', label: 'Carts' },
    { type: 'customer_service', label: 'Customer Service' },
    { type: 'pharmacy', label: 'Pharmacy' },
    { type: 'vision_center', label: 'Vision Center' },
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
    { type: 'main_entrance', label: 'Entrance' },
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

module.exports = { landmarksForFormat, PRESETS, GENERIC };
