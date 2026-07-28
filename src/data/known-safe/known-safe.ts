import {
  KnownSafeSubstanceSchema,
  type KnownSafeSubstance,
} from '../../schemas/known-safe.js';

/**
 * Curated known-safe substance allowlist.
 *
 * A data tier kept separate from src/data/clp-reference/'s fixture and generated Annex VI
 * datasets: it is neither a hand-authored test fixture nor an ingested Annex VI row, so it
 * must not be merged into or confused with either. These substances have no harmonised Annex
 * VI classification, so against the real dataset the matcher would otherwise escalate them as
 * `synonymMismatch` every time. Each is an explicit, human-reviewed exception recording who
 * confirmed it non-hazardous, when, and on what basis - Annex VI absence alone never
 * justifies inclusion.
 *
 * Curated by hand, NOT ingested from any source; do not add an entry without recording its
 * review provenance.
 */
const entries: KnownSafeSubstance[] = [
  {
    casNumber: '7732-18-5',
    name: 'Water',
    reviewedBy: 'Alexandra Verhaven',
    reviewedOn: '2026-07-28',
    basis:
      'No harmonised CLP Annex VI classification; universally recognised non-hazardous solvent/diluent, present in nearly every aqueous formulation.',
  },
  {
    casNumber: '56-81-5',
    name: 'Glycerol',
    reviewedBy: 'Alexandra Verhaven',
    reviewedOn: '2026-07-28',
    basis:
      'No harmonised CLP Annex VI classification; well-characterised non-hazardous humectant/carrier with no self-classified hazards of concern.',
  },
  {
    casNumber: '1332-58-7',
    name: 'Kaolin',
    reviewedBy: 'Alexandra Verhaven',
    reviewedOn: '2026-07-28',
    basis:
      'No harmonised CLP Annex VI classification; inert aluminosilicate mineral carrier, not classified as hazardous.',
  },
];

export const knownSafeAllowlist: KnownSafeSubstance[] = entries.map((entry) =>
  KnownSafeSubstanceSchema.parse(entry),
);
