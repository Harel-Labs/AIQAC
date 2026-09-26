import { byteCompare } from "@qarth/core";
import type { ElementView, StatesBody } from "#src/schema.ts";

/**
 * Canonicalisation by extension, not by name.
 *
 * Two seeds naming the same state `order_awaiting_payment` and `payment_pending`
 * agree; a string diff calls that disagreement. What matters is whether the runs
 * picked the same *valuation sets*, so comparison happens over extensions and
 * names are left to the human coherence pass.
 *
 * The fold is the load-bearing step. `fk_existence` is a strict coarsening of
 * `fk_cardinality` — 63 of documenso's 228 elements are determined by another 63
 * — so a run encoding a state as `existence=exists` and one encoding it as
 * `cardinality=many` are agreeing, and a comparator that cannot see that
 * measures the schema's encoding freedom rather than the selector.
 */

/**
 * Both sides coarsen onto `{zero, nonzero}`, keyed by the base element.
 *
 * The pipeline plan's example does not resolve on its own — existence has two
 * values and cardinality three, so neither maps losslessly onto the other.
 * Coarsening both onto the coarser of the two is decided here rather than left
 * ambiguous in code: `exists` and `many` and `one` all become `nonzero`, and
 * `not_exists` and `zero` both become `zero`.
 */
const ZERO_VALUES = new Set(["zero", "not_exists", "absent", "false"]);

export interface CanonicalPair {
  readonly element: string;
  readonly value: string;
}

export interface CanonicalState {
  readonly name: string;
  /** sort key: byte-wise by `element` then `value`. Set equality is order-free. */
  readonly extension: readonly CanonicalPair[];
}

function coarsen(value: string): string {
  return ZERO_VALUES.has(value) ? "zero" : "nonzero";
}

/**
 * Fold derived elements onto their base, drop elements that cannot vary, sort.
 *
 * A state whose extension is empty afterwards is dropped entirely — it carried
 * no information that survived canonicalisation, and keeping it would let an
 * empty set match another empty set and inflate agreement.
 */
export function canonicaliseStates(
  states: StatesBody,
  elements: readonly ElementView[],
): CanonicalState[] {
  const byId = new Map(elements.map((e) => [e.id, e]));

  const out: CanonicalState[] = [];
  for (const state of states.states) {
    const pairs = new Map<string, string>();

    for (const valuation of state.valuations) {
      const element = byId.get(valuation.element);
      if (element === undefined) {
        // Ungrounded valuations are the grounding gate's business, not the
        // comparator's. Dropping them here keeps a `bad` run comparable rather
        // than letting invented elements inflate or deflate agreement.
        continue;
      }
      // Defensive: current alphabets exclude single-valued elements upstream,
      // so this never fires on real data. It costs a line and removes a way for
      // a constant to be mistaken for a distinction.
      if (element.values.length <= 1) {
        continue;
      }

      if (element.derivedFrom !== null) {
        pairs.set(element.derivedFrom, coarsen(valuation.value));
        continue;
      }
      // A base element that has a derived partner is coarsened too, so both
      // encodings land on the same pair rather than only one of them moving.
      const hasDerived = elements.some((e) => e.derivedFrom === element.id);
      pairs.set(element.id, hasDerived ? coarsen(valuation.value) : valuation.value);
    }

    if (pairs.size === 0) {
      continue;
    }
    const extension = [...pairs.entries()]
      .map(([element, value]) => ({ element, value }))
      .sort((a, b) => byteCompare(a.element, b.element) || byteCompare(a.value, b.value));
    out.push({ name: state.name, extension });
  }
  return out;
}

/** A stable string form, so two extensions can be compared as sets. */
export function extensionKey(state: CanonicalState): string {
  return state.extension.map((p) => `${p.element}=${p.value}`).join("|");
}
