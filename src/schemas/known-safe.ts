import { z } from 'zod';
import { casNumberPattern } from './substance.js';

/**
 * One entry in the curated known-safe substance allowlist. A substance confirmed
 * non-hazardous by a human reviewer despite having no Annex VI entry, so the matcher can
 * resolve it as a clean match instead of escalating `synonymMismatch`.
 *
 * Annex VI absence does NOT by itself mean non-hazardous - a substance nobody has checked is
 * indistinguishable from a genuinely safe one until a human reviews it. Every entry therefore
 * records who confirmed it, when, and on what basis. This is a deliberate, per-substance
 * exception list, never a default "absence means safe" rule.
 */
export const KnownSafeSubstanceSchema = z.object({
  casNumber: z
    .string()
    .regex(casNumberPattern, 'must look like a CAS number, e.g. 7732-18-5')
    .optional(),
  /** Matched case-insensitively against the declared substance name when no CAS matches. */
  name: z.string().min(1),
  /** Who confirmed this substance non-hazardous. */
  reviewedBy: z.string().min(1),
  /** ISO date (YYYY-MM-DD) the confirmation was recorded. */
  reviewedOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be an ISO date, e.g. 2026-07-28'),
  /** Why the substance is non-hazardous, and on what basis. */
  basis: z.string().min(1),
});

export type KnownSafeSubstance = z.infer<typeof KnownSafeSubstanceSchema>;
