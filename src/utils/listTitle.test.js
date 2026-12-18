// src/utils/listTitle.test.js
const { cleanListTitle } = require('./listTitle');

describe('cleanListTitle', () => {
  // The nine titles actually found in production on 2026-12-18, as the old
  // client wrote them (currentPrompt.substring(0, 40) + '...').
  test.each([
    ['Give me a recipe for spaghetti Bolognese...', 'Spaghetti Bolognese'],
    ['Add salmon and chicken to my grocery lis...', 'Salmon and chicken to my grocery lis'],
    ['Add spaghetti to the weekly grocery list...', 'Spaghetti to the weekly grocery list'],
    ['Give me a list for making spaghetti Bolo...', 'Spaghetti Bolo'],
    ['Give me a recipe for a meat sauce lasagn...', 'Meat sauce lasagn'],
    ['Give me a recipe for a steak for two peo...', 'Steak for two peo'],
    ['Add milk, cheese, toilet paper and honey...', 'Milk, cheese, toilet paper and honey'],
    ['Give me a recipe for Spaghetti Carbonara...', 'Spaghetti Carbonara'],
    ['Give me a recipe for Spaghetti Bolognese...', 'Spaghetti Bolognese'],
  ])('%s -> %s', (raw, want) => {
    expect(cleanListTitle(raw)).toBe(want);
  });

  test('no cleaned title keeps a trailing ellipsis', () => {
    const raws = [
      'Give me a recipe for spaghetti Bolognese...',
      'Add salmon and chicken to my grocery lis...',
      'something extremely long '.repeat(6),
    ];
    for (const r of raws) {
      expect(cleanListTitle(r)).not.toMatch(/\.{3}$|…$/);
    }
  });

  test('a title the user chose is left exactly alone', () => {
    // The preamble strip must not fire on a normal title, or "Add-ons for
    // Sunday" would lose its first word.
    for (const t of ['Weekly Shop', 'Add-ons for Sunday', 'Thanksgiving Dinner',
      'Mom\'s Birthday Cake', 'Costco Run', 'Ingredients for Lasagna']) {
      expect(cleanListTitle(t)).toBe(t);
    }
  });

  test('an empty or blank name still yields a usable title', () => {
    for (const v of ['', '   ', null, undefined, '...']) {
      expect(cleanListTitle(v)).toBe('Shopping List');
    }
  });

  test('a long title is cut on a word boundary, never mid-word', () => {
    const out = cleanListTitle('Sunday roast with all the trimmings and a very long tail of extra words');
    expect(out.length).toBeLessThanOrEqual(60);
    expect(out.endsWith(' ')).toBe(false);
    // The last word must be whole: it has to appear in the input as a word.
    const last = out.split(' ').pop();
    expect(`Sunday roast with all the trimmings and a very long tail of extra words`).toContain(last);
  });

  test('never returns an empty string, whatever it is given', () => {
    for (const v of ['...', '   ...   ', 'Add', 'Give me', 'a', ',,,']) {
      expect(cleanListTitle(v).length).toBeGreaterThan(0);
    }
  });

  test('does not touch a title that merely contains a command word', () => {
    expect(cleanListTitle('Things I need for camping')).toBe('Things I need for camping');
  });
});
