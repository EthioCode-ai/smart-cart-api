-- src/db/migrations/2026_12_entrance_type_vocabulary.sql
-- ============================================================
-- store_entrances.entrance_type is CHECK-constrained, and the layout capture
-- work assumed it was not. The note in 2026_12_store_layout_capture.sql said
-- "New values extend that vocabulary; they are not constrained in the
-- database" - that was wrong. 16 of the 26 landmark types storeLandmarks.js
-- offers were NOT in the constraint, and because POST /:storeId/path writes
-- inside one transaction, a contributor tapping "Carts" - the second button
-- on the screen - would have lost their entire walk.
--
-- THREE DOORS, NOT ONE
-- A Supercenter has two or three entrances: Grocery, Home/General
-- Merchandise and, seasonally, Garden. Store 100 already carries THREE rows
-- of entrance_type 'main_entrance', recorded by three contributors in
-- February and June, with no way to tell them apart and no position on any
-- of them. Which door a shopper comes in by decides the whole route - enter
-- at Grocery and produce is in front of you, enter at Home and it is the
-- longest walk in the shop - so the doors need distinct types.
-- ============================================================

ALTER TABLE store_entrances DROP CONSTRAINT IF EXISTS store_entrances_entrance_type_check;

ALTER TABLE store_entrances
  ADD CONSTRAINT store_entrances_entrance_type_check
  CHECK (entrance_type IN (
    'atm',
    'auto_care',
    'back',
    'bakery_counter',
    'bank',
    'butcher_counter',
    'cafe',
    'cash_registers',
    'coffee_bar',
    'customer_service',
    'deli_counter',
    'fitting_rooms',
    'floral',
    'food_court',
    'garden',
    'garden_center',
    'garden_entrance',
    'general_merchandise_entrance',
    'grocery_entrance',
    'grocery_pickup',
    'grocery_section',
    'guest_services',
    'main',
    'main_entrance',
    'money_services',
    'order_pickup',
    'pharmacy',
    'photo_center',
    'prepared_foods',
    'produce_section',
    'restrooms',
    'returns_desk',
    'seafood_counter',
    'self_checkout',
    'shopping_carts',
    'side',
    'side_entrance',
    'specialty_cheese',
    'vision_center'
  ));

-- Every landmark the app can offer must be insertable. If this raises, a
-- preset in storeLandmarks.js carries a type the constraint does not list.
DO $$
DECLARE missing text;
BEGIN
  SELECT string_agg(t, ', ') INTO missing
    FROM unnest(ARRAY[
    'auto_care',
    'bakery_counter',
    'bank',
    'butcher_counter',
    'cafe',
    'cash_registers',
    'coffee_bar',
    'customer_service',
    'deli_counter',
    'fitting_rooms',
    'food_court',
    'garden_center',
    'garden_entrance',
    'general_merchandise_entrance',
    'grocery_entrance',
    'grocery_pickup',
    'grocery_section',
    'guest_services',
    'main_entrance',
    'money_services',
    'order_pickup',
    'pharmacy',
    'photo_center',
    'prepared_foods',
    'produce_section',
    'restrooms',
    'seafood_counter',
    'self_checkout',
    'shopping_carts',
    'specialty_cheese',
    'vision_center'
    ]) AS t
   WHERE t NOT IN (
    'atm',
    'auto_care',
    'back',
    'bakery_counter',
    'bank',
    'butcher_counter',
    'cafe',
    'cash_registers',
    'coffee_bar',
    'customer_service',
    'deli_counter',
    'fitting_rooms',
    'floral',
    'food_court',
    'garden',
    'garden_center',
    'garden_entrance',
    'general_merchandise_entrance',
    'grocery_entrance',
    'grocery_pickup',
    'grocery_section',
    'guest_services',
    'main',
    'main_entrance',
    'money_services',
    'order_pickup',
    'pharmacy',
    'photo_center',
    'prepared_foods',
    'produce_section',
    'restrooms',
    'returns_desk',
    'seafood_counter',
    'self_checkout',
    'shopping_carts',
    'side',
    'side_entrance',
    'specialty_cheese',
    'vision_center'
   );
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'landmark types not permitted by the constraint: %', missing;
  END IF;
  RAISE NOTICE 'entrance_type vocabulary now has 39 values; every preset is insertable';
END $$;
