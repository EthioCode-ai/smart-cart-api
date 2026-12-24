// admin/src/tiers.js
// ============================================================
// The dictionary's tiers, in the words a reviewer needs.
//
// Deliberately the same wording the app shows a shopper. A reviewer deciding
// whether a finding is real should be reading what the shopper will read, not
// a different and more alarming internal label.
// ============================================================
export const TIERS = {
  regulatory: { label: 'Restricted use', note: 'An FDA action applies to this use.', weight: 0 },
  transition: { label: 'Being phased out', note: 'Scheduled for removal; existing stock can remain.', weight: 1 },
  assessment: { label: 'Under FDA review', note: 'An open safety assessment. Not a finding of harm.', weight: 2 },
  policy: { label: 'Phase-out initiative', note: 'Covered by the synthetic-dye phase-out. Not a revocation.', weight: 3 },
  curing: { label: 'Curing agent', note: 'Context-dependent in cured meat; also controls botulism.', weight: 4 },
  context: { label: 'Depends on context', note: 'Needs food type or co-ingredients to mean anything.', weight: 5 },
  pku: { label: 'Phenylalanine', note: 'Opt-in: matters for phenylketonuria.', weight: 6 },
  sensitivity: { label: 'Possible sensitivity', note: 'Opt-in: can trigger a reaction in sensitive people.', weight: 7 },
  renal_context: { label: 'Phosphate', note: 'Opt-in: counts toward total phosphorus.', weight: 8 },
  tolerance: { label: 'Sugar alcohol', note: 'Opt-in: digestive symptoms in larger amounts.', weight: 9 },
  inventory: { label: 'Neutral', note: 'Tracked, never alerted on. Excluded from health alerts.', weight: 10 },
};

export const AGENCY = ['regulatory', 'transition', 'assessment', 'policy', 'curing', 'context'];
export const PERSONAL = ['pku', 'sensitivity', 'renal_context', 'tolerance'];

export const tierOf = (k) => TIERS[k] || { label: k, note: '', weight: 99 };
