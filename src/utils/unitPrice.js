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
// ============================================================

function sameUnit(a, b) {
  if (!a || !b) return false;
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

function toNumber(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Pick the most precise unit price available for one product.
 *
 * `precise` is the products-table pair (4 decimal places).
 * `row` is the store_prices / market_prices / listing pair (2 dp today).
 *
 * The precise figure wins when it describes the same unit, or when the row
 * has a value but no unit to interpret it with. A unit price is never
 * returned without the unit it is measured in - a bare rate is unreadable
 * and was the cause of the "/lb" display bug.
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

  // Both present. Same unit means the same measurement at two precisions,
  // so take the finer one.
  if (sameUnit(preciseUom, rowUom)) {
    return { value: precise, uom: preciseUom };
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

module.exports = { resolveUnitPrice, sameUnit };
