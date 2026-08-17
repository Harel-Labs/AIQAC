import type { Census } from "#src/elements.ts";

/**
 * Verdicts, and the diagnostics that fall out of having two metrics.
 *
 * Both zone sets were written before the data they judge — the survival bands in
 * the experimentation protocol, the element-count bands in the Tier 0 protocol.
 * Nothing here may be tuned to make a repository look better; that is the whole
 * reason a fixed threshold was chosen over a per-app one.
 */

export type Verdict = "good" | "mid" | "bad";

export interface ZoneReading {
  readonly verdict: Verdict;
  readonly label: string;
}

/** METRIC 1 — a fraction. Is type filtering doing work? */
export function survivalZone(basisPoints: number): ZoneReading {
  if (basisPoints < 1000) {
    return { verdict: "good", label: "type filtering is doing the reduction" };
  }
  if (basisPoints <= 2500) {
    return { verdict: "mid", label: "workable — pre-clustering required before selection" };
  }
  return { verdict: "bad", label: "redesign — type filtering is not the reduction mechanism" };
}

/**
 * METRIC 2 — a count. Is selection tractable?
 *
 * Read against INDEPENDENT elements, not total. A vocabulary padded with
 * coarsenings is longer, not harder: documenso is 229 elements of which 63 are
 * determined by another 63 and one cannot vary at all, so the number that
 * governs tractability is 165.
 */
export function elementCountZone(total: number): ZoneReading {
  if (total < 400) {
    return { verdict: "good", label: "whole vocabulary fits one pass; selection is a naming task" };
  }
  if (total <= 1500) {
    return { verdict: "mid", label: "pre-clustering required before the model sees it" };
  }
  return { verdict: "bad", label: "not a model task at vocabulary level" };
}

export interface Diagnostic {
  readonly code: string;
  readonly message: string;
}

/**
 * Checks that only became possible once the two metrics were separated.
 *
 * The first one is the useful one. `survivingColumns === totalElements` means
 * every surviving column yielded exactly one element AND there are no
 * relational, invariant or set elements at all. That is the signature of an
 * extractor with gaps, not of a schema — n8n reported 58 and 58 while 151
 * relations sat unresolved.
 *
 * It is evidence, not proof: a genuinely flat schema with no declared foreign
 * keys would look the same. So it is reported as a signal to check rather than
 * as a verdict, which is the difference between a diagnostic and an assertion.
 */
export function extractionDiagnostics(census: Census): Diagnostic[] {
  const out: Diagnostic[] = [];

  if (census.independentElements > 0 && census.independentElements === census.survivingColumns) {
    out.push({
      code: "flat-alphabet",
      message:
        "both metrics are equal — every surviving column yields exactly one element and there " +
        "are no relational, invariant or set elements. Usually an extractor gap; occasionally a " +
        "genuinely flat schema. Check the unreadable notes before comparing this ratio to anything.",
    });
  }

  if (census.relationalElements === 0 && census.foreignKeyColumns > 0) {
    out.push({
      code: "unresolved-relations",
      message: `${String(census.foreignKeyColumns)} foreign-key columns produced no relational elements`,
    });
  }

  // "We looked and found none" and "we never looked" are different findings.
  // Conflating them made a gap in our own reading look like a property of the
  // target, which is the exact error the note kinds exist to prevent — repeated
  // one layer up, inside a check written to catch that class of mistake.
  if (census.numericColumns > 0) {
    if (census.migrationsRead === 0) {
      out.push({
        code: "thresholds-unchecked",
        message:
          `${String(census.numericColumns)} numeric columns, and no migrations were read — ` +
          "CHECK constraints were never looked for here. This says nothing about the target.",
      });
    } else if (census.checkConstraintsThatAreThresholds === 0) {
      out.push({
        code: "no-declared-thresholds",
        message:
          `${String(census.numericColumns)} numeric columns and no declared boundary in ` +
          `${String(census.migrationsRead)} migrations — a code-derived threshold would be a ` +
          "hypothesis, never an oracle",
      });
    }
  }

  return out;
}
