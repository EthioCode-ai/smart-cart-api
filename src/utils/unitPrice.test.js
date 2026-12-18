// src/utils/unitPrice.test.js
const { resolveUnitPrice } = require('./unitPrice');

describe('resolveUnitPrice', () => {
  test('prefers the 4dp catalogue figure over the 2dp store figure', () => {
    // Real row: Great Value Purified Drinking Water, 16.9 fl oz.
    // products holds 0.0080/fl oz; store_prices rounded it to 0.01/fl oz,
    // which would display as 1.0c instead of 0.8c - 25% high.
    expect(resolveUnitPrice({
      preciseValue: '0.0080', preciseUom: 'fl oz',
      rowValue: '0.01', rowUom: 'fl oz',
    })).toEqual({ value: 0.008, uom: 'fl oz' });
  });

  test('gallon milk keeps 2.5c/fl oz rather than rounding to 3.0c', () => {
    expect(resolveUnitPrice({
      preciseValue: '0.0250', preciseUom: 'fl oz',
      rowValue: '0.03', rowUom: 'fl oz',
    })).toEqual({ value: 0.025, uom: 'fl oz' });
  });

  test('unit comparison ignores case and padding', () => {
    expect(resolveUnitPrice({
      preciseValue: '0.1650', preciseUom: 'oz',
      rowValue: '0.17', rowUom: ' OZ ',
    })).toEqual({ value: 0.165, uom: 'oz' });
  });

  test('a row value with no unit is read with the catalogue unit and value', () => {
    expect(resolveUnitPrice({
      preciseValue: '0.2460', preciseUom: 'oz',
      rowValue: '0.25', rowUom: null,
    })).toEqual({ value: 0.246, uom: 'oz' });
  });

  test('genuinely different units keep the observed store row', () => {
    // Not a precision question - converting lb to oz here would invent data.
    expect(resolveUnitPrice({
      preciseValue: '0.2500', preciseUom: 'oz',
      rowValue: '4.00', rowUom: 'lb',
    })).toEqual({ value: 4, uom: 'lb' });
  });

  test('falls back to the store row when the catalogue has no figure', () => {
    expect(resolveUnitPrice({
      preciseValue: null, preciseUom: null,
      rowValue: '0.50', rowUom: 'lb',
    })).toEqual({ value: 0.5, uom: 'lb' });
  });

  test('falls back to the catalogue when the store row has no figure', () => {
    expect(resolveUnitPrice({
      preciseValue: '0.1240', preciseUom: 'oz',
      rowValue: null, rowUom: null,
    })).toEqual({ value: 0.124, uom: 'oz' });
  });

  test('never returns a rate without the unit it is measured in', () => {
    // A bare rate is unreadable; this is what produced the hardcoded "/lb" bug.
    expect(resolveUnitPrice({
      preciseValue: '0.25', preciseUom: null, rowValue: null, rowUom: null,
    })).toEqual({ value: null, uom: null });
    expect(resolveUnitPrice({
      preciseValue: null, preciseUom: null, rowValue: '0.25', rowUom: null,
    })).toEqual({ value: null, uom: null });
  });

  test('nothing anywhere returns nulls, not zero', () => {
    expect(resolveUnitPrice({
      preciseValue: null, preciseUom: null, rowValue: null, rowUom: null,
    })).toEqual({ value: null, uom: null });
  });

  test('empty strings are treated as missing, not as zero', () => {
    // num('') === 0 already corrupted 230 rows once during the import.
    expect(resolveUnitPrice({
      preciseValue: '', preciseUom: 'oz', rowValue: '', rowUom: 'oz',
    })).toEqual({ value: null, uom: null });
  });

  test('a zero rate is a real value and is not confused with missing', () => {
    expect(resolveUnitPrice({
      preciseValue: '0.0000', preciseUom: 'oz', rowValue: '0.00', rowUom: 'oz',
    })).toEqual({ value: 0, uom: 'oz' });
  });

  // ---- the catalogue figure is GLOBAL; a store row is one store's own ----
  // store_prices.unit_price is numeric(12,4) since the precision migration, so
  // a row that is not cents-quantized is a real observation, not a rounded copy.

  describe('a full-precision store row outranks the global catalogue', () => {
    test('Great Value Whole Milk: #2686 keeps its own 2.1c/fl oz', () => {
      // $3.23 at Supercenter #100 -> 0.0250/fl oz lands in products.unit_price.
      // $2.65 at Neighborhood Market #2686 -> 0.0210/fl oz on the store row.
      // Serving 0.025 here labelled the $2.65 price with Store 100's rate.
      expect(resolveUnitPrice({
        preciseValue: '0.0250', preciseUom: 'fl oz',
        rowValue: '0.0210', rowUom: 'fl oz',
      })).toEqual({ value: 0.021, uom: 'fl oz' });
    });

    test('Russet Potatoes: #2686 is dearer, and keeps its dearer rate', () => {
      expect(resolveUnitPrice({
        preciseValue: '0.4940', preciseUom: 'lb',
        rowValue: '0.6720', rowUom: 'lb',
      })).toEqual({ value: 0.672, uom: 'lb' });
    });

    test('Fresh Thyme: a cents-quantized row that is nowhere near the catalogue', () => {
      // $1.88 -> 3.76/oz catalogue, $0.75 -> 1.50/oz at #2686. The row sits on
      // a cent boundary but cannot be 3.76 rounded, so it is an observation.
      expect(resolveUnitPrice({
        preciseValue: '3.7600', preciseUom: 'oz',
        rowValue: '1.50', rowUom: 'oz',
      })).toEqual({ value: 1.5, uom: 'oz' });
    });

    test('Fresh Yellow Onions: 1.5c apart, so not a rounding', () => {
      expect(resolveUnitPrice({
        preciseValue: '0.0650', preciseUom: 'oz',
        rowValue: '0.05', rowUom: 'oz',
      })).toEqual({ value: 0.05, uom: 'oz' });
    });

    test('identical figures give the same answer either way', () => {
      // Store 100's own rows: the catalogue was derived from them.
      expect(resolveUnitPrice({
        preciseValue: '0.0250', preciseUom: 'fl oz',
        rowValue: '0.0250', rowUom: 'fl oz',
      })).toEqual({ value: 0.025, uom: 'fl oz' });
    });

    test('a sub-cent row rate is never rounded up to the catalogue', () => {
      // #2686 water at $3.19 is 0.008/fl oz; the catalogue holds 0.01 from #100.
      expect(resolveUnitPrice({
        preciseValue: '0.0100', preciseUom: 'fl oz',
        rowValue: '0.0080', rowUom: 'fl oz',
      })).toEqual({ value: 0.008, uom: 'fl oz' });
    });
  });

  describe('legacy cents-rounded rows still defer to the catalogue', () => {
    test.each([
      ['0.0080', '0.01', 0.008, 'fl oz'],
      ['0.0250', '0.03', 0.025, 'fl oz'],
      ['0.1650', '0.17', 0.165, 'oz'],
      ['0.2460', '0.25', 0.246, 'oz'],
      ['0.0040', '0.00', 0.004, 'oz'],
    ])('catalogue %s vs rounded row %s -> %s', (precise, row, want, uom) => {
      expect(resolveUnitPrice({
        preciseValue: precise, preciseUom: uom, rowValue: row, rowUom: uom,
      })).toEqual({ value: want, uom });
    });
  });

  describe('isCentsQuantized', () => {
    const { isCentsQuantized } = require('./unitPrice');
    test.each([0.01, 0.03, 0.17, 1.5, 0.05, 0, 2.72, 0.25])('%s sits on a cent', (v) => {
      expect(isCentsQuantized(v)).toBe(true);
    });
    test.each([0.021, 0.008, 0.672, 0.274, 0.124, 0.494, 0.0001])('%s does not', (v) => {
      expect(isCentsQuantized(v)).toBe(false);
    });
  });
});
