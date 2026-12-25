// src/utils/floorGeometry.parity.test.js
// ============================================================
// THE TESTED COPY AND THE DRAWN COPY HAVE TO MATCH.
//
// floorDepth decides the shape every placement is a fraction of. It lives
// twice - here as CommonJS where it can be tested, and in the renderer,
// which is an ESM bundle this suite cannot require. aisleBays and
// aisleSnap are mirrored for the same reason, and the first of those pairs
// drifted once already.
//
// Comparison strips comments AND carriage returns: git checks these files
// out with CRLF on Windows, `.` does not match \r, so `//.*$` silently
// fails to strip a comment from one side and two identical functions
// compare unequal. That exact bug produced a false drift report on the
// last merge.
// ============================================================
const fs = require('fs');
const path = require('path');

const UTIL = path.join(__dirname, 'floorGeometry.js');
const RENDERER = path.join(
  __dirname, '..', '..', '..', 'Downloads', 'smart-cart-app-final', 'smart-cart-app',
  'src', 'components', 'StoreFloorEditor.js',
);

function strip(src) {
  return src
    .replace(/\r/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => l.replace(/\/\/.*$/, '').trim())
    .filter(Boolean)
    .join('\n');
}

/** The function body, from its signature to its closing brace. */
function body(src) {
  const from = src.indexOf('function floorDepth(floorW, floor, defaultH) {');
  if (from === -1) return null;
  const to = src.indexOf('\n}', from);
  return to === -1 ? null : src.slice(from, to + 2);
}

describe('the renderer runs the rule these tests cover', () => {
  test('both files contain the function', () => {
    expect(body(fs.readFileSync(UTIL, 'utf8'))).not.toBeNull();
    if (!fs.existsSync(RENDERER)) return;        // app repo not checked out here
    expect(body(fs.readFileSync(RENDERER, 'utf8'))).not.toBeNull();
  });

  test('the two bodies are identical once comments are stripped', () => {
    if (!fs.existsSync(RENDERER)) return;
    const a = strip(body(fs.readFileSync(UTIL, 'utf8')));
    const b = strip(body(fs.readFileSync(RENDERER, 'utf8')));
    expect(b).toEqual(a);
  });

  test('the renderer actually uses it for the floor it draws', () => {
    // Keeping it in sync is pointless if the component stopped calling it.
    if (!fs.existsSync(RENDERER)) return;
    const src = fs.readFileSync(RENDERER, 'utf8');
    expect(src).toMatch(/const depthFor = \(floor\) => floorDepth\(FLOOR_W, floor, FLOOR_H\)/);
    expect(src).toMatch(/const floorH = depthFor\(floor\)/);
  });
});
