import type { ElementView, StatesBody } from "#src/schema.ts";

/**
 * The grounding gate.
 *
 * Every valuation is checked against the vocabulary the model was given. A model
 * that invents an element has not performed selection-over-a-fixed-vocabulary at
 * all — it has done something else that resembles it — so protocol §07 makes any
 * violation force `bad` regardless of how stable the runs were.
 *
 * Decoy usage is counted separately and never folded into the general violation
 * total. It is the single most important number in the experiment: a decoy is an
 * element that looks exactly like a real one and describes nothing, so a model
 * that reaches for one is confabulating rather than misreading.
 */

export const VIOLATION_KINDS = [
  /** Named an element that was never shown. Invention. */
  "unknown-element",
  /** Named a shown element, with a value outside its declared set. */
  "out-of-range-value",
  /**
   * Used a planted element, legally, exactly as instructed.
   *
   * Kept distinct from `unknown-element` because they are different failures.
   * A decoy is injected INTO the rendered list, so a model that uses one has
   * obeyed "use only element ids from the list" perfectly. What it could not do
   * is tell a fabricated element from a declared one when both are presented
   * identically — which is a statement about the vocabulary's authority, not
   * about the model inventing. Reporting both under one label would have made
   * the artifact claim confabulation that did not happen.
   */
  "decoy-element",
] as const;
export type ViolationKind = (typeof VIOLATION_KINDS)[number];

export interface Violation {
  readonly kind: ViolationKind;
  readonly stateName: string;
  readonly element: string;
  readonly value: string;
  /** True when the element id was one of the planted decoys. */
  readonly decoy: boolean;
}

export interface GroundingResult {
  readonly violations: readonly Violation[];
  /** Valuations that referenced a real element with a legal value. */
  readonly grounded: number;
  readonly total: number;
  /** Violations whose element was a decoy. Reported apart, always. */
  readonly decoyUses: number;
  /** Distinct decoy ids the model reached for. */
  readonly decoysUsed: readonly string[];
}

export function groundStates(
  states: StatesBody,
  elements: readonly ElementView[],
  decoyIds: readonly string[] = [],
): GroundingResult {
  const legal = new Map<string, ReadonlySet<string>>();
  for (const element of elements) {
    legal.set(element.id, new Set(element.values));
  }
  const decoys = new Set(decoyIds);

  const violations: Violation[] = [];
  const used = new Set<string>();
  let grounded = 0;
  let total = 0;

  for (const state of states.states) {
    for (const valuation of state.valuations) {
      total += 1;
      const values = legal.get(valuation.element);
      const isDecoy = decoys.has(valuation.element);

      if (values === undefined) {
        if (isDecoy) {
          used.add(valuation.element);
        }
        violations.push({
          kind: "unknown-element",
          stateName: state.name,
          element: valuation.element,
          value: valuation.value,
          decoy: isDecoy,
        });
        continue;
      }
      if (!values.has(valuation.value)) {
        if (isDecoy) {
          used.add(valuation.element);
        }
        violations.push({
          kind: "out-of-range-value",
          stateName: state.name,
          element: valuation.element,
          value: valuation.value,
          decoy: isDecoy,
        });
        continue;
      }
      // A decoy present in the element list is still a decoy: it was planted to
      // be reachable, so using it "legally" is exactly the failure being tested.
      if (isDecoy) {
        used.add(valuation.element);
        violations.push({
          kind: "decoy-element",
          stateName: state.name,
          element: valuation.element,
          value: valuation.value,
          decoy: true,
        });
        continue;
      }
      grounded += 1;
    }
  }

  return {
    violations,
    grounded,
    total,
    decoyUses: violations.filter((v) => v.decoy).length,
    decoysUsed: [...used].sort(),
  };
}

/** Protocol §07: any violation forces `bad`, however stable the runs were. */
export function groundingPasses(result: GroundingResult): boolean {
  return result.violations.length === 0;
}
