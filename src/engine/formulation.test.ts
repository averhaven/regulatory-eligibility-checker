import { describe, expect, it } from 'vitest';
import { buildSubstanceMatcher, classifyFormulation } from './index.js';
import { clpReferenceDataset } from '../data/clp-reference/fixtures/dataset.js';
import { annexViDataset } from '../data/clp-reference/generated/annex-vi.js';
import { knownSafeAllowlist } from '../data/known-safe/known-safe.js';
import {
  agriguard480ec,
  agriguard480ecPlus,
  fieldclearDust,
  fieldclearGranular,
} from '../data/mock/formulations/index.js';

/**
 * End-to-end tests running the real deterministic pipeline (compound -> match -> classify)
 * against the real mock formulations, via the real substance matcher built over the small
 * hand-authored fixture dataset. Every expected number below was hand-derived from the real
 * mock data's concentrations and the real CLP reference data in
 * src/data/clp-reference/fixtures/dataset.ts during implementation.
 *
 * The fixture has only one row per substance by original Milestone 1/2 design, so it cannot
 * exercise grouping-entry/note-code ambiguity detection - see the "against the real Annex VI
 * dataset" describe block in ../matcher/substance-matcher.test.ts for the same designed
 * ambiguous substances matched against the real Annex VI dataset, which does have that
 * structure.
 */
const match = buildSubstanceMatcher(clpReferenceDataset);

describe('classifyFormulation (end-to-end against real mock formulations)', () => {
  it('agriguard480ec: acute tox Category 4 via unknown-correction, CMR Carc.1B via cross-formulant formaldehyde aggregation', () => {
    const verdict = classifyFormulation(agriguard480ec, match);

    // "Dursban Technical" (chlorpyrifos synonym, no CAS) is 15.75% of product and matches
    // nothing in the reference dataset -> unknown toxicity, feeds the >10%-unknown
    // correction. Only cypermethrin (1.5%, Cat 4) and methanol (9.5%, Cat 3) contribute.
    expect(verdict.acuteToxicity.unknownConcentrationPercent).toBeCloseTo(15.75, 5);
    expect(verdict.acuteToxicity.usedUnknownCorrection).toBe(true);
    expect(verdict.acuteToxicity.ateMixMgPerKg).toBeCloseTo(859.69, 1);
    expect(verdict.acuteToxicity.category).toBe('4');
    expect(verdict.acuteToxicity.sameCategoryShortcutApplied).toBe(false);

    // Formaldehyde (0.1% via preservativePackage + 0.075% via biocideReserveBlend = 0.175%
    // total) is too dilute to trigger any skin/eye corrosion classification.
    expect(verdict.skinEyeCorrosion.classifications).toEqual([]);

    // But 0.175% DOES cross the Carc. 1B generic concentration limit (0.1%) - only because
    // of cross-formulant aggregation; neither formulant alone would reach it.
    expect(verdict.cmr.classifications).toHaveLength(1);
    expect(verdict.cmr.classifications[0]).toMatchObject({
      endpoint: 'carcinogenicity',
      category: '1B',
    });

    // Formaldehyde is Carc. 1B in real Annex VI, which bans it as a co-formulant per
    // Reg. (EU) 2023/574 points 1-3 outright - unconditional on the 0.175% concentration
    // that (separately) also crosses the CMR mixture-classification GCL above.
    expect(verdict.eligible).toBe(false);
    expect(verdict.coFormulantEligibility.bannedCoFormulants).toHaveLength(1);
    expect(verdict.coFormulantEligibility.bannedCoFormulants[0]).toMatchObject({
      name: 'Formaldehyde',
      category: '1B',
    });
  });

  it('agriguard480ecPlus: dilution keeps acute tox unclassified, straight additivity triggers Skin Corr. 1A', () => {
    const verdict = classifyFormulation(agriguard480ecPlus, match);

    // Cypermethrin (2%, Cat 4) + potassium hydroxide (1%, Cat 4, its real dual
    // classification) are both Category 4, but too dilute for the ATEmix arithmetic to
    // classify (~16667 mg/kg, above the 2000 cutoff) - and the same-category shortcut must
    // NOT escalate a genuinely dilute result up to the shared category.
    expect(verdict.acuteToxicity.sameCategoryShortcutApplied).toBe(false);
    expect(verdict.acuteToxicity.category).toBeNull();

    // Sulfuric acid (3%), acetic acid (2.25%), sodium hydroxide (3%), and potassium
    // hydroxide (1%) combine via SCL-additivity: sum(Ci/SCLi) for Skin Corr. 1A =
    // 3/15 + 2.25/90 + 3/5 + 1/5 = 1.025 >= 1.
    expect(verdict.skinEyeCorrosion.classifications).toEqual(['skinCorr1A']);

    expect(verdict.cmr.classifications).toEqual([]);

    // No formaldehyde/boric acid formulant in this variant - no CMR 1A/1B substance at
    // all, so it's eligible despite the Skin Corr. 1A mixture classification above (skin/
    // eye corrosion isn't a co-formulant cut-off criterion under Reg. (EU) 2023/574).
    expect(verdict.eligible).toBe(true);
  });

  it('fieldclearDust: acidPhAdjuster at low concentration stays below every skin/eye threshold', () => {
    const verdict = classifyFormulation(fieldclearDust, match);

    // No oral-acute-toxicity-classified substance is present at all.
    expect(verdict.acuteToxicity.category).toBeNull();
    expect(verdict.acuteToxicity.ateMixMgPerKg).toBeNull();

    // Sulfuric acid (1%), acetic acid (0.75%), and phosphoric acid (1%, via
    // phosphoricConditioningAgent) all contribute to the skinCorr1B/skinIrrit2 SCL-additivity
    // sums, but every sum stays well below 1 at these concentrations.
    expect(verdict.skinEyeCorrosion.classifications).toEqual([]);

    // Phosphoric acid has no CMR classification in the reference dataset.
    expect(verdict.cmr.classifications).toEqual([]);

    // No CMR-1A/1B-classified substance present at all.
    expect(verdict.eligible).toBe(true);
  });

  it('fieldclearGranular: a single dilute Category 3 substance stays unclassified; boric acid stays below its real SCL', () => {
    const verdict = classifyFormulation(fieldclearGranular, match);

    // Methanol alone at 4.75% (Cat 3): ATEmix ~= 2105 mg/kg, above the 2000 cutoff -
    // genuinely unclassified, and the single-substance "same category" shortcut must not
    // force it up to Category 3 (dilution isn't the arithmetic artifact the shortcut guards
    // against).
    expect(verdict.acuteToxicity.category).toBeNull();

    expect(verdict.skinEyeCorrosion.classifications).toEqual([]);

    // Boric acid at 2% is above the 0.3% generic limit but below its real 5.5% SCL, so it
    // does NOT trigger Repr. 1B. Formaldehyde at 0.2% (this formulation's only formaldehyde
    // source) DOES cross the 0.1% Carc. 1B generic limit on its own.
    expect(verdict.cmr.classifications).toHaveLength(1);
    expect(verdict.cmr.classifications[0]).toMatchObject({
      endpoint: 'carcinogenicity',
      category: '1B',
    });

    // Both boric acid (Repro. 1B, real classification) and formaldehyde (Carc. 1B) are
    // banned co-formulants regardless of their below-SCL/at-GCL concentrations.
    expect(verdict.eligible).toBe(false);
    expect(verdict.coFormulantEligibility.bannedCoFormulants).toHaveLength(2);
  });
});

/**
 * What the matcher actually flags against the small fixture, as opposed to the real Annex VI
 * dataset (see the "against the real Annex VI dataset" describe block in
 * ../matcher/substance-matcher.test.ts). The fixture has only one row per substance by
 * design, so grouping-entry ambiguity can't show up here even for substances that do carry it
 * in real life (boric acid) - relevantNoteCode is still visible here, since phosphoric acid's
 * note code is modeled directly on its single fixture row, not dependent on a sibling.
 */
describe('classifyFormulation.ambiguousSubstances (against the small fixture)', () => {
  it('agriguard480ec: flags Dursban Technical (synonymMismatch) and Formaldehyde (missingScl)', () => {
    const verdict = classifyFormulation(agriguard480ec, match);

    const byName = new Map(verdict.ambiguousSubstances.map((s) => [s.name, s]));
    expect(byName.get('Dursban Technical')?.ambiguityReasons.map((r) => r.code)).toEqual([
      'synonymMismatch',
    ]);
    expect(byName.get('Formaldehyde')?.ambiguityReasons.map((r) => r.code)).toEqual([
      'missingScl',
    ]);
    expect(verdict.ambiguousSubstances).toHaveLength(2);
  });

  it('fieldclearDust: flags phosphoric acid (relevantNoteCode) consistently, same as the real dataset', () => {
    const verdict = classifyFormulation(fieldclearDust, match);

    const byName = new Map(verdict.ambiguousSubstances.map((s) => [s.name, s]));
    expect(byName.get('Phosphoric acid')?.ambiguityReasons.map((r) => r.code)).toEqual([
      'relevantNoteCode',
    ]);
  });

  it('fieldclearGranular: boric acid is a clean match against the fixture (no sibling row); formaldehyde is missingScl', () => {
    const verdict = classifyFormulation(fieldclearGranular, match);

    expect(
      verdict.ambiguousSubstances.find((s) => s.name === 'Boric acid'),
    ).toBeUndefined();
    const byName = new Map(verdict.ambiguousSubstances.map((s) => [s.name, s]));
    expect(byName.get('Formaldehyde')?.ambiguityReasons.map((r) => r.code)).toEqual([
      'missingScl',
    ]);
  });
});

/**
 * The known-safe allowlist (Milestone 4.5) in the full pipeline, run against the REAL Annex VI
 * dataset (where water/glycerol have no entry, unlike the fixture, which models them as
 * empty-facet rows). Without the allowlist they escalate as synonymMismatch AND count as
 * unknown toxicity in the ATEmix correction; with it they resolve as known-safe and drop out of
 * both. agriguard480ec carries water (29.5% of product) and glycerol (9%).
 */
describe('classifyFormulation.knownSafeSubstances (against the real Annex VI dataset)', () => {
  const matchReal = buildSubstanceMatcher(annexViDataset);
  const matchRealWithAllowlist = buildSubstanceMatcher(
    annexViDataset,
    knownSafeAllowlist,
  );

  it('resolves water and glycerol as known-safe instead of escalating them', () => {
    const withAllowlist = classifyFormulation(agriguard480ec, matchRealWithAllowlist);

    const safeNames = withAllowlist.knownSafeSubstances.map((s) => s.name).sort();
    expect(safeNames).toEqual(['Glycerol', 'Water']);
    for (const safe of withAllowlist.knownSafeSubstances) {
      expect(safe.knownSafe.reviewedBy).toBeTruthy();
      expect(safe.knownSafe.basis).toBeTruthy();
    }

    // Known-safe substances are a clean match, so they must NOT also appear as ambiguous.
    const ambiguousNames = withAllowlist.ambiguousSubstances.map((s) => s.name);
    expect(ambiguousNames).not.toContain('Water');
    expect(ambiguousNames).not.toContain('Glycerol');
  });

  it('excludes allowlisted fillers from the >10%-unknown acute-toxicity correction', () => {
    const withoutAllowlist = classifyFormulation(agriguard480ec, matchReal);
    const withAllowlist = classifyFormulation(agriguard480ec, matchRealWithAllowlist);

    // Without the allowlist, water + glycerol are unmatched -> counted as unknown toxicity,
    // inflating the unknown fraction. With it, only "Dursban Technical" (15.75%) is unknown -
    // matching the fixture-based test above, where water/glycerol are known empty-facet rows.
    expect(withAllowlist.acuteToxicity.unknownConcentrationPercent).toBeCloseTo(15.75, 5);
    expect(withoutAllowlist.acuteToxicity.unknownConcentrationPercent).toBeGreaterThan(
      withAllowlist.acuteToxicity.unknownConcentrationPercent,
    );
  });

  it('leaves knownSafeSubstances empty when no allowlist is supplied', () => {
    const withoutAllowlist = classifyFormulation(agriguard480ec, matchReal);

    expect(withoutAllowlist.knownSafeSubstances).toEqual([]);
  });
});
