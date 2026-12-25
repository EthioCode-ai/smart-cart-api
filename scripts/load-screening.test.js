// scripts/load-screening.test.js
// ============================================================
// THE LOADER'S REPORTING HAS TO BE TRUE.
//
// Two faults, both of which made the script lie about its own work:
//
//   1. It reported the CSV's row count as though every panel had landed -
//      "ingredient text written for 19 barcodes" when 17 were written,
//      because two of those barcodes are not in the products table and the
//      UPDATE matched nothing. A supplied drop could half-land in silence.
//
//   2. --dry screened the CSV (19 rows) while --apply screened the database
//      (35 rows). A preview reporting 30 findings was followed by an apply
//      producing 57. That is worse than having no preview: it looks like
//      one.
//
// pg is stubbed so this runs with no database and no network. The script
// calls main() on require, so each case requires it in a fresh module
// registry with argv already set.
// ============================================================
const path = require('path');

const SCRIPT = path.join(__dirname, 'load-screening.js');

// The vendored file holds 19 panels. Two of its barcodes are deliberately
// absent from the fake catalogue, mirroring production.
const ABSENT = ['WMT-10415519', 'WMT-10448316'];

/**
 * Run the script with a stubbed pg, capturing its output.
 *
 * @param apply      run with --apply
 * @param catalogue  rows the fake products table holds
 */
function run({ apply, catalogue }) {
  const lines = [];
  const queries = [];

  jest.resetModules();
  jest.doMock('pg', () => {
    class FakePool {
      // eslint-disable-next-line class-methods-use-this
      async query(sql, params) {
        queries.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
        const text = String(sql);

        // The existence/has_text pre-check added by the fix.
        if (/FROM products WHERE barcode = ANY/.test(text)) {
          const asked = params[0];
          return {
            rows: catalogue
              .filter((p) => asked.includes(p.barcode))
              .map((p) => ({ barcode: p.barcode, has_text: !!p.has_text, name: p.name })),
            rowCount: 0,
          };
        }
        // The screening worklist.
        if (/SELECT barcode, name, ingredients_text FROM products/.test(text)) {
          return {
            rows: catalogue
              .filter((p) => p.has_text)
              .map((p) => ({ barcode: p.barcode, name: p.name, ingredients_text: p.text })),
          };
        }
        // The panel UPDATE: matches only rows the catalogue holds.
        if (/UPDATE products SET/.test(text) && /ingredients_text/.test(text)) {
          const hit = catalogue.some((p) => p.barcode === params[0]);
          return { rows: [], rowCount: hit ? 1 : 0 };
        }
        return { rows: [], rowCount: 0 };
      }

      // eslint-disable-next-line class-methods-use-this
      async end() { /* nothing to close */ }
    }
    return { Pool: FakePool };
  });

  const argv = process.argv;
  const logFn = console.log;
  const errFn = console.error;
  process.argv = ['node', SCRIPT, apply ? '--apply' : '--dry'];
  console.log = (...a) => lines.push(a.join(' '));
  console.error = (...a) => lines.push(a.join(' '));

  // eslint-disable-next-line global-require, import/no-dynamic-require
  require(SCRIPT);

  // main() is async; let its promise chain drain before asserting.
  return new Promise((resolve) => setImmediate(() => setImmediate(() => {
    process.argv = argv;
    console.log = logFn;
    console.error = errFn;
    resolve({ out: lines.join('\n'), queries });
  })));
}

/** A catalogue holding 17 of the 19 panel barcodes, none with text yet. */
function catalogueMissingTwo(withText = false) {
  const { parseCsv } = require('../src/utils/screeningDictionary');
  const fs = require('fs');
  const file = path.join(__dirname, '..', 'src', 'data', 'screening', 'trial_walmart_panels.csv');
  return parseCsv(fs.readFileSync(file, 'utf8'))
    .filter((p) => (p.ingredients || '').trim())
    .filter((p) => !ABSENT.includes(p.barcode))
    .map((p) => ({
      barcode: p.barcode, name: p.product_name, text: p.ingredients, has_text: withText,
    }));
}

describe('it reports what actually happened, not the file size', () => {
  test('barcodes the catalogue does not hold are named, not counted as written', async () => {
    const { out } = await run({ apply: true, catalogue: catalogueMissingTwo(false) });
    expect(out).toMatch(/written: 17/);
    expect(out).toMatch(/NOT in the catalogue: 2/);
    for (const code of ABSENT) expect(out).toContain(code);
    // The old wording must not come back.
    expect(out).not.toMatch(/ingredient text written for 19/);
  });

  test('panels kept because the product already had one are reported apart', async () => {
    const { out } = await run({ apply: true, catalogue: catalogueMissingTwo(true) });
    expect(out).toMatch(/already had a panel: 17/);
    expect(out).toMatch(/written: 0/);
  });

  test('a dry run says "would write" and writes nothing', async () => {
    const { out, queries } = await run({ apply: false, catalogue: catalogueMissingTwo(false) });
    expect(out).toMatch(/would write: 17/);
    const writes = queries.filter((q) => /UPDATE|INSERT/i.test(q.sql));
    expect(writes).toEqual([]);
  });
});

describe('a dry run predicts the apply', () => {
  test('both modes screen the same number of labels', async () => {
    // Before the fix: --dry screened the 19 CSV rows while --apply screened
    // whatever the database held, so the two totals disagreed by design.
    const dry = await run({ apply: false, catalogue: catalogueMissingTwo(false) });
    const applied = await run({ apply: true, catalogue: catalogueMissingTwo(true) });

    const count = (s) => (s.match(/Screening (\d+) labels/) || [])[1];
    expect(count(dry.out)).toBe('17');
    expect(count(applied.out)).toBe('17');
    expect(count(dry.out)).toBe(count(applied.out));
  });

  test('the dry run includes panels it has not written yet', async () => {
    // Nothing in the catalogue has text, so every screened label must have
    // come from the pending CSV panels.
    const { out } = await run({ apply: false, catalogue: catalogueMissingTwo(false) });
    expect(out).toMatch(/Screening 17 labels/);
    expect(out).toMatch(/findings: \d+/);
  });

  test('a product already holding text is screened once, not twice', async () => {
    const { out } = await run({ apply: false, catalogue: catalogueMissingTwo(true) });
    // 17 in the catalogue with text, and the same 17 pending-deduplicated.
    expect(out).toMatch(/Screening 17 labels/);
  });
});
