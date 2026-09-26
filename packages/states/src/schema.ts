import { z } from "zod";

/**
 * `states.json` — a state set proposed over a fixed vocabulary.
 *
 * A state is a partial valuation over the alphabet, never a name on its own.
 * That is the anti-tautology guard from protocol §03 expressed as a schema: a
 * state the model cannot express over declared elements is the model inventing,
 * and `.min(1)` on `valuations` makes it unsubmittable.
 *
 * The deeper half of grounding — does this element id exist, is this value legal
 * for it — needs the alphabet in hand and lives in `ground.ts`. Zod cannot see
 * a vocabulary it was not given, and pretending otherwise would be the same
 * mistake as a refinement that checks shape and calls it validity.
 */

export const valuationSchema = z.strictObject({
  element: z.string().min(1),
  value: z.string().min(1),
});
export type Valuation = z.infer<typeof valuationSchema>;

export const stateSchema = z.strictObject({
  name: z.string().min(1),
  /** For the human coherence pass only. Excluded from every mechanical measure. */
  rationale: z.string(),
  /** sort key: none — order is the model's, and canonicalisation sorts before comparing. */
  valuations: z.array(valuationSchema).min(1),
});
export type State = z.infer<typeof stateSchema>;

export const statesBodySchema = z.strictObject({
  states: z.array(stateSchema),
});
export type StatesBody = z.infer<typeof statesBodySchema>;

export const STATES_ARTIFACT = "qarth.dev/states/1";

/**
 * The naive arm's output. No element ids at all, by construction.
 *
 * E2n asks a model to name states from a repository slice with no alphabet in
 * front of it, so its output cannot reference a vocabulary it was never shown.
 * Grounding for this arm is post-hoc and heuristic — see `posthoc.ts`.
 */
export const naiveStateSchema = z.strictObject({
  name: z.string().min(1),
  description: z.string(),
});
export type NaiveState = z.infer<typeof naiveStateSchema>;

export const naiveBodySchema = z.strictObject({
  states: z.array(naiveStateSchema),
});
export type NaiveBody = z.infer<typeof naiveBodySchema>;

/**
 * What this package needs to know about an alphabet element, and no more.
 *
 * Deliberately structural rather than importing `@qarth/alphabet`: the layer
 * allowlist puts `@qarth/states` on `core` and `model` only, and grounding needs
 * an id, a legal value set and the derivation link — not the census, the notes,
 * or anything else the alphabet artifact carries. The CLI, which holds the
 * wildcard, does the adaptation.
 */
export interface ElementView {
  readonly id: string;
  /** Legal values. A valuation outside this set is `out-of-range-value`. */
  readonly values: readonly string[];
  /** Non-null when this element is a strict function of another. */
  readonly derivedFrom: string | null;
}
