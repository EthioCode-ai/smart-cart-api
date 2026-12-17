// scripts/lib/category-map.js
// ============================================================
// DERIVED taxonomy. The source bundles carry department and product_type
// but NO category or subcategory, so the middle layer is produced here.
//
//   department   Dairy          <- from source
//   category     Cheese         <- THIS FILE (derived)
//   subcategory  String Cheese  <- from source product_type
//
// Anything derived here is stamped taxonomy_source='derived' on the row so
// it is never mistaken for retailer-supplied truth. A product_type with no
// entry falls back to category = department, which is always correct if
// uninformative - it is never guessed.
//
// Keys are lower-cased product_type values; singular/plural variants are
// listed separately because the source is inconsistent ("Avocado" and
// "Avocados", "Bell Pepper" and "Bell Peppers" both occur).
// ============================================================

const MAP = {
  'Dairy': {
    'Milk & Cream': ['milk', 'half & half', 'whipping cream', 'buttermilk'],
    'Cheese':       ['cheese', 'string cheese', 'cottage cheese', 'cream cheese', 'ricotta cheese'],
    'Yogurt':       ['yogurt'],
    'Butter':       ['butter'],
    'Sour Cream':   ['sour cream'],
  },
  'Meat & Seafood': {
    'Seafood': ['pollock', 'shrimp', 'crab', 'tilapia', 'calamari', 'mackerel', 'seafood mix',
                'lobster', 'salmon', 'sardines', 'snapper', 'tuna', 'whiting', 'fish', 'mussels'],
    'Poultry': ['chicken', 'turkey'],
    'Beef':    ['beef'],
    'Pork':    ['pork', 'bacon', 'sausage', 'ham'],
  },
  'Fresh Produce': {
    'Fruit': ['apples', 'apple snack tray', 'apple snack pack', 'banana', 'grapes', 'strawberries',
              'blueberries', 'blackberries', 'lemons', 'orange', 'mandarin oranges', 'pears',
              'pineapple', 'watermelon', 'cantaloupe', 'avocado', 'avocados'],
    'Vegetables': ['bell pepper', 'bell peppers', 'broccoli', 'cabbage', 'carrots', 'baby carrots',
                   'celery', 'cucumber', 'iceberg lettuce', 'romaine lettuce', 'okra', 'red onion',
                   'sweet onions', 'yellow onions', 'green onions', 'roma tomato', 'russet potatoes',
                   'sweet corn', 'white mushrooms', 'yellow squash', 'zucchini'],
    'Herbs & Aromatics': ['cilantro', 'dill', 'parsley', 'thyme', 'turmeric'],
  },
  'Bakery & Bread': {
    'Bread':            ['sourdough bread', 'swirl bread', 'french bread', 'italian bread',
                         'multigrain bread', 'wheat bread', 'cuban bread', 'hawaiian bread',
                         'garlic bread', 'bread', 'baguettes', 'crostini'],
    'Rolls & Buns':     ['rolls', 'buns', 'bolillo rolls', 'brioche', 'croissants'],
    'Pastries & Sweets':['apple fritters', 'cake', 'cheesecake pastries', 'chocolate pastries',
                         'cinnamon rolls', 'creme horns', 'danish', 'donuts', 'kolache', 'strudel'],
  },
  'Beverages': {
    'Water':            ['purified water', 'sparkling water'],
    'Juice':            ['apple juice', 'pineapple juice', 'juice drink', 'fruit drink'],
    'Soda':             ['soda', 'ginger ale', 'root beer'],
    'Sports & Energy':  ['sports drink', 'energy drink'],
    'Mixers & Other':   ['lemonade', 'drink concentrate'],
    // kept separate so age-restricted items are trivially filterable
    'Alcohol':          ['beer', 'red wine', 'white wine', 'hard seltzer', 'hard iced tea',
                         'hard lemonade', 'wine cocktail', 'flavored malt beverage'],
  },
};

// product_type -> category, within a department.
// Returns { category, derived } - derived=false means we fell back to the
// department itself, which is true by construction rather than inferred.
function categoryFor(department, productType) {
  const dept = MAP[department];
  const pt = String(productType || '').trim().toLowerCase();
  if (!dept || !pt) return { category: department || null, derived: false };
  for (const [category, types] of Object.entries(dept)) {
    if (types.includes(pt)) return { category, derived: true };
  }
  return { category: department, derived: false };
}

// Every product_type in a department that this map does not cover.
function unmapped(department, productTypes) {
  const dept = MAP[department];
  if (!dept) return productTypes;
  const known = new Set(Object.values(dept).flat());
  return [...new Set(productTypes)].filter((t) => !known.has(String(t).trim().toLowerCase()));
}

module.exports = { MAP, categoryFor, unmapped };
