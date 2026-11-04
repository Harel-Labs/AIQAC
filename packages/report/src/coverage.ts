import { basisPoints } from "@qarth/core";
import { z } from "zod";

/**
 * R5 — the coverage gate, fixed before the run it governs.
 *
 * `e3-requirements` §R5 demanded a threshold declared in advance and never gave
 * a number; `e3-final-design` §05 made `uninterpretable` reachable when the gate
 * is unmet, but a zone nobody can compute is a zone that never fires. The
 * number lives here, in the package that computes the zones, so the gate is
 * enforced by code and not by a paragraph in a plan.
 *
 * The threshold is anchored only on E2's coverage measurements — never on an E3
 * bloat figure, which would make the gate pick a number the candidate passes.
 *
 * Coverage is *used / in vocabulary*, per element class, exactly as E2 review 01
 * §00 defines it. Never pooled: a pooled figure is what hid a 1.6% inside a
 * 13.9%.
 */

/** Relational coverage must be at least 10% (1000 basis points). */
export const COVERAGE_GATE_BP = 1000;

/** …and at least 5 relational elements must actually be used. */
export const COVERAGE_GATE_MIN_ELEMENTS = 5;

/**
 * One element class's coverage, as E2 review 01 §00 prints it.
 *
 * `used` may exceed nothing but may not exceed `inVocabulary` — using an
 * element that is not in the vocabulary is a parser defect, not coverage.
 */
export const elementClassCoverageSchema = z.strictObject({
  class: z.enum(["columnar", "relational", "invariant"]),
  inVocabulary: z.number().int().nonnegative(),
  used: z
    .number()
    .int()
    .nonnegative()
    .refine((used) => used >= 0),
});

export type ElementClassCoverage = z.infer<typeof elementClassCoverageSchema>;

/**
 * The per-class coverage block the sensitivity artifact carries.
 *
 * Nullable as a whole: a run with no selection produced no coverage, and
 * "this suite covered nothing" and "nobody measured coverage" are different
 * claims. Only one of them belongs in a denominator.
 */
export const coverageSchema = z.strictObject({
  byClass: z.array(elementClassCoverageSchema),
});

export type Coverage = z.infer<typeof coverageSchema>;

export function coverageOf(cls: ElementClassCoverage): number {
  return basisPoints(cls.used, cls.inVocabulary);
}

/**
 * The relational arm of the gate, or null when no coverage was measured.
 *
 * The gate reads the relational class only — that is the class the pooled
 * figure hid, and the one R5 exists to protect.
 */
export function relationalCoverage(
  coverage: Coverage | null,
): { coverage: number; used: number } | null {
  const relational = coverage?.byClass.find((cls) => cls.class === "relational");
  if (relational === undefined) {
    return null;
  }
  return { coverage: coverageOf(relational), used: relational.used };
}

/**
 * R5's gate, as `e3-final-design` §05 states it: if the gate is unmet, the
 * bloat percentage is not reported as a finding and the run is
 * `uninterpretable`.
 *
 * Returns null when coverage was not measured — an unmeasured gate cannot be
 * unmet, and the zone decision belongs to the caller that knows why.
 */
export function coverageGateUnmet(coverage: Coverage | null): boolean | null {
  const relational = relationalCoverage(coverage);
  if (relational === null) {
    return null;
  }
  return relational.coverage < COVERAGE_GATE_BP || relational.used < COVERAGE_GATE_MIN_ELEMENTS;
}
