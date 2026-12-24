const {
  parseAisle, sortAisles, bayOf, groupIntoBays, interpolateBays, ladderBays,
} = require('./aisleBays');

describe('sortAisles', () => {
  test('reads the way a shopper does: A1, A2 ... A9, A10', () => {
    expect(sortAisles(['A10', 'A2', 'A1', 'A9'])).toEqual(['A1', 'A2', 'A9', 'A10']);
  });

  test('fixes the order the API was actually returning', () => {
    // Live: A2, A3 ... A25, A1, A26 - neither sequential nor positional.
    const live = ['A2', 'A3', 'A25', 'A1', 'A26', 'A10'];
    expect(sortAisles(live)).toEqual(['A1', 'A2', 'A3', 'A10', 'A25', 'A26']);
  });

  test('runs are kept apart: AP before A is still its own run', () => {
    const r = sortAisles(['AP11', 'A2', 'AP1', 'A10']);
    expect(r.slice(0, 2)).toEqual(['A2', 'A10']);
    expect(r.slice(2)).toEqual(['AP1', 'AP11']);
  });

  test('unnumbered labels keep their order at the end', () => {
    expect(sortAisles(['Specialty Cheese', 'A2', 'A1'])).toEqual(['A1', 'A2', 'Specialty Cheese']);
  });

  test('empty and rubbish input do not throw', () => {
    expect(sortAisles([])).toEqual([]);
    expect(sortAisles(null)).toEqual([]);
    expect(parseAisle(null)).toBeNull();
  });
});

describe('bayOf', () => {
  test('both faces of a corridor give the same bay', () => {
    expect(bayOf('A1')).toBe('A1|A2');
    expect(bayOf('A2')).toBe('A1|A2');
  });

  test('pairs run odd-then-even all the way up', () => {
    expect(bayOf('A3')).toBe('A3|A4');
    expect(bayOf('A4')).toBe('A3|A4');
    expect(bayOf('A29')).toBe('A29|A30');
    expect(bayOf('A30')).toBe('A29|A30');
  });

  test('a run keeps its own numbering', () => {
    expect(bayOf('AP11')).toBe('AP11|AP12');
    expect(bayOf('J2')).toBe('J1|J2');
  });

  test('an unnumbered label has no bay rather than a wrong one', () => {
    expect(bayOf('Specialty Cheese')).toBeNull();
    expect(bayOf('')).toBeNull();
  });
});

describe('groupIntoBays', () => {
  test('26 faces at Store 100 collapse to far fewer corridors', () => {
    const faces = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A8', 'A10', 'A11', 'A12'];
    const bays = groupIntoBays(faces);
    expect(bays.length).toBeLessThan(faces.length);
    expect(bays.map((b) => b.bay)).toEqual(['A1|A2', 'A3|A4', 'A5|A6', 'A7|A8', 'A9|A10', 'A11|A12']);
  });

  test('a corridor we only hold one side of is still a corridor', () => {
    // We stock nothing on A7, but the corridor exists and is walkable.
    const bay = groupIntoBays(['A8']).find((b) => b.bay === 'A7|A8');
    expect(bay.faces).toEqual(['A8']);
    expect(bay.facesSeen).toBe(1);
  });

  test('both faces present is reported as such', () => {
    expect(groupIntoBays(['A1', 'A2'])[0].facesSeen).toBe(2);
  });

  test('the pairing is labelled a convention, not a measurement', () => {
    // A chain numbering differently pairs wrongly until somebody maps it.
    for (const b of groupIntoBays(['A1', 'A2'])) expect(b.pairing).toBe('convention');
  });

  test('bays come back in reading order, runs kept together', () => {
    const bays = groupIntoBays(['AP1', 'A3', 'A1', 'AP11']);
    expect(bays.map((b) => b.bay)).toEqual(['A1|A2', 'A3|A4', 'AP1|AP2', 'AP11|AP12']);
  });
});

describe('interpolateBays', () => {
  const ALL = ['A1|A2', 'A3|A4', 'A5|A6', 'A7|A8', 'A9|A10'];

  test('a skipped corridor is placed between the ones either side of it', () => {
    // Mapped A1|A2 and A5|A6, walked past A3|A4.
    const r = interpolateBays([{ bay: 'A1|A2', position: 1 }, { bay: 'A5|A6', position: 3 }], ALL);
    const a34 = r.find((x) => x.bay === 'A3|A4');
    expect(a34.position).toBe(2);
    expect(a34.source).toBe('inferred');
  });

  test('two skipped corridors share the gap evenly', () => {
    const r = interpolateBays([{ bay: 'A1|A2', position: 0 }, { bay: 'A7|A8', position: 3 }], ALL);
    expect(r.find((x) => x.bay === 'A3|A4').position).toBe(1);
    expect(r.find((x) => x.bay === 'A5|A6').position).toBe(2);
  });

  test('what was walked is never relabelled as inferred', () => {
    const r = interpolateBays([{ bay: 'A1|A2', position: 1 }, { bay: 'A5|A6', position: 3 }], ALL);
    expect(r.filter((x) => x.source === 'pinned').map((x) => x.bay)).toEqual(['A1|A2', 'A5|A6']);
  });

  test('corridors past the last pin keep stepping on', () => {
    const r = interpolateBays([{ bay: 'A1|A2', position: 1 }], ALL);
    expect(r.find((x) => x.bay === 'A3|A4').position).toBe(2);
    expect(r.find((x) => x.bay === 'A5|A6').position).toBe(3);
  });

  test('corridors before the first pin step backwards', () => {
    const r = interpolateBays([{ bay: 'A5|A6', position: 5 }], ALL);
    expect(r.find((x) => x.bay === 'A3|A4').position).toBe(4);
    expect(r.find((x) => x.bay === 'A1|A2').position).toBe(3);
  });

  test('nothing pinned at all falls back to the numbering, and says so', () => {
    const r = interpolateBays([], ALL);
    expect(r.every((x) => x.source === 'unplaced')).toBe(true);
    expect(r.map((x) => x.position)).toEqual([0, 1, 2, 3, 4]);
  });

  test('every known corridor appears, so the map has no holes', () => {
    const r = interpolateBays([{ bay: 'A1|A2', position: 1 }], ALL);
    expect(r.map((x) => x.bay)).toEqual(ALL);
  });

  test('rubbish input does not throw', () => {
    expect(interpolateBays(null, ALL)).toHaveLength(ALL.length);
    expect(interpolateBays([{ bay: 'A1|A2', position: 1 }], [])).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────
// THE LADDER: corridors the numbering implies but the catalogue misses.
//
// This exists because a contributor standing in front of A14 had no button
// to tap: A14 holds no priced product, so it has no store_aisles row, so it
// never reached the app. The corridor is real; our price data is the gap.
// ─────────────────────────────────────────────────────────────
describe('ladderBays', () => {
  test('fills the gap the catalogue left, so A13|A14 can be tapped', () => {
    // A14 and A16 are simply absent - nothing has been priced in them.
    const r = ladderBays(['A1', 'A2', 'A3', 'A5', 'A7', 'A9', 'A11', 'A13', 'A15', 'A17']);
    const bays = r.map((b) => b.bay);
    expect(bays).toContain('A13|A14');
    expect(bays).toEqual([
      'A1|A2', 'A3|A4', 'A5|A6', 'A7|A8', 'A9|A10',
      'A11|A12', 'A13|A14', 'A15|A16', 'A17|A18',
    ]);
  });

  test('cannot invent shelving past the store\u2019s own highest number', () => {
    const r = ladderBays(['A1', 'A3', 'A5', 'A7', 'A9', 'A11', 'A29', 'A31']);
    const bays = r.map((b) => b.bay);
    expect(bays[bays.length - 1]).toBe('A31|A32');
    expect(bays).not.toContain('A33|A34');
  });

  // ── The guard that matters most ───────────────────────────
  // Store 100 holds 6 F-bays reaching F34 and 4 H-bays reaching H31. Filling
  // those runs produced 23 corridors with no evidence behind them - section
  // or shelf-tag codes read as a numbered run. A sparse prefix lists only
  // what we hold.
  test('a sparse prefix is left alone rather than filled in', () => {
    const r = ladderBays(['F17', 'F20', 'F21', 'F25', 'F34']);
    expect(r.map((b) => b.bay)).toEqual(['F17|F18', 'F19|F20', 'F21|F22', 'F25|F26', 'F33|F34']);
    expect(r.some((b) => b.source === 'gap')).toBe(false);
  });

  test('two numbers miles apart do not become a run of corridors', () => {
    expect(ladderBays(['H19', 'H31']).map((b) => b.bay)).toEqual(['H19|H20', 'H31|H32']);
  });

  test('a dense run still gets its holes filled', () => {
    // 15 of 16 A-bays, the real Store 100 grocery grid: A23|A24 is plainly a
    // corridor we have not priced, not a guess.
    const faces = [];
    for (let n = 1; n <= 31; n += 2) if (n !== 23) faces.push(`A${n}`);
    const r = ladderBays(faces);
    const gap = r.filter((b) => b.source === 'gap').map((b) => b.bay);
    expect(gap).toEqual(['A23|A24']);
  });

  test('says which corridors we hold stock for and which we do not', () => {
    const r = ladderBays(['A1', 'A2', 'A5', 'A7', 'A9']);
    const byBay = Object.fromEntries(r.map((b) => [b.bay, b]));
    expect(byBay['A1|A2'].source).toBe('catalogue');
    expect(byBay['A1|A2'].facesSeen).toBe(2);
    expect(byBay['A3|A4'].source).toBe('gap');
    expect(byBay['A3|A4'].facesSeen).toBe(0);
    expect(byBay['A5|A6'].source).toBe('catalogue');
    expect(byBay['A5|A6'].facesSeen).toBe(1);   // only one face priced
  });

  test('every bay names the two faces a contributor would pin', () => {
    const r = ladderBays(['A3']);
    expect(r.map((b) => b.impliedFaces)).toEqual([['A3', 'A4']]);
  });

  test('each run prefix gets its own ladder', () => {
    const r = ladderBays(['A1', 'A3', 'A5', 'AP1', 'AP3', 'AP5', 'J1']);
    expect(r.map((b) => b.bay)).toEqual([
      'A1|A2', 'A3|A4', 'A5|A6', 'AP1|AP2', 'AP3|AP4', 'AP5|AP6', 'J1|J2',
    ]);
  });

  // ── The gap-length guard ──────────────────────────────────
  // Earned by real data: Store 100's J aisles are J1-J9, J14, J15 and then
  // J26. That is dense enough to pass the density test, and filling it
  // invented J17 through J23 - five corridors nothing suggests exist.
  test('a long run of missing bays is not filled, however dense the prefix', () => {
    const r = ladderBays([
      'J1', 'J2', 'J3', 'J4', 'J5', 'J6', 'J7', 'J8', 'J9', 'J14', 'J15', 'J26',
    ]);
    const bays = r.map((b) => b.bay);
    expect(bays).toContain('J11|J12');          // a single gap: real corridor
    expect(bays).not.toContain('J17|J18');      // four in a row: not invented
    expect(bays).not.toContain('J19|J20');
    expect(bays).not.toContain('J21|J22');
    expect(bays).not.toContain('J23|J24');
    expect(bays).toContain('J25|J26');          // catalogued, always kept
  });

  test('two missing in a row is still filled; three is not', () => {
    const two = ladderBays(['A1', 'A3', 'A5', 'A11', 'A13', 'A15'])
      .filter((b) => b.source === 'gap').map((b) => b.bay);
    expect(two).toEqual(['A7|A8', 'A9|A10']);

    const three = ladderBays(['A1', 'A3', 'A5', 'A7', 'A9', 'A11', 'A19', 'A21', 'A23'])
      .filter((b) => b.source === 'gap');
    expect(three).toEqual([]);
  });

  test('every catalogued bay survives both guards', () => {
    const faces = ['A1', 'A3', 'A5', 'A99'];
    const bays = ladderBays(faces).map((b) => b.bay);
    expect(bays).toContain('A99|A100');
  });

  test('unnumbered labels and rubbish do not throw', () => {
    expect(ladderBays(['Specialty Cheese', null, undefined, ''])).toEqual([]);
    expect(ladderBays([])).toEqual([]);
    expect(ladderBays(null)).toEqual([]);
  });
});
