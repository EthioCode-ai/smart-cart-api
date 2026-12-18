// src/utils/ingredientMatch.js
// ============================================================
// Resolving a recipe ingredient to a real catalogue product.
//
// WHAT THIS REPLACES, and why it was wrong
//
//   WHERE LOWER(p.name) LIKE '%' || $1 || '%'
//   ORDER BY p.price DESC
//   LIMIT 1
//
// A substring match whose tie-break was "most expensive". Measured against
// production on 2026-12-18, that is not a near miss, it is the worst available
// answer every time:
//
//   lemon  -> $6.98  Gatorade Lemon-Lime
//   milk   -> $49.97 Similac Pro-Total Comfort Infant Formula
//   butter -> $8.05  Butterball Turkey Drumsticks
//   onion  -> $6.98  Rao's Homemade Caramelized Onion
//
// Three separate faults:
//   1. substring, so "butter" matches Buttermilk, Butterfly and Butterball;
//   2. ORDER BY price DESC, which actively selects the most expensive thing
//      that happens to contain the word - a sports drink over a lemon;
//   3. no plural handling, so "eggs" matched nothing at all.
//
// And it fed more than the price: the matched row's barcode and image_url were
// written onto the list item, so a wrong match also decided which product the
// row opened in the app - or, with no match, left the row with no barcode and
// therefore not tappable at all.
//
// HOW THIS RESOLVES INSTEAD
//
// Tiers, best first. Within a tier the SHORTEST name wins, because a bare
// "Fresh Lemons, 2 lb Bag" is the ingredient and "Gatorade Thirst Quencher,
// Lemon Lime Sports Drink, 28 fl oz" is a drink that mentions it.
//
//   1  exact name, singular or plural
//   2  the catalogue's own idea of WHAT THE PRODUCT IS agrees: product_intel's
//      product_type or product_subtype matches the term. This is the tier that
//      separates an ingredient from something merely flavoured like it:
//        Fresh Lemons        product_type "Lemons"      -> matches "lemon"
//        Gatorade Lemon-Lime product_type "soft drink"  -> does not
//        McCormick Garlic Salt  type "seasoning"        -> does not match "garlic"
//        Chicken Egg Rolls      type "frozen"           -> does not match "egg"
//   3  the term as a WHOLE WORD in the name (\y...\y), which is what keeps
//      "butter" away from Buttermilk and Butterball
//   4  trigram similarity, for spelling drift and word order
//
// `minTier` lets the caller demand category agreement. Recipe ingredients pass
// 3: Avi's rule is that the ingredient must be the actual ingredient, so when
// the catalogue cannot confirm WHAT a product is, the list row keeps the
// recipe's own wording and carries no product - no barcode, no price, no
// image. An honest blank beats Garlic Salt standing in for garlic.
//
// Rejections apply at every tier:
//   - product_intel->'is_not' containing the term. VEPI fingerprinted 312
//     products with negative knowledge precisely for this.
//   - age-restricted rows, as everywhere else user-facing.
//
// Preference, applied before name length: a product that HAS an image, because
// a list row that cannot show the item is half an answer.
//
// products.price is 0 for most rows (global prices are deliberately never
// written - see the bundle Readme), so price was never a usable signal here.
// ============================================================

// Produce names trail the part of the plant you are buying, so the last word
// is not always the food: "Ginger Root" is ginger, "Whole Garlic Bulb" and
// "Peeled Garlic Cloves" are garlic. Stripping these finds the real head noun.
//
// The list contains ONLY raw plant parts, never preparations, and that line is
// what keeps the rule honest:
//   "Ginger Root"    -> ginger   (root is the ginger)
//   "Garlic Cloves"  -> garlic   (cloves are the garlic)
//   "Garlic Powder"  -> powder   (powder is NOT garlic)
//   "Onion Rings"    -> rings    (rings are NOT onion)
//   "Potato Chips"   -> chips    (chips are NOT potatoes)
// Adding "powder", "rings" or "chips" here would undo the whole guard.
const PLANT_PARTS = [
  'root', 'roots', 'bulb', 'bulbs', 'clove', 'cloves', 'stalk', 'stalks',
  'sprig', 'sprigs', 'leaf', 'leaves', 'head', 'heads', 'bunch', 'bunches',
  'floret', 'florets', 'spear', 'spears', 'kernel', 'kernels',
];
const PART_RE = new RegExp(`\\s+(?:${PLANT_PARTS.join('|')})$`, 'i');

// Grocery filler that says nothing about WHICH product this is. Ignored when
// counting how many qualifiers a product_type piles on top of the ingredient,
// so "Fresh Whole Garlic Bulb" reads as plain garlic while "Elephant Garlic"
// and "Minced Garlic" read as qualified.
const GENERIC_WORDS = [
  'fresh', 'whole', 'organic', 'each', 'bag', 'bulk', 'premium', 'large',
  'small', 'medium', 'natural', 'classic', 'original', 'regular', 'value',
  'lb', 'lbs', 'oz', 'count', 'ct', 'pack', 'package', 'container', 'bottle',
  'jar', 'can', 'box', 'and', 'the', 'of', 'with', 'in', 'a',
];
// Same expression for Postgres, so both sides agree on what a head noun is.
const PART_SQL = `[[:space:]]+(${PLANT_PARTS.join('|')})$`;

/** The food word in a phrase: trailing plant parts removed, then the last word. */
function headNoun(text) {
  let s = String(text || '').toLowerCase().trim().replace(/[^a-z'\s]/g, ' ').replace(/\s+/g, ' ').trim();
  let prev = null;
  while (prev !== s) { prev = s; s = s.replace(PART_RE, '').trim(); }
  const words = s.split(' ').filter(Boolean);
  return words.length ? words[words.length - 1] : '';
}

// "Lemons" <-> "lemon". Deliberately crude: this is grocery nouns, not English.
// A real stemmer would turn "olives" into "oliv" and match nothing.
function variants(term) {
  const t = term.trim().toLowerCase();
  if (!t) return [];
  const out = new Set([t]);
  if (/oes$/.test(t)) out.add(t.slice(0, -2));                 // potatoes -> potato
  else if (/(ch|sh|ss|x|z)es$/.test(t)) out.add(t.slice(0, -2));   // peaches -> peach
  else if (/ies$/.test(t)) out.add(`${t.slice(0, -3)}y`);      // berries -> berry
  else if (/s$/.test(t) && !/ss$/.test(t)) out.add(t.slice(0, -1)); // eggs -> egg
  else {
    out.add(`${t}s`);
    if (/(ch|sh|ss|x|z)$/.test(t)) out.add(`${t}es`);
    if (/y$/.test(t)) out.add(`${t.slice(0, -1)}ies`);
  }
  return [...out];
}

// A recipe writes "2 large eggs, beaten" where the catalogue says "Eggs".
// Strip quantities, units and preparation so the noun is what gets matched.
const UNITS = [
  'cup', 'cups', 'tbsp', 'tablespoon', 'tablespoons', 'tsp', 'teaspoon', 'teaspoons',
  'oz', 'ounce', 'ounces', 'lb', 'lbs', 'pound', 'pounds', 'g', 'gram', 'grams',
  'kg', 'ml', 'l', 'liter', 'litre', 'clove', 'cloves', 'can', 'cans', 'package',
  'packages', 'pkg', 'bunch', 'bunches', 'slice', 'slices', 'pinch', 'dash',
  'stick', 'sticks', 'head', 'heads', 'sprig', 'sprigs', 'quart', 'pint',
];
const PREP = [
  'chopped', 'minced', 'diced', 'sliced', 'grated', 'shredded', 'beaten', 'melted',
  'softened', 'peeled', 'crushed', 'fresh', 'freshly', 'canned',
  'dried', 'large', 'small', 'medium', 'ripe', 'optional', 'to taste', 'finely',
  'roughly', 'thinly', 'cooked', 'uncooked', 'raw', 'warm', 'cold', 'room temperature',
  'divided', 'plus more', 'for serving', 'for garnish',
];

function coreNoun(raw) {
  let s = String(raw || '').toLowerCase();
  s = s.split(/,| - | \(|\bor\b/)[0];              // "eggs, beaten" -> "eggs"
  s = s.replace(/[\d]+([\/.][\d]+)?/g, ' ');        // drop 2, 1/2, 1.5
  s = s.replace(/[¼½¾⅓⅔⅛]/g, ' ');
  const drop = new Set([...UNITS, ...PREP.flatMap((p) => p.split(' '))]);
  s = s.split(/[^a-z']+/).filter((w) => w && !drop.has(w)).join(' ');
  return s.trim();
}

/**
 * Resolve one ingredient name to a catalogue product.
 *
 * @param {{query: Function}} db   anything with .query(sql, params)
 * @param {string} rawName         the ingredient as the recipe wrote it
 * @param {object} [opts]
 * @param {string} [opts.storeId]  prefer a product priced at this store
 * @param {number} [opts.minTier]  worst tier to accept (default 4 = anything).
 *                                 Pass 3 to require category agreement.
 * @returns {Promise<object|null>} the product row, or null when nothing is a
 *                                 defensible match. Null is a valid answer:
 *                                 a wrong product is worse than none, since it
 *                                 becomes the row's barcode, image and price.
 */
async function resolveIngredient(db, rawName, opts = {}) {
  const noun = coreNoun(rawName);
  if (!noun) return null;
  const forms = variants(noun);
  if (forms.length === 0) return null;

  // Word-boundary alternation: \y(lemon|lemons)\y
  const wordRe = `\\y(${forms.map((f) => f.replace(/[^a-z' ]/g, '')).filter(Boolean).join('|')})\\y`;

  const sql = `
    WITH candidate AS (
      SELECT p.*,
        CASE
          WHEN LOWER(p.name) = ANY($1::text[])                      THEN 1
          -- EQUALS, not contains. "garlic salt" contains garlic as a whole
          -- word and is not garlic; "chicken egg rolls" is not eggs.
          WHEN LOWER(COALESCE(p.product_intel->>'product_type','')) = ANY($1::text[])
            OR LOWER(COALESCE(p.product_intel->>'product_subtype','')) = ANY($1::text[])
            OR LOWER(COALESCE(p.product_type,'')) = ANY($1::text[])  THEN 2
          -- HEAD NOUN vs HEAD NOUN. English puts the head noun last on both
          -- sides, and SCA's product_type is specific rather than generic:
          --   "Russet Potatoes" -> potatoes     matches ingredient "potatoes"
          --   "Green Onions"    -> onions       matches "onion"
          --   "Roma Tomato"     -> tomato       matches "tomatoes"
          -- while the impostors fall out for the same reason:
          --   "Garlic Salt"        -> salt   is not garlic
          --   "Chicken Egg Rolls"  -> rolls  is not eggs
          --   "Potato Chips"       -> chips  is not potatoes
          -- product_TYPE only, never product_subtype: subtype is where the
          -- flavour lives, so Ragu Simply Roasted Garlic is type "pasta sauce"
          -- (what it is) and subtype "roasted garlic" (what it tastes of).
          -- Matching subtype here served a jar of sauce for "3 cloves garlic".
          WHEN LOWER(regexp_replace(regexp_replace(LOWER(COALESCE(p.product_intel->>'product_type','')), '${PART_SQL}', '', 'g'), '^.*[[:space:]]', '')) = ANY($6::text[])
            OR LOWER(regexp_replace(regexp_replace(LOWER(COALESCE(p.product_type,'')), '${PART_SQL}', '', 'g'), '^.*[[:space:]]', '')) = ANY($6::text[])  THEN 3
          WHEN LOWER(p.name) ~* $2                                  THEN 4
          WHEN similarity(LOWER(p.name), $3) > 0.30                 THEN 5
          ELSE 99
        END AS tier,
        similarity(LOWER(p.name), $3) AS sim
        FROM products p
       WHERE p.is_age_restricted = FALSE
         -- VEPI negative knowledge: the product itself says it is not this.
         AND NOT (COALESCE(p.product_intel->'is_not', '[]'::jsonb) ?| $1::text[])
         AND (LOWER(p.name) = ANY($1::text[])
              OR LOWER(COALESCE(p.product_intel->>'product_type','')) = ANY($1::text[])
              OR LOWER(COALESCE(p.product_intel->>'product_subtype','')) = ANY($1::text[])
              OR LOWER(COALESCE(p.product_type,'')) = ANY($1::text[])
              OR LOWER(regexp_replace(regexp_replace(LOWER(COALESCE(p.product_intel->>'product_type','')), '${PART_SQL}', '', 'g'), '^.*[[:space:]]', '')) = ANY($6::text[])
              OR LOWER(regexp_replace(regexp_replace(LOWER(COALESCE(p.product_type,'')), '${PART_SQL}', '', 'g'), '^.*[[:space:]]', '')) = ANY($6::text[])
              OR LOWER(p.name) ~* $2
              OR similarity(LOWER(p.name), $3) > 0.30)
    )
    SELECT c.*,
           (SELECT sp.price FROM store_prices sp
             WHERE sp.barcode = c.barcode AND sp.store_id = $4::uuid) AS store_price
      FROM candidate c
     WHERE c.tier <= $5
       -- A head-noun category match must still honour every word of the
       -- ingredient. Without this, "black pepper" matched the category
       -- "Pepper" and resolved to Fresh Red Bell Pepper - right head noun,
       -- entirely different food. Tiers 1 and 2 are already exact, so this
       -- applies only to the widened tiers.
       AND (c.tier <= 2
            OR NOT EXISTS (
              SELECT 1 FROM unnest($7::text[]) w
               WHERE LOWER(c.name) NOT LIKE '%'||w||'%'
                 AND LOWER(COALESCE(c.product_intel->>'product_type','')) NOT LIKE '%'||w||'%'
            ))
     ORDER BY c.tier ASC,
              -- within a head-noun match, prefer the one that also has the
              -- modifier: "whole milk" should not land on skim.
              (SELECT count(*) FROM unnest($7::text[]) w
                WHERE LOWER(c.name) NOT LIKE '%'||w||'%') ASC,
              -- STOCKED AT THE STORE BEING ASKED ABOUT, before any question of
              -- which is the nicer row. This has to outrank plainness and
              -- imagery: with one chain loaded every candidate was a Walmart
              -- product, so it never mattered; with four, a plainer product
              -- from another chain started winning and the caller got an item
              -- its own store does not sell. "salt" resolved to a Whole Foods
              -- jar when asked about Store 100, priced nowhere the shopper is.
              -- A correct item you can buy here beats a tidier one you cannot.
              (SELECT sp.price IS NULL FROM store_prices sp
                WHERE sp.barcode = c.barcode AND sp.store_id = $4::uuid) ASC NULLS LAST,
              -- Then the PLAINEST member of the category. Four products are
              -- genuinely garlic - Whole Garlic Bulb $0.72, Elephant Garlic
              -- $4.24, Minced Garlic $6.97, Peeled Garlic Cloves $3.07 - and a
              -- bare "garlic" means the first. Count the qualifier words the
              -- type adds beyond the ingredient itself, ignoring generic
              -- grocery filler and plant parts: "Whole Garlic Bulb" adds none,
              -- "Elephant" is a varietal and "Minced" a preparation the recipe
              -- did not ask for.
              (SELECT count(*) FROM unnest(
                 -- products.product_type FIRST. SCA assigns a specific type
                 -- ("Whole Garlic Bulb", "Elephant Garlic") while VEPI's intel
                 -- holds a broad category ("vegetable", "garlic"). Reading
                 -- intel first made the $0.72 whole bulb look qualified - its
                 -- intel is "vegetable", counted as one qualifier - while
                 -- Elephant Garlic looked plain, its intel being just "garlic".
                 -- The dearer, wrong-varietal item won a ranking built to
                 -- prefer the plainest.
                 string_to_array(LOWER(COALESCE(c.product_type, c.product_intel->>'product_type', '')), ' ')) w
                WHERE w <> ''
                  AND NOT (w = ANY($6::text[]))
                  AND NOT (w = ANY($7::text[]))
                  AND NOT (w = ANY($8::text[]))) ASC,
              -- a row that can show a picture is a better answer
              (c.image_url IS NULL) ASC,
              -- "Fresh Lemons, 2 lb Bag" beats "Gatorade Thirst Quencher, Lemon Lime"
              length(c.name) ASC,
              c.sim DESC
     LIMIT 1`;

  // Head noun: last word of a multi-word ingredient. Single words are their
  // own head, and then this tier adds nothing beyond tier 2.
  const words = noun.split(/\s+/).filter(Boolean);
  // Always compute it: tier 3 compares head-to-head, so a single-word
  // ingredient still needs its own forms there to match "Russet Potatoes".
  // headNoun, not just the last word, so "ginger root" on a list reduces to
  // ginger exactly as "Ginger Root" does in the catalogue.
  const headForms = variants(headNoun(noun) || words[words.length - 1]);

  const maxTier = Number.isInteger(opts.minTier) ? opts.minTier : 5;
  const ignorable = [...GENERIC_WORDS, ...PLANT_PARTS];
  const res = await db.query(sql,
    [forms, wordRe, noun, opts.storeId || null, maxTier, headForms, words, ignorable]);
  return res.rows[0] || null;
}

/**
 * Singular/plural forms of the HEAD noun of a phrase. The catalogue's
 * product_type is what names a category, so callers normally pass that rather
 * than a full product name: "Great Value Whole Vitamin D Milk, Gallon" ends in
 * "Gallon", while its product_type is "Milk".
 */
function headNounForms(text) {
  const h = headNoun(text);
  return h ? variants(h) : [];
}

module.exports = { resolveIngredient, coreNoun, variants, headNounForms, headNoun };
