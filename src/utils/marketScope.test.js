// src/utils/marketScope.test.js
const { formatScopeSql } = require('./marketScope');

describe('formatScopeSql', () => {
  test('binds the given placeholder twice and nothing else', () => {
    // Once to test for "no store context", once to look the format up.
    const sql = formatScopeSql(4);
    expect(sql.match(/\$4/g)).toHaveLength(2);
    // No other placeholder may appear, or the caller's parameter list shifts.
    const placeholders = sql.match(/\$\d+/g) || [];
    expect([...new Set(placeholders)]).toEqual(['$4']);
  });

  test('qualifies the column when an alias is given', () => {
    const sql = formatScopeSql(2, 'mp.format_key');
    expect(sql).toContain('mp.format_key IS NULL');
    expect(sql).toContain('mp.format_key = (SELECT s_fmt.format_key');
  });

  test('a NULL store id leaves the read zone-only rather than empty', () => {
    // The first disjunct must short-circuit, or a caller with coordinates but
    // no store would get no market price at all once every row is stamped.
    expect(formatScopeSql(1)).toMatch(/^\(\$1::uuid IS NULL/);
  });

  test('legacy unscoped rows stay readable', () => {
    expect(formatScopeSql(1)).toContain('format_key IS NULL');
  });

  test('its subquery alias cannot collide with a caller table named s', () => {
    // products.js brand-options already joins `stores s`; reusing `s` here
    // would shadow it and silently scope against the wrong row.
    expect(formatScopeSql(1)).toContain('stores s_fmt');
    expect(formatScopeSql(1)).not.toMatch(/FROM stores s(?![_a-z])/);
  });
});
