import { byteCompare } from "@qarth/core";
import { z } from "zod";

/**
 * `transitions.json` — what each touched instance looked like before and after
 * one transaction.
 *
 * Element-level, not node-level. The technical specification's observed arm
 * diffs resource valuations before and after, and capture (stage 04) runs
 * upstream of states (stage 05). So a transition never names a state: which
 * states were entered or exited is a projection over `states.json`, computed at
 * diff time. There are no node ids to key on either — "no ratification in
 * v0.0.01".
 *
 * Still version 1 after `deltas` became `valuations`: no transitions artifact
 * had been written when the shape changed, so there was nothing a reader could
 * misparse.
 */

export const TRANSITIONS_ARTIFACT = "qarth.dev/transitions/1";

/**
 * One element on one instance, before and after.
 *
 * Every evaluable element anchored on the instance is present, unchanged ones
 * included. A state is a predicate over several elements, and deciding whether
 * an instance entered one needs the elements that did not move as much as the
 * one that did. `deltasOf` recovers what changed.
 */
export const valuationSchema = z.strictObject({
  element: z.string().min(1),
  /** Null when the row did not exist on that side of the transaction. */
  before: z.string().nullable(),
  after: z.string().nullable(),
});
export type ElementValuation = z.infer<typeof valuationSchema>;

export const writeSchema = z.strictObject({
  table: z.string().min(1),
  column: z.string().min(1),
  verb: z.enum(["insert", "update", "delete"]),
});
export type Write = z.infer<typeof writeSchema>;

export const outOfVocabularySchema = z.strictObject({
  element: z.string().min(1),
  raw: z.string().nullable(),
});
export type OutOfVocabulary = z.infer<typeof outOfVocabularySchema>;

/**
 * `direct` is not a value here, at the type. Attribution is always an interval
 * claim — a write between two markers is `bounded`, a write assigned by a
 * heuristic is `inferred` — and `@qarth/core` rules `inferred` out of any
 * headline number.
 */
export const attributionSchema = z.strictObject({
  testId: z.string().min(1),
  provenance: z.enum(["bounded", "inferred"]),
});
export type Attribution = z.infer<typeof attributionSchema>;

/** Only `body` writes count toward E3 (requirement R7). */
export const spanSchema = z.enum(["setup", "body", "teardown"]);
export type Span = z.infer<typeof spanSchema>;

export function compareValuations(a: ElementValuation, b: ElementValuation): number {
  return byteCompare(a.element, b.element);
}

export function compareWrites(a: Write, b: Write): number {
  return (
    byteCompare(a.table, b.table) || byteCompare(a.column, b.column) || byteCompare(a.verb, b.verb)
  );
}

export function compareOutOfVocabulary(a: OutOfVocabulary, b: OutOfVocabulary): number {
  return byteCompare(a.element, b.element) || byteCompare(a.raw ?? "", b.raw ?? "");
}

/** Strictly ascending: a repeated entry is as wrong as a misplaced one. */
function strictlySorted<T>(items: readonly T[], compare: (a: T, b: T) => number): boolean {
  for (let i = 1; i < items.length; i += 1) {
    const previous = items[i - 1];
    const current = items[i];
    if (previous !== undefined && current !== undefined && compare(previous, current) >= 0) {
      return false;
    }
  }
  return true;
}

export const transitionSchema = z
  .strictObject({
    txId: z.string().min(1),
    anchorTable: z.string().min(1),
    instanceKey: z.string().min(1),
    /** sort key: element, byte-wise. */
    valuations: z.array(valuationSchema),
    /** sort key: table, then column, then verb, byte-wise. */
    writes: z.array(writeSchema),
    /** sort key: element, then raw (null as empty), byte-wise. */
    outOfVocabulary: z.array(outOfVocabularySchema),
    attribution: attributionSchema,
    span: spanSchema,
  })
  .superRefine((transition, ctx) => {
    if (!strictlySorted(transition.valuations, compareValuations)) {
      ctx.addIssue({
        code: "custom",
        message: "valuations must be unique and sorted byte-wise by element",
      });
    }
    if (!strictlySorted(transition.writes, compareWrites)) {
      ctx.addIssue({
        code: "custom",
        message: "writes must be unique and sorted by table, column, verb",
      });
    }
    if (!strictlySorted(transition.outOfVocabulary, compareOutOfVocabulary)) {
      ctx.addIssue({
        code: "custom",
        message: "outOfVocabulary must be unique and sorted by element, raw",
      });
    }
  });
export type Transition = z.infer<typeof transitionSchema>;

export const transitionsBodySchema = z.strictObject({
  /**
   * sort key: commit order, then anchorTable and instanceKey byte-wise within
   * one txId. Commit order is meaning, so it is never re-sorted away.
   */
  transitions: z.array(transitionSchema),
});
export type TransitionsBody = z.infer<typeof transitionsBodySchema>;

/** What `derive.ts` produces before a runner marker says which test it belongs to. */
export type DerivedTransition = Omit<Transition, "attribution" | "span">;

/** The elements whose value moved. Everything a state projection does not need. */
export function deltasOf(transition: {
  readonly valuations: readonly ElementValuation[];
}): ElementValuation[] {
  return transition.valuations.filter((valuation) => valuation.before !== valuation.after);
}

export function withAttribution(
  derived: readonly DerivedTransition[],
  attribution: Attribution,
  span: Span,
): Transition[] {
  return derived.map((transition) => ({ ...transition, attribution, span }));
}
