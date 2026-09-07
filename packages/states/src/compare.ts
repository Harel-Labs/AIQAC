import { basisPoints } from "@qarth/core";
import type { CanonicalPair, CanonicalState } from "#src/canonicalize.ts";

/**
 * The comparator — protocol §03's three definitions, implemented literally.
 *
 * Agreement is measured over canonicalised extensions, so naming instability
 * (cosmetic, canonicalisable) and selection instability (substantive) stay
 * separate. Collapsed into a single string diff, the protocol's whole
 * `coherent but unstable` middle zone reads as failure.
 */

const PARTIAL_THRESHOLD_BP = 5000;

function key(pair: CanonicalPair): string {
  return `${pair.element}=${pair.value}`;
}

/** Jaccard over `(element, value)` pairs, in basis points — bodies carry no floats. */
export function jaccard(a: CanonicalState, b: CanonicalState): number {
  const left = new Set(a.extension.map(key));
  const right = new Set(b.extension.map(key));
  if (left.size === 0 && right.size === 0) {
    return 0;
  }
  let shared = 0;
  for (const value of left) {
    if (right.has(value)) {
      shared += 1;
    }
  }
  return basisPoints(shared, left.size + right.size - shared);
}

/** Same element, different value. A contradiction is never a partial match. */
export function contradicts(a: CanonicalState, b: CanonicalState): boolean {
  const left = new Map(a.extension.map((p) => [p.element, p.value]));
  for (const pair of b.extension) {
    const other = left.get(pair.element);
    if (other !== undefined && other !== pair.value) {
      return true;
    }
  }
  return false;
}

export function isExactMatch(a: CanonicalState, b: CanonicalState): boolean {
  return jaccard(a, b) === 10000;
}

export function isPartialMatch(a: CanonicalState, b: CanonicalState): boolean {
  return jaccard(a, b) >= PARTIAL_THRESHOLD_BP && !contradicts(a, b);
}

export interface AgreementResult {
  /** Symmetric F1 over partial matches, in basis points. */
  readonly agreement: number;
  readonly exact: number;
  readonly partial: number;
  readonly leftCount: number;
  readonly rightCount: number;
}

/**
 * Greedy matching, best pair first.
 *
 * Greedy rather than optimal because the assignment problem's exact solution
 * would change the number for reasons unrelated to the selector, and a metric
 * whose value depends on the matching algorithm is measuring the wrong thing.
 * Ties break byte-wise so the result does not depend on input order.
 */
export function compareRuns(
  left: readonly CanonicalState[],
  right: readonly CanonicalState[],
): AgreementResult {
  const candidates: { l: number; r: number; score: number }[] = [];
  for (let i = 0; i < left.length; i += 1) {
    for (let j = 0; j < right.length; j += 1) {
      const l = left[i];
      const r = right[j];
      if (l === undefined || r === undefined || !isPartialMatch(l, r)) {
        continue;
      }
      candidates.push({ l: i, r: j, score: jaccard(l, r) });
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.l - b.l || a.r - b.r);

  const takenLeft = new Set<number>();
  const takenRight = new Set<number>();
  let partial = 0;
  let exact = 0;
  for (const candidate of candidates) {
    if (takenLeft.has(candidate.l) || takenRight.has(candidate.r)) {
      continue;
    }
    takenLeft.add(candidate.l);
    takenRight.add(candidate.r);
    partial += 1;
    if (candidate.score === 10000) {
      exact += 1;
    }
  }

  // Symmetric F1: precision over the left set, recall over the right.
  const denominator = left.length + right.length;
  const agreement = denominator === 0 ? 0 : basisPoints(2 * partial, denominator);

  return { agreement, exact, partial, leftCount: left.length, rightCount: right.length };
}

export interface PairwiseResult {
  /** Mean agreement across every pair, in basis points. */
  readonly agreement: number;
  readonly pairs: readonly AgreementResult[];
}

/**
 * All pairs across N runs, averaged.
 *
 * Three seeds give three comparisons rather than one. A stability estimate from
 * a single pair is not an estimate.
 */
export function pairwiseAgreement(runs: readonly (readonly CanonicalState[])[]): PairwiseResult {
  const pairs: AgreementResult[] = [];
  for (let i = 0; i < runs.length; i += 1) {
    for (let j = i + 1; j < runs.length; j += 1) {
      const a = runs[i];
      const b = runs[j];
      if (a === undefined || b === undefined) {
        continue;
      }
      pairs.push(compareRuns(a, b));
    }
  }
  if (pairs.length === 0) {
    return { agreement: 0, pairs };
  }
  const total = pairs.reduce((sum, p) => sum + p.agreement, 0);
  return { agreement: Math.round(total / pairs.length), pairs };
}
