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
});
