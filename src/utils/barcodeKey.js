// src/utils/barcodeKey.js
// ============================================================
// A product's barcode is its identity. If the wrong string lands there, the
// product fragments: every scan becomes a new product and price history never
// accumulates.
//
// That is what happened. Walmart shelf tags print a QR short-link next to the
// price. The vision OCR was asked for a "upc", the link was the only
// code-shaped string on the tag, and POST /api/products/batch-price accepted
// whatever the client sent - its only check was `if (!barcode) continue`.
// 303 products ended up keyed by a w-mt.co link, and 32 product names exist
// 2-7 times over because each photo of the same tag produced a new token.
// "AB SPAGHETTI 24OZ" is five products at $1.98, $1.33, $2.98, $3.32 and
// $2.12, instead of one product with five price observations.
//
// Two jobs here:
//   isUsableBarcode  - is this string actually a product code?
//   deriveScanKey    - when it is not, produce a STABLE key from the product
//                      name, so repeat scans of the same item converge on one
//                      row instead of multiplying.
// ============================================================

const crypto = require('crypto');

// Lengths that real retail symbologies use.
//   EAN-8 8 | UPC-A 12 | EAN-13 13 | ITF-14 14
// Loose produce is sold on 4-5 digit PLU codes, which are not barcodes but
// are a legitimate stable identity for an apple.
const BARCODE_LENGTHS = new Set([4, 5, 8, 12, 13, 14]);

// Keys this system mints itself, one prefix per source of truth:
//   WMT-  Walmart import bundles (item id)
//   WFM-  Whole Foods import bundles (ASIN; its readme is explicit that the
//         ASIN must not be read as a UPC, so it can only ever be synthetic)
//   TGT-  Target fallback. Target supplies real GTINs and is keyed on those,
//         so this is here for a drop that arrives without one.
//   SCAN- from deriveScanKey below
// Adding a prefix here without adding it to the client's mirror in
// src/utils/barcode.js makes those products silently untappable: the row
// renders with no chevron and the detail screen is unreachable. That is what
// happened to 349 Whole Foods products, 221 of them with image galleries.
const SYNTHETIC_PREFIX = /^(WMT|WFM|TGT|SCAN)-/;

/**
 * True when `value` can serve as a product identity.
 *
 * Rejects URLs outright: a shelf-tag short-link is per-photo, not
 * per-product, so it is the opposite of an identity.
 */
function isUsableBarcode(value) {
  if (value === null || value === undefined) return false;
  const s = String(value).trim();
  if (!s) return false;

  // Keys we minted. Trust the shape, not the content.
  if (SYNTHETIC_PREFIX.test(s)) return /^(WMT|WFM|TGT|SCAN)-[A-Za-z0-9]+$/.test(s);

  // Anything resembling a link is a capture artefact, never an identity.
  if (/(^https?:|^www\.|\.co\/|\.com|\.net|\.org|\/q\/)/i.test(s)) return false;

  // A real code is digits only.
  if (!/^[0-9]+$/.test(s)) return false;

  // A run of one repeated digit is a placeholder, not a product.
  if (/^(\d)\1+$/.test(s)) return false;

  return BARCODE_LENGTHS.has(s.length);
}

/**
 * Why a value was rejected, for the per-row result the client sees.
 */
function rejectionReason(value) {
  if (value === null || value === undefined || !String(value).trim()) return 'empty';
  const s = String(value).trim();
  if (/(^https?:|^www\.|\.co\/|\.com|\.net|\.org|\/q\/)/i.test(s)) return 'url_not_barcode';
  if (!/^[0-9]+$/.test(s)) return 'not_numeric';
  if (/^(\d)\1+$/.test(s)) return 'repeated_digit_placeholder';
  if (!BARCODE_LENGTHS.has(s.length)) return `wrong_length_${s.length}`;
  return 'unknown';
}

/**
 * Normalise a product name for keying: case, punctuation and whitespace all
 * vary between captures of the same tag, and none of them change identity.
 * Size and count are deliberately KEPT - "16.9 fl oz, 24 Count" is a
 * different product from "16.9 fl oz, 40 Count", and the digits are what
 * tell them apart.
 */
function normalizeName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[‘’“”]/g, "'")
    .replace(/[^a-z0-9.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A stable synthetic key for a product whose barcode is unusable.
 *
 * Same name in, same key out - which is the whole point: the second scan of
 * a shelf tag lands on the row the first one created, and the price becomes
 * history rather than a new product.
 *
 * Returns null for a name too thin to identify anything; the caller should
 * reject the row rather than invent an identity.
 */
function deriveScanKey(name) {
  const norm = normalizeName(name);
  if (norm.length < 3) return null;
  const hash = crypto.createHash('sha256').update(norm).digest('hex').slice(0, 16);
  return `SCAN-${hash}`;
}

/**
 * Resolve the key to write for one scanned row.
 *
 * { key, source, reason } where source is:
 *   'barcode' - the client's value was a real code, used as-is
 *   'derived' - the value was unusable, key derived from the name
 *   null      - unusable and no usable name either; reject the row
 */
function resolveProductKey({ barcode, name }) {
  if (isUsableBarcode(barcode)) {
    return { key: String(barcode).trim(), source: 'barcode', reason: null };
  }
  const reason = rejectionReason(barcode);
  const derived = deriveScanKey(name);
  if (derived) return { key: derived, source: 'derived', reason };
  return { key: null, source: null, reason: `${reason}_and_no_usable_name` };
}

module.exports = {
  isUsableBarcode,
  rejectionReason,
  normalizeName,
  deriveScanKey,
  resolveProductKey,
  BARCODE_LENGTHS,
};
