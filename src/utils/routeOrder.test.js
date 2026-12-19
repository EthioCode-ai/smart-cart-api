// src/utils/routeOrder.test.js
const { routeOrder, parseAisle, DEFAULT_PREFIX_ORDER } = require('./routeOrder');

const item = (name, aisle) => ({ name, aisle });

describe('parseAisle', () => {
  test.each([
    ['A27', 'A', 27],
    ['AP11', 'AP', 11],
    ['AB5', 'AB', 5],
    ['G43', 'G', 43],
    ['13', '', 13],
    ['  a27  ', 'A', 27],
  ])('%s -> %s %s', (label, prefix, number) => {
    expect(parseAisle(label)).toEqual({ prefix, number });
  });

  test.each([
    ['Specialty Cheese and Foods'],
    ['Prepared Foods'],
    ['Produce'],
    [''],
    ['   '],
    [null],
    [undefined],
  ])('%s names no run, so it cannot be placed', (label) => {
    // Whole Foods gives a department name for 32 of 53 locations. Guessing a
    // position for those would send a shopper to a number that does not exist.
    expect(parseAisle(label)).toBeNull();
  });
});

describe('routeOrder', () => {
  test('walks a run once, in number order', () => {
    const r = routeOrder([
      item('milk', 'A27'), item('bread', 'A19'), item('cheese', 'A26'),
    ]);
    expect(r.items.map((i) => i.name)).toEqual(['bread', 'cheese', 'milk']);
    expect(r.items.map((i) => i.walkOrder)).toEqual([1, 2, 3]);
  });

  test('numbers sort numerically, not as text', () => {
    // 'A9' < 'A10' as numbers; as strings 'A10' would come first and send the
    // shopper back down the aisle.
    const r = routeOrder([item('a', 'A10'), item('b', 'A9'), item('c', 'A2')]);
    expect(r.items.map((i) => i.aisle)).toEqual(['A2', 'A9', 'A10']);
  });

  test('groups each run together rather than interleaving', () => {
    const r = routeOrder([
      item('banana', 'AP3'), item('milk', 'A27'), item('apple', 'AP1'), item('bread', 'A19'),
    ]);
    const aisles = r.items.map((i) => i.aisle);
    expect(aisles.indexOf('AP1')).toBeLessThan(aisles.indexOf('AP3'));
    expect(aisles.indexOf('AP3')).toBeLessThan(aisles.indexOf('A19'));
    expect(aisles.indexOf('A19')).toBeLessThan(aisles.indexOf('A27'));
  });

  test('AP is not treated as an A aisle', () => {
    // Naive prefix handling makes "AP11" sort inside the A run. They are
    // different runs in the store.
    const r = routeOrder([item('x', 'A1'), item('y', 'AP1')]);
    expect(r.items[0].aisle).toBe('AP1');
  });

  test('items with no placeable aisle go last and keep their order', () => {
    const r = routeOrder([
      item('cheese', 'Specialty Cheese and Foods'),
      item('milk', 'A27'),
      item('salt', null),
      item('bread', 'A19'),
    ]);
    expect(r.items.map((i) => i.name)).toEqual(['bread', 'milk', 'cheese', 'salt']);
    expect(r.located).toBe(2);
    expect(r.unlocated).toBe(2);
    expect(r.items[2].aisleLocated).toBe(false);
  });

  test('a caller that knows the store can override the run order', () => {
    const r = routeOrder([item('x', 'A1'), item('y', 'AP1')], { prefixOrder: ['A', 'AP'] });
    expect(r.items[0].aisle).toBe('A1');
    expect(r.prefixOrderIsConvention).toBe(false);
  });

  test('flags that the default run order is a convention, not a measured route', () => {
    // We hold no coordinates. Presenting this as a verified route would be a
    // claim the data cannot support.
    expect(routeOrder([item('x', 'A1')]).prefixOrderIsConvention).toBe(true);
  });

  test('an unknown prefix lands after the known ones, alphabetically', () => {
    const r = routeOrder([item('z', 'Z1'), item('g', 'G43'), item('a', 'A1')]);
    expect(r.items.map((i) => i.aisle)).toEqual(['A1', 'G43', 'Z1']);
  });

  test('does not mutate the input', () => {
    const input = [item('milk', 'A27'), item('bread', 'A19')];
    const copy = JSON.parse(JSON.stringify(input));
    routeOrder(input);
    expect(input).toEqual(copy);
  });

  test('empty and junk input do not throw', () => {
    for (const v of [[], null, undefined, [{}], [{ aisle: 5 }]]) {
      expect(() => routeOrder(v)).not.toThrow();
    }
    expect(routeOrder([]).items).toEqual([]);
  });

  test('reads aisleNumber when aisle is absent', () => {
    const r = routeOrder([{ name: 'milk', aisleNumber: 'A27' }, { name: 'bread', aisleNumber: 'A19' }]);
    expect(r.items.map((i) => i.name)).toEqual(['bread', 'milk']);
  });

  test('a real Store 100 list comes out in one pass', () => {
    // Aisles taken from live Store 100 rows.
    const r = routeOrder([
      item('butter', 'A29'), item('bananas', 'AP5'), item('milk', 'A27'),
      item('bread', 'A19'), item('lettuce', 'AP3'), item('cheese', 'A26'),
      item('salmon', 'A6'), item('yogurt', 'J1'),
    ]);
    expect(r.items.map((i) => i.aisle)).toEqual(
      ['AP3', 'AP5', 'A6', 'A19', 'A26', 'A27', 'A29', 'J1'],
    );
    expect(r.unlocated).toBe(0);
  });

  test('the default order lists each prefix once', () => {
    expect(new Set(DEFAULT_PREFIX_ORDER).size).toBe(DEFAULT_PREFIX_ORDER.length);
  });
});
