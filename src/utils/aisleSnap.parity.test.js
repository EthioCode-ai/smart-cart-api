// src/utils/aisleSnap.parity.test.js
// ============================================================
// THE TWO COPIES HAVE TO STAY THE SAME.
//
// snapAisle lives twice: here as CommonJS, where it can be tested, and
// inside admin/src/pages/Layout.jsx, which is an ESM bundle this suite
// cannot require. aisleBays.js is mirrored the same way for the same
// reason, and that pair drifted once - the server grew a gap guard the
// editor never got, so the two disagreed about which corridors exist.
//
// A copy that is tested and a copy that runs are worth nothing if they are
// not the same copy. This compares the function bodies with comments and
// whitespace stripped, so a change to one and not the other fails here
// rather than showing up as an editor that places aisles differently from
// everything the tests say.
// ============================================================
const fs = require('fs');
const path = require('path');

const UTIL = path.join(__dirname, 'aisleSnap.js');
const EDITOR = path.join(__dirname, '..', '..', 'admin', 'src', 'pages', 'Layout.jsx');

/**
 * Source with comments and blank lines removed, for comparison only.
 *
 * CARRIAGE RETURNS COME OFF FIRST, and that is not fussiness. Git checks
 * these files out with CRLF on Windows, and in JavaScript `.` matches any
 * character EXCEPT a line terminator - \r included. So `//.*$` quietly
 * failed to strip a comment from a CRLF file while stripping it from an
 * LF one, and this test reported drift between two identical functions.
 * It cost a merge's worth of confusion before the diff showed the only
 * difference was a comment that should not have been there at all.
 */
function strip(src) {
  return src
    .replace(/\r/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => l.replace(/\/\/.*$/, '').trim())
    .filter(Boolean)
    .join('\n');
}

/** The shared region: `const median` through the end of snapAisle. */
function sharedBody(src) {
  const from = src.indexOf('const median = (xs) =>');
  if (from === -1) return null;
  const endMarkers = ['module.exports =', '\nexport default function LayoutEditor'];
  for (const m of endMarkers) {
    const to = src.indexOf(m, from);
    if (to !== -1) return src.slice(from, to);
  }
  return null;
}

describe('the editor runs the logic these tests cover', () => {
  test('both files still contain the shared block', () => {
    expect(fs.existsSync(EDITOR)).toBe(true);
    expect(sharedBody(fs.readFileSync(UTIL, 'utf8'))).not.toBeNull();
    expect(sharedBody(fs.readFileSync(EDITOR, 'utf8'))).not.toBeNull();
  });

  test('the two copies are identical once comments are stripped', () => {
    const a = strip(sharedBody(fs.readFileSync(UTIL, 'utf8')));
    const b = strip(sharedBody(fs.readFileSync(EDITOR, 'utf8')));
    // Printed as a diff by jest when it fails, naming the first line apart.
    expect(b).toEqual(a);
  });

  test('the editor actually calls it when placing', () => {
    // Keeping the function in sync is pointless if place() stopped using it.
    const editor = fs.readFileSync(EDITOR, 'utf8');
    expect(editor).toMatch(/snapAisle\(items, it\)/);
    expect(editor).toMatch(/kind === 'aisle' \? snapAisle/);
  });
});
