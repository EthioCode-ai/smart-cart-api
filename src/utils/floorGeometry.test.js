// src/utils/floorGeometry.test.js
// ============================================================
// A STORE DRAWN AT THE WRONG SHAPE PUTS EVERY PIECE SOMEWHERE ELSE.
//
// Placements are fractions of the floor, so the depth is not decoration:
// get it wrong and a corridor 90% of the way down a shallow shop is drawn
// 90% of the way down a deep one, which is a different place entirely.
//
// The rule that matters most here is the fallback. "Not sized" has to
// mean the default and never a guess, because almost every store is
// unsized and a wrong default would move every map at once.
// ============================================================
const { floorDepth } = require('./floorGeometry');

const W = 640;          // the renderer's fixed canvas width
const DEFAULT_H = 832;  // round(640 * 1.3), what it has always drawn

describe('a store nobody has sized keeps the default', () => {
  test.each([
    ['null', null],
    ['undefined', undefined],
    ['empty object', {}],
    ['w only', { w: 900 }],
    ['h only', { h: 620 }],
    ['nulls inside', { w: null, h: null }],
    ['strings', { w: 'wide', h: 'deep' }],
    ['zero', { w: 0, h: 0 }],
    ['negative', { w: -900, h: -620 }],
    ['NaN', { w: NaN, h: NaN }],
  ])('%s -> the default depth', (_label, floor) => {
    expect(floorDepth(W, floor, DEFAULT_H)).toBe(DEFAULT_H);
  });
});

describe('a sized store is drawn at its own shape', () => {
  test('the editor default, 900x620, is landscape', () => {
    // 620/900 = 0.689 -> shallower than the 1.3 default, which is the
    // whole point: the two renderers finally agree for a sized store.
    expect(floorDepth(W, { w: 900, h: 620 }, DEFAULT_H)).toBe(Math.round(W * (620 / 900)));
  });

  test('a square store is square', () => {
    expect(floorDepth(W, { w: 1000, h: 1000 }, DEFAULT_H)).toBe(W);
  });

  test('wide and shallow draws shallow', () => {
    const deep = floorDepth(W, { w: 900, h: 1800 }, DEFAULT_H);
    const shallow = floorDepth(W, { w: 1800, h: 900 }, DEFAULT_H);
    expect(shallow).toBeLessThan(deep);
  });

  test('only the RATIO matters, not the units', () => {
    // The editor's coordinates are arbitrary; doubling both must not change
    // what is drawn, or a store would look different for being measured
    // in finer units.
    expect(floorDepth(W, { w: 900, h: 620 }, DEFAULT_H))
      .toBe(floorDepth(W, { w: 1800, h: 1240 }, DEFAULT_H));
  });

  test('it scales with the canvas width', () => {
    expect(floorDepth(1280, { w: 1000, h: 1000 }, DEFAULT_H)).toBe(1280);
  });

  test('the result is a whole number of points', () => {
    const d = floorDepth(W, { w: 907, h: 613 }, DEFAULT_H);
    expect(Number.isInteger(d)).toBe(true);
  });
});

describe('extreme shapes are bounded, not obeyed', () => {
  test('absurdly deep is capped at 3x', () => {
    // Otherwise the floor is a scroll with nothing readable in it.
    expect(floorDepth(W, { w: 300, h: 6000 }, DEFAULT_H)).toBe(W * 3);
  });

  test('absurdly shallow has a floor of 0.3x', () => {
    expect(floorDepth(W, { w: 6000, h: 300 }, DEFAULT_H)).toBe(Math.round(W * 0.3));
  });

  test('the bounds still admit every shape the column allows', () => {
    // stores.floor_* is constrained to 300..6000, so the widest legal
    // ratios are 6000/300 = 20 and 300/6000 = 0.05 - both outside the
    // drawing bounds, which is why the clamp exists rather than trusting
    // the column.
    for (const [w, h] of [[300, 300], [900, 620], [6000, 6000], [1200, 800]]) {
      const d = floorDepth(W, { w, h }, DEFAULT_H);
      expect(d).toBeGreaterThanOrEqual(Math.round(W * 0.3));
      expect(d).toBeLessThanOrEqual(W * 3);
    }
  });
});
