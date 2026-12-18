// src/utils/barcodeKey.test.js
const {
  isUsableBarcode, rejectionReason, normalizeName, deriveScanKey, resolveProductKey,
} = require('./barcodeKey');

describe('isUsableBarcode', () => {
  test('accepts the real retail lengths', () => {
    expect(isUsableBarcode('03600029145')).toBe(false);      // 11, not a symbology
    expect(isUsableBarcode('036000291452')).toBe(true);      // UPC-A
    expect(isUsableBarcode('4006381333931')).toBe(true);     // EAN-13
    expect(isUsableBarcode('96385074')).toBe(true);          // EAN-8
    expect(isUsableBarcode('10036000291455')).toBe(true);    // ITF-14
  });

  test('accepts produce PLU codes', () => {
    expect(isUsableBarcode('4011')).toBe(true);   // bananas
    expect(isUsableBarcode('94011')).toBe(true);  // organic bananas
  });

  test('rejects the shelf-tag short-links that caused this', () => {
    expect(isUsableBarcode('w-mt.co/q/30dkCRA01c4J0-72EAH')).toBe(false);
    expect(isUsableBarcode('https://w-mt.co/q/abc')).toBe(false);
    expect(isUsableBarcode('www.walmart.com/ip/123')).toBe(false);
  });

  test('rejects placeholders and junk', () => {
    expect(isUsableBarcode('111111111111')).toBe(false);
    expect(isUsableBarcode('000000000000')).toBe(false);
    expect(isUsableBarcode('not a barcode')).toBe(false);
    expect(isUsableBarcode('')).toBe(false);
    expect(isUsableBarcode(null)).toBe(false);
    expect(isUsableBarcode(undefined)).toBe(false);
  });

  test('rejects numeric strings of the wrong length', () => {
    expect(isUsableBarcode('6119075')).toBe(false);  // 7 digits - the real malformed key
    expect(isUsableBarcode('123')).toBe(false);
    expect(isUsableBarcode('123456789012345')).toBe(false);
  });

  test('accepts the synthetic keys this system mints', () => {
    expect(isUsableBarcode('WMT-10450115')).toBe(true);
    expect(isUsableBarcode('SCAN-a1b2c3d4e5f60718')).toBe(true);
    expect(isUsableBarcode('WMT-')).toBe(false);
  });

  test('a valid-checksum UPC is accepted on shape, not judged on looks', () => {
    // "112212121111" was called fabricated; it carries a valid UPC-A
    // checksum. Shape is what this function judges, and 12 digits passes.
    expect(isUsableBarcode('112212121111')).toBe(true);
  });
});

describe('rejectionReason', () => {
  test('names the specific problem so the client can show it', () => {
    expect(rejectionReason('w-mt.co/q/x')).toBe('url_not_barcode');
    expect(rejectionReason('abc')).toBe('not_numeric');
    expect(rejectionReason('1111')).toBe('repeated_digit_placeholder');
    expect(rejectionReason('6119075')).toBe('wrong_length_7');
    expect(rejectionReason('')).toBe('empty');
  });
});

describe('normalizeName', () => {
  test('collapses the things that vary between captures of one tag', () => {
    expect(normalizeName('  AB  SPAGHETTI   24OZ ')).toBe('ab spaghetti 24oz');
    expect(normalizeName('Bertolli Vodka Sauce')).toBe('bertolli vodka sauce');
    expect(normalizeName("Gorton's Beer-Battered")).toBe('gorton s beer battered');
  });

  test('KEEPS size and count - they are what distinguish products', () => {
    const a = normalizeName('Great Value Purified Drinking Water, 16.9 fl oz, 24 Count');
    const b = normalizeName('Great Value Purified Drinking Water, 16.9 fl oz Bottles, 40 Count Pack');
    expect(a).not.toBe(b);
    expect(a).toContain('24');
    expect(b).toContain('40');
  });
});

describe('deriveScanKey', () => {
  test('is stable: the same name always yields the same key', () => {
    const a = deriveScanKey('AB SPAGHETTI 24OZ');
    const b = deriveScanKey('  ab spaghetti 24oz  ');
    expect(a).toBe(b);
    expect(a).toMatch(/^SCAN-[0-9a-f]{16}$/);
  });

  test('different products get different keys', () => {
    expect(deriveScanKey('Great Value Whole Milk, Gallon'))
      .not.toBe(deriveScanKey('Great Value 2% Milk, Gallon'));
  });

  test('refuses to invent an identity from nothing', () => {
    expect(deriveScanKey('')).toBeNull();
    expect(deriveScanKey('  ')).toBeNull();
    expect(deriveScanKey('ab')).toBeNull();
    expect(deriveScanKey(null)).toBeNull();
  });
});

describe('resolveProductKey', () => {
  test('a real barcode is used as-is', () => {
    expect(resolveProductKey({ barcode: '036000291452', name: 'Anything' }))
      .toEqual({ key: '036000291452', source: 'barcode', reason: null });
  });

  test('a shelf-tag link falls back to a name-derived key', () => {
    const r = resolveProductKey({
      barcode: 'w-mt.co/q/30dkCRA01c4J0-72EAH',
      name: 'Austin Hope Cabernet Sauvignon 750ml',
    });
    expect(r.source).toBe('derived');
    expect(r.reason).toBe('url_not_barcode');
    expect(r.key).toMatch(/^SCAN-[0-9a-f]{16}$/);
  });

  test('two photos of the same tag now converge on ONE key', () => {
    // This is the whole point. Different link each time, same product.
    const first = resolveProductKey({ barcode: 'w-mt.co/q/AAA', name: 'AB SPAGHETTI 24OZ' });
    const second = resolveProductKey({ barcode: 'w-mt.co/q/BBB', name: 'AB SPAGHETTI 24OZ' });
    expect(first.key).toBe(second.key);
  });

  test('unusable barcode AND unusable name means reject, not invent', () => {
    const r = resolveProductKey({ barcode: 'w-mt.co/q/AAA', name: '' });
    expect(r.key).toBeNull();
    expect(r.reason).toBe('url_not_barcode_and_no_usable_name');
  });

  test('trims surrounding whitespace on a good barcode', () => {
    expect(resolveProductKey({ barcode: '  036000291452  ', name: 'x' }).key)
      .toBe('036000291452');
  });
});

describe('synthetic keys from every catalogue source', () => {
  // One prefix per source. A key the server accepts but the client's mirror in
  // src/utils/barcode.js rejects produces an untappable row with no chevron -
  // 349 Whole Foods products were in that state, 221 with image galleries.
  test.each([
    ['WMT-10450119', true, 'Walmart item id'],
    ['WFM-B000QCNRJI', true, 'Whole Foods ASIN'],
    ['TGT-12925351', true, 'Target TCIN fallback'],
    ['SCAN-fdc4addd2bbefd8e', true, 'name hash'],
    ['044000032197', true, 'real UPC-A'],
    ['WFM-', false, 'prefix with no id'],
    ['WFM-abc def', false, 'id with a space'],
    ['https://wfm.co/q/abc', false, 'shelf-tag link'],
  ])('%s -> %s (%s)', (value, want) => {
    expect(isUsableBarcode(value)).toBe(want);
  });
});
