// src/utils/unitPrice.js
// ============================================================
// A unit price is one measurement that this schema happens to store twice:
//
//   products.unit_price        numeric(10,4)   <- full precision
//   store_prices.unit_price    numeric(10,2)   <- rounded to cents
//   market_prices.unit_price   numeric(10,2)   <- rounded to cents
//
// Rounding a RATE to cents is lossy in a way that rounding a price is not.
// Bottled water at 0.008/fl oz becomes 0.01/fl oz - 25% high. Gallon milk
// at 0.025/fl oz becomes 0.03/fl oz - 20% high. On the Store 100 catalogue
// 149 of 230 rows differ between the two columns and 42 are under $0.10,
// where the error is plainly visible on screen.
//
// 2026_12_unit_price_precision.sql widens the two narrow columns and
// backfills them, so new writes keep their precision. This resolver stays
// as the read-side guard: any row written before that migration, or by a
// client that still rounds, is served from the more precise column as long
// as both describe the same unit.
//
// 2026-12-17: store_prices.unit_price and market_prices.unit_price are now
// numeric(12,4), so "the catalogue is the finer copy" is only true of rows
// written BEFORE that migration. products.unit_price is also GLOBAL, while a
// store_prices row is one store's observation. Preferring the catalogue
// whenever the units matched therefore served Store 100's rate at every other
// store: Great Value Whole Milk is $3.23 (2.5c/fl oz) at Supercenter #100 and
// $2.65 (2.1c/fl oz) at Neighborhood Market #2686, and the resolver labelled
// the $2.65 price "2.5c/fl oz". The catalogue now wins only when the row looks
// like that same catalogue figure rounded to cents - see isCentsQuantized.
// ============================================================

function sameUnit(a, b) {
  if (!a || !b) return false;
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

// A rate that sits exactly on a cent boundary. Pre-migration writers stored
// unit rates as numeric(_,2), so a legacy copy of a 4dp catalogue figure always
// lands here; a full-precision store observation such as 0.0210/fl oz does not.
function isCentsQuantized(v) {
  return Math.abs(v * 100 - Math.round(v * 100)) < 1e-9;
}

// Within half a cent, i.e. the row could be this figure rounded to cents.
function roundsToSameCent(precise, row) {
  return Math.abs(precise - row) <= 0.005 + 1e-9;
}

function toNumber(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Pick the most precise unit price available for one product.
 *
 * `precise` is the products-table pair - global, 4 decimal places.
 * `row` is the store_prices / market_prices / listing pair - one store's
 * observation, 4 decimal places since 2026_12_unit_price_precision.sql.
 *
 * The precise figure wins when the row is that same figure rounded to cents,
 * or when the row has a value but no unit to interpret it with. Otherwise the
 * store's own observation wins, because it is store-specific and the catalogue
 * is not. A unit price is never returned without the unit it is measured in -
 * a bare rate is unreadable and was the cause of the "/lb" display bug.
 */
function resolveUnitPrice({ preciseValue, preciseUom, rowValue, rowUom }) {
  const precise = toNumber(preciseValue);
  const row = toNumber(rowValue);

  // Nothing usable anywhere.
  if (precise === null && row === null) return { value: null, uom: null };

  // Only one side has a figure.
  if (row === null) {
    return preciseUom ? { value: precise, uom: preciseUom } : { value: null, uom: null };
  }
  if (precise === null) {
    return rowUom ? { value: row, uom: rowUom } : { value: null, uom: null };
  }

  // Both present and in the same unit. Two readings of one measurement, or two
  // different measurements? The catalogue figure is global, so it is only the
  // better answer when the row is that same figure rounded to cents by a
  // pre-migration writer. A row carrying sub-cent precision, or one that
  // disagrees by more than half a cent, is a genuine store observation and the
  // store is what the shopper is standing in.
  if (sameUnit(preciseUom, rowUom)) {
    if (isCentsQuantized(row) && roundsToSameCent(precise, row)) {
      return { value: precise, uom: preciseUom };
    }
    return { value: row, uom: rowUom };
  }

  // The row has a rate but no unit - the catalogue unit is the only reading
  // available, and the catalogue value is the one that matches it.
  if (!rowUom && preciseUom) {
    return { value: precise, uom: preciseUom };
  }

  // Genuinely different units. The store row is what was observed at the
  // shelf, so it wins; guessing a conversion would invent data.
  return { value: row, uom: rowUom };
}

module.exports = { resolveUnitPrice, sameUnit, isCentsQuantized };
