// src/utils/screeningDictionary.js
// ============================================================
// THE DICTIONARY, READ FROM THE CSVs IT SHIPPED AS.
//
// Kept as the author's own CSVs under src/data/screening rather than
// transcribed into JavaScript. Three reasons, in order of how much they would
// have cost:
//
// 1. The dictionary is explicitly expandable - "The CSV dictionaries are
//    editable" - and an updated drop should be a file copy, not a rewrite.
// 2. Transcribing 104 rows of alias lists by hand is 104 chances to drop an
//    E-number, and a dropped alias is a label we silently stop reading.
// 3. The source URL on every row is part of the record. A shopper told their
//    bread contains potassium bromate is owed the FDA page that says why we
//    mentioned it.
//
// Parsed once at require time; the file is 30 KB.
// ============================================================
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'data', 'screening');

/**
 * Minimal RFC-4180 reader. The notes in additives.csv contain commas inside
 * quotes - "US food reformulation deadline January 15, 2027" - so splitting
 * on commas truncates a row's terms and breaks matching silently.
 */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];
  const header = rows[0];
  return rows.slice(1)
    .filter((r) => r.some((v) => String(v).trim() !== ''))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] === undefined ? '' : r[i]])));
}

const read = (name) => parseCsv(fs.readFileSync(path.join(DIR, `${name}.csv`), 'utf8'));

const additives = read('additives');
const crops = read('usda_foods');
const claims = read('claims');
const sources = read('sources');

// A missing or renamed column would make every lookup quietly return nothing,
// so the shape is checked at load rather than discovered in production.
for (const [name, rows, cols] of [
  ['additives', additives, ['id', 'name', 'screen', 'terms', 'source']],
  ['usda_foods', crops, ['food', 'scope', 'terms']],
  ['claims', claims, ['signal', 'terms']],
]) {
  if (!rows.length) throw new Error(`screening dictionary: ${name}.csv is empty`);
  for (const col of cols) {
    if (!(col in rows[0])) throw new Error(`screening dictionary: ${name}.csv has no "${col}" column`);
  }
}

const byId = new Map(additives.map((a) => [a.id, a]));

module.exports = {
  additives, crops, claims, sources, byId, parseCsv,
  dict: { additives, crops, claims },
};
