import { describe, expect, it } from 'vitest';
import { KnownSafeSubstanceSchema } from '../../schemas/known-safe.js';
import { knownSafeAllowlist } from './known-safe.js';

describe('knownSafeAllowlist', () => {
  it('seeds water, glycerol, and kaolin', () => {
    const cas = knownSafeAllowlist.map((s) => s.casNumber).sort();
    expect(cas).toEqual(['1332-58-7', '56-81-5', '7732-18-5']);
  });

  it('every entry validates against the schema and records non-empty review provenance', () => {
    for (const entry of knownSafeAllowlist) {
      expect(() => KnownSafeSubstanceSchema.parse(entry)).not.toThrow();
      expect(entry.reviewedBy.length).toBeGreaterThan(0);
      expect(entry.reviewedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(entry.basis.length).toBeGreaterThan(0);
    }
  });
});
