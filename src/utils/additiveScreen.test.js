const { screenLabel, tierAlerts, norm, AGENCY_TIERS, PERSONAL_TIERS } = require('./additiveScreen');
const { dict, additives, byId } = require('./screeningDictionary');

const s = (ingredients, opts = {}) => screenLabel({ ingredients, ...opts }, dict);
const ids = (t) => s(t).matches.map((m) => m.id);

// ============================================================
// PARITY WITH screen.py
//
// Every assertion the dictionary's own screen.py makes, reproduced here. The
// Python is the reference implementation; if these two ever disagree, what a
// shopper is told about their food has silently changed.
// ============================================================
describe('parity with the reference screen.py', () => {
  test('neutral additives match and claim no crop source', () => {
    const r = s('calcium sulfate, fully hydrogenated oil, modified food starch');
    expect(r.sourceClues).toEqual([]);
    expect([...new Set(r.matches.map((m) => m.screen))]).toEqual(['inventory']);
  });

  test('"fully hydrogenated" is not "partially hydrogenated"', () => {
    // The FDA action is on PARTIALLY hydrogenated oil. Fully hydrogenated oil
    // is a different ingredient and flagging it would be a false alarm on the
    // most serious tier we have.
    expect(ids('fully hydrogenated oil')).not.toContain('partially_hydrogenated_oil');
    expect(ids('partially hydrogenated soybean oil')).toContain('partially_hydrogenated_oil');
  });

  test('indigo carmine is Blue 2, not carmine', () => {
    expect(ids('indigo carmine')).toEqual(['blue_2']);
  });

  test('a sweet potato is not the bioengineered potato', () => {
    expect(s('sweet potatoes').sourceClues).toEqual([]);
    expect(s('potatoes').sourceClues).toEqual(['Potato']);
  });

  test('a crop clue alone never settles GMO status', () => {
    // "Corn syrup or soybean oil alone cannot establish GMO status."
    const r = s('soy lecithin, corn syrup');
    expect(r.status).toBe('unknown');
    expect(r.sourceClues.length).toBeGreaterThan(0);
  });

  test('one colour named three ways is one finding', () => {
    expect(s('FD&C Red No. 40 Lake, Red 40, sodium metabisulfite').matches).toHaveLength(2);
  });

  test('E-numbers match on the whole code only', () => {
    expect(s('E 250').matches[0].screen).toBe('curing');
    expect(s('E2500').matches).toEqual([]);
  });
});

// ============================================================
// GMO wording
// ============================================================
describe('bioengineered disclosures', () => {
  const claim = (...statements) => screenLabel({ statements }, dict).status;

  test('an explicit disclosure is read', () => {
    expect(claim('contains a bioengineered food ingredient.')).toBe('be_disclosed');
    expect(claim('derived from bioengineering')).toBe('derived_disclosed');
    expect(claim('USDA organic')).toBe('organic_mark');
  });

  test('A NEGATION IS NOT A DISCLOSURE', () => {
    // "No bioengineered food ingredients" CONTAINS "bioengineered food".
    // Substring matching here would invert the label's meaning and tell a
    // shopper the opposite of what the package says. This is why a claim is
    // matched only as a complete statement.
    expect(claim('no bioengineered food ingredients')).toBe('unknown');
    expect(claim('bioengineered food')).toBe('be_disclosed');
  });

  test('contradictory evidence is reported, never resolved for the shopper', () => {
    expect(claim('non-GMO', 'bioengineered food')).toBe('review_conflict');
  });

  test('an unresolved disclosure link is its own state', () => {
    expect(screenLabel({ beLinkPending: true }, dict).status).toBe('link_pending');
  });

  test('a reviewed symbol must be a real one', () => {
    expect(screenLabel({ verifiedSymbol: 'be_disclosed' }, dict).status).toBe('be_disclosed');
    expect(() => screenLabel({ verifiedSymbol: 'probably' }, dict)).toThrow();
  });

  test('no evidence means unknown, and unknown is never "clean"', () => {
    expect(screenLabel({}, dict).status).toBe('unknown');
    expect(s('water, salt').status).toBe('unknown');
  });
});

// ============================================================
// WHICH TIERS REACH A SHOPPER
// ============================================================
describe('tierAlerts', () => {
  test('neutral additives never alert, whatever is switched on', () => {
    // 51 of the 104 are inventory: citric acid, guar gum, natamycin,
    // lecithin. "inventory is neutral. Exclude from health alerts."
    const everythingOn = { additiveAlerts: true, needs: [...PERSONAL_TIERS] };
    expect(tierAlerts('inventory', everythingOn)).toBe(false);
    expect(tierAlerts(byId.get('citric_acid').screen, everythingOn)).toBe(false);
    expect(tierAlerts(byId.get('guar_gum').screen, everythingOn)).toBe(false);
  });

  test('agency action alerts on the one switch', () => {
    const on = { additiveAlerts: true };
    AGENCY_TIERS.forEach((t) => expect(tierAlerts(t, on)).toBe(true));
    AGENCY_TIERS.forEach((t) => expect(tierAlerts(t, { additiveAlerts: false })).toBe(false));
  });

  test('a personal need is opt-in and does not ride on the main switch', () => {
    // Someone with phenylketonuria wants aspartame flagged; nobody else does.
    expect(tierAlerts('pku', { additiveAlerts: true })).toBe(false);
    expect(tierAlerts('pku', { additiveAlerts: false, needs: ['pku'] })).toBe(true);
    expect(tierAlerts('sensitivity', { needs: ['pku'] })).toBe(false);
  });

  test('an unrecognised tier stays silent rather than guessing', () => {
    expect(tierAlerts('something_new', { additiveAlerts: true, needs: ['pku'] })).toBe(false);
  });
});

// ============================================================
// THE DICTIONARY ITSELF
// ============================================================
describe('the shipped dictionary', () => {
  test('is the December 2026 drop, whole', () => {
    expect(additives).toHaveLength(104);
    expect(dict.crops).toHaveLength(14);
    expect(dict.claims).toHaveLength(6);
  });

  test('every additive carries a tier this code knows', () => {
    const known = new Set([...AGENCY_TIERS, ...PERSONAL_TIERS, 'inventory']);
    const strays = [...new Set(additives.map((a) => a.screen))].filter((t) => !known.has(t));
    expect(strays).toEqual([]);
  });

  test('every additive carries a source, because a warning owes a reason', () => {
    expect(additives.filter((a) => !/^https?:\/\//.test(a.source))).toEqual([]);
  });

  test('every additive has at least one alias to match on', () => {
    expect(additives.filter((a) => !String(a.terms).trim())).toEqual([]);
  });

  test('a note with a comma in it survived the CSV', () => {
    // additives.csv quotes "...deadline January 15, 2027...". A naive split
    // on commas truncates the row and takes its terms with it.
    expect(byId.get('red_3').note).toContain('January 15, 2027');
    expect(byId.get('red_3').terms.split('|')).toContain('erythrosine');
  });

  test('the tiers split the way the product decision assumed', () => {
    const count = (tiers) => additives.filter((a) => tiers.includes(a.screen)).length;
    expect(count(AGENCY_TIERS)).toBe(23);
    expect(count(PERSONAL_TIERS)).toBe(30);
    expect(count(['inventory'])).toBe(51);
  });
});

describe('norm', () => {
  test('punctuation and case do not change a match', () => {
    expect(norm('FD&C Red No. 40 Lake')).toBe('fd c red no 40 lake');
    expect(norm(null)).toBe('');
    expect(norm(undefined)).toBe('');
  });
});
