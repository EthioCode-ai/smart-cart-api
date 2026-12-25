// src/utils/aisleSnap.test.js
// ============================================================
// AN AISLE SHOULD LAND IN ITS RUN, NOT IN THE MIDDLE OF THE FLOOR.
//
// The thing this must not do is invent a layout. Two placed aisles give a
// direction and a spacing; one gives a point and nothing else; none gives
// nothing. In the last two cases it returns null and the editor falls back
// to the centre, which is honest - better a piece the operator must drag
// than a run the data never stated.
// ============================================================
const { snapAisle, aisleKey, median } = require('./aisleSnap');

const aisle = (ref, x, y, over = {}) => ({
  id: `aisle|${ref}`, kind: 'aisle', ref, x, y, orientation: 'vertical', size: 1, ...over,
});
const target = (ref) => ({ id: `aisle|${ref}`, kind: 'aisle', ref, x: null, y: null });

describe('reading the reference off a bay', () => {
  test('a bay and a bare number both parse', () => {
    expect(aisleKey('A1|A2')).toEqual({ prefix: 'A', n: 1 });
    expect(aisleKey('A7')).toEqual({ prefix: 'A', n: 7 });
    expect(aisleKey('  gr2 ')).toEqual({ prefix: 'GR', n: 2 });
  });

  test('anything that is not an aisle reference is null', () => {
    for (const bad of ['', null, undefined, 'produce', 'A', '12B', 'A1B2']) {
      expect(aisleKey(bad)).toBeNull();
    }
  });

  test('median handles both lengths', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe('extending a run', () => {
  const run = [aisle('A1|A2', 0.10, 0.5), aisle('A3|A4', 0.20, 0.5), aisle('A5|A6', 0.30, 0.5)];

  test('the next aisle continues the spacing', () => {
    const at = snapAisle(run, target('A7|A8'));
    expect(at.x).toBeCloseTo(0.40, 3);
    expect(at.y).toBeCloseTo(0.50, 3);
  });

  test('it skips the right distance when the numbering jumps', () => {
    // A9|A10 is two bays past A5|A6, so two pitches along.
    const at = snapAisle(run, target('A9|A10'));
    expect(at.x).toBeCloseTo(0.50, 3);
  });

  test('an aisle before the run extends it backwards', () => {
    const at = snapAisle(run, target('A0'));
    expect(at.x).toBeLessThan(0.10);
  });

  test('it inherits the run\'s orientation and size', () => {
    const sized = run.map((a) => ({ ...a, orientation: 'horizontal', size: 1.4 }));
    const at = snapAisle(sized, target('A7|A8'));
    expect(at.orientation).toBe('horizontal');
    expect(at.size).toBeCloseTo(1.4);
  });

  test('it never lands off the floor', () => {
    const far = [aisle('A1', 0.90, 0.5), aisle('A2', 0.95, 0.5)];
    const at = snapAisle(far, target('A20'));
    expect(at.x).toBeLessThanOrEqual(0.98);
    expect(at.x).toBeGreaterThanOrEqual(0.02);
  });
});

describe('filling a hole', () => {
  test('an aisle between two placed ones lands between them', () => {
    const at = snapAisle([aisle('A3', 0.20, 0.5), aisle('A5', 0.40, 0.5)], target('A4'));
    expect(at.x).toBeCloseTo(0.30, 3);
  });

  test('it lands proportionally, not merely halfway', () => {
    // A2 is one step after A1 and three before A5: a quarter of the way.
    const at = snapAisle([aisle('A1', 0.00, 0.5), aisle('A5', 0.40, 0.5)], target('A2'));
    expect(at.x).toBeCloseTo(0.10, 3);
  });
});

describe('reading the run, not assuming one', () => {
  test('a vertical run is detected and the cross axis held', () => {
    const run = [aisle('A1', 0.3, 0.10), aisle('A2', 0.3, 0.20), aisle('A3', 0.3, 0.30)];
    const at = snapAisle(run, target('A4'));
    expect(at.y).toBeCloseTo(0.40, 3);
    expect(at.x).toBeCloseTo(0.30, 3);
  });

  test('the cross coordinate is the median, so one stray aisle does not drag the line', () => {
    const run = [aisle('A1', 0.10, 0.50), aisle('A2', 0.20, 0.50), aisle('A3', 0.30, 0.90)];
    const at = snapAisle(run, target('A4'));
    expect(at.y).toBeCloseTo(0.50, 3);
  });

  test('the pitch is the median, so one wide bay does not stretch the run', () => {
    const run = [
      aisle('A1', 0.10, 0.5), aisle('A2', 0.20, 0.5),
      aisle('A3', 0.30, 0.5), aisle('A4', 0.80, 0.5),   // the odd one
    ];
    const at = snapAisle(run, target('A5'));
    // Median gap is 0.10, not the 0.20 the mean would give.
    expect(at.x).toBeCloseTo(0.90, 2);
  });

  test('only aisles of the same prefix are consulted', () => {
    const mixed = [
      aisle('A1', 0.10, 0.2), aisle('A2', 0.20, 0.2),
      aisle('F1', 0.10, 0.9), aisle('F2', 0.50, 0.9),   // a different, wider run
    ];
    const at = snapAisle(mixed, target('A3'));
    expect(at.x).toBeCloseTo(0.30, 3);      // the A pitch, not the F pitch
    expect(at.y).toBeCloseTo(0.20, 3);      // the A line, not the F line
  });
});

describe('it refuses to invent a run', () => {
  test('nothing placed yields null', () => {
    expect(snapAisle([], target('A1'))).toBeNull();
  });

  test('ONE placed aisle yields null - a point is not a direction', () => {
    expect(snapAisle([aisle('A1', 0.2, 0.5)], target('A2'))).toBeNull();
  });

  test('aisles stacked on one spot yield null', () => {
    const stacked = [aisle('A1', 0.5, 0.5), aisle('A2', 0.5, 0.5)];
    expect(snapAisle(stacked, target('A3'))).toBeNull();
  });

  test('a target that is not an aisle reference yields null', () => {
    const run = [aisle('A1', 0.1, 0.5), aisle('A2', 0.2, 0.5)];
    expect(snapAisle(run, { id: 'zone|produce', kind: 'zone', ref: 'produce' })).toBeNull();
  });

  test('parked aisles are ignored - only placed ones state a run', () => {
    const run = [aisle('A1', 0.1, 0.5), aisle('A2', 0.2, 0.5), aisle('A9', null, null)];
    const at = snapAisle(run, target('A3'));
    expect(at.x).toBeCloseTo(0.30, 3);
  });

  test('the target never reads its own position', () => {
    const run = [aisle('A1', 0.1, 0.5), aisle('A2', 0.2, 0.5), aisle('A3', 0.9, 0.5)];
    const at = snapAisle(run, { ...target('A3'), x: 0.9, y: 0.5 });
    expect(at.x).toBeCloseTo(0.30, 3);      // follows A1,A2 - not its old spot
  });

  test('it does not throw on malformed items', () => {
    const junk = [null, undefined, {}, { kind: 'aisle' }, { kind: 'aisle', ref: 'A1' }];
    expect(() => snapAisle(junk.filter(Boolean), target('A2'))).not.toThrow();
  });
});
