// src/utils/layoutAssembly.test.js
const { assembleLayout, normalisePath, majority } = require('./layoutAssembly');

const aisle = (ref, side) => ({ kind: 'aisle', ref, side });
const mark = (ref, side) => ({ kind: 'landmark', ref, side });

describe('normalisePath', () => {
  test('upper-cases aisles and lower-cases landmarks', () => {
    const p = normalisePath([aisle('ap3'), mark('Main_Entrance')]);
    expect(p[0].ref).toBe('AP3');
    expect(p[1].ref).toBe('main_entrance');
  });

  test('drops stops with no ref rather than inventing one', () => {
    expect(normalisePath([aisle('A1'), { kind: 'aisle' }, { kind: 'aisle', ref: '  ' }, null])).toHaveLength(1);
  });

  test('rejects a side it does not recognise', () => {
    expect(normalisePath([aisle('A1', 'sideways')])[0].side).toBeNull();
  });

  test('junk input yields an empty path, never a throw', () => {
    for (const v of [null, undefined, 'nope', 42, {}]) {
      expect(normalisePath(v)).toEqual([]);
    }
  });
});

describe('majority', () => {
  test('picks the commonest value and reports agreement', () => {
    expect(majority(['left', 'left', 'right'])).toEqual({ value: 'left', agreement: 2 / 3 });
  });
  test('ignores blanks', () => {
    expect(majority([null, '', 'left'])).toEqual({ value: 'left', agreement: 1 });
  });
  test('nothing to count gives null, not a crash', () => {
    expect(majority([])).toEqual({ value: null, agreement: 0 });
  });
});

describe('assembleLayout', () => {
  test('a single walk becomes an order', () => {
    const r = assembleLayout([{ path: [aisle('AP1'), aisle('AP3'), aisle('A19')] }]);
    expect(r.aisles.map((a) => a.aisle_number)).toEqual(['AP1', 'AP3', 'A19']);
    expect(r.aisles.map((a) => a.position_index)).toEqual([1, 2, 3]);
    expect(r.walkCount).toBe(1);
  });

  test('a landmark sits between the aisles it was passed between', () => {
    const r = assembleLayout([{ path: [aisle('AP1'), mark('bakery_counter'), aisle('A19')] }]);
    const bakery = r.landmarks[0];
    expect(bakery.entrance_type).toBe('bakery_counter');
    expect(bakery.position_index).toBe(2);
    expect(r.aisles.find((a) => a.aisle_number === 'A19').position_index).toBe(3);
  });

  test('a landmark records the aisle it sits beside', () => {
    // "Pharmacy, past aisle 20" is what a shopper can actually use.
    const r = assembleLayout([{ path: [aisle('A19'), aisle('A20'), mark('pharmacy')] }]);
    expect(r.landmarks[0].near_aisle).toBe('A20');
  });

  test('side is a majority vote and reports its agreement', () => {
    const r = assembleLayout([
      { path: [aisle('A1', 'left')] }, { path: [aisle('A1', 'left')] }, { path: [aisle('A1', 'right')] },
    ]);
    expect(r.aisles[0].side).toBe('left');
    expect(r.aisles[0].sideAgreement).toBeCloseTo(0.67, 2);
  });

  test('walks of different lengths are compared fairly', () => {
    // A 3-stop walk and a 30-stop walk both cover the same store. Scoring by
    // raw index would put the short walk's last stop level with the long
    // walk's third, scrambling the order.
    const shortWalk = { path: [aisle('A1'), aisle('A15'), aisle('A30')] };
    const longWalk = { path: Array.from({ length: 30 }, (_, i) => aisle(`A${i + 1}`)) };
    const r = assembleLayout([shortWalk, longWalk]);
    const pos = (n) => r.aisles.find((a) => a.aisle_number === n).position_index;
    expect(pos('A1')).toBeLessThan(pos('A15'));
    expect(pos('A15')).toBeLessThan(pos('A30'));
  });

  test('one contributor walking backwards does not flip the consensus', () => {
    const forward = { path: [aisle('A1'), aisle('A2'), aisle('A3')] };
    const backward = { path: [aisle('A3'), aisle('A2'), aisle('A1')] };
    const r = assembleLayout([forward, forward, forward, backward]);
    const pos = (n) => r.aisles.find((a) => a.aisle_number === n).position_index;
    // Median over 4 walks keeps the majority direction.
    expect(pos('A1')).toBeLessThan(pos('A3'));
  });

  test('a one-stop walk cannot claim the front of the store', () => {
    // index/(length-1) is 0/0 for a single stop. Scoring it 0 would rank a
    // lone "I saw the pharmacy" ahead of a real walk's entrance.
    const r = assembleLayout([
      { path: [aisle('AP1'), aisle('AP3'), aisle('A19'), aisle('A29')] },
      { path: [mark('pharmacy')] },
    ]);
    expect(r.aisles[0].aisle_number).toBe('AP1');
    expect(r.landmarks[0].position_index).toBeGreaterThan(1);
  });

  test('counts walks and distinct contributors separately', () => {
    const r = assembleLayout([
      { path: [aisle('A1')], userId: 'u1' },
      { path: [aisle('A1')], userId: 'u1' },
      { path: [aisle('A1')], userId: 'u2' },
    ]);
    expect(r.walkCount).toBe(3);
    expect(r.contributorCount).toBe(2);
    expect(r.aisles[0].seenIn).toBe(3);
    expect(r.aisles[0].contributors).toBe(2);
  });

  test('empty and junk input produce an empty layout, not a throw', () => {
    for (const v of [[], null, undefined, [{}], [{ path: [] }], [{ path: 'nope' }]]) {
      const r = assembleLayout(v);
      expect(r.aisles).toEqual([]);
      expect(r.landmarks).toEqual([]);
    }
  });

  test('positions are unique and contiguous across aisles and landmarks', () => {
    const r = assembleLayout([{ path: [aisle('AP1'), mark('bakery_counter'), aisle('A19'), mark('pharmacy')] }]);
    const all = [...r.aisles, ...r.landmarks].map((x) => x.position_index).sort((a, b) => a - b);
    expect(all).toEqual([1, 2, 3, 4]);
  });

  test('a real Store 100 walk assembles in order', () => {
    const r = assembleLayout([{
      path: [
        mark('main_entrance'), aisle('AP1', 'left'), aisle('AP3', 'left'), aisle('AP5', 'left'),
        mark('bakery_counter', 'right'), aisle('A19', 'right'), aisle('A26', 'right'),
        aisle('A27', 'right'), aisle('A29', 'right'), mark('self_checkout'),
      ],
      userId: 'u1',
    }]);
    expect(r.aisles.map((a) => a.aisle_number)).toEqual(['AP1', 'AP3', 'AP5', 'A19', 'A26', 'A27', 'A29']);
    expect(r.landmarks.map((l) => l.entrance_type)).toEqual(['main_entrance', 'bakery_counter', 'self_checkout']);
    expect(r.aisles.every((a) => a.side === 'left' || a.side === 'right')).toBe(true);
  });
});
