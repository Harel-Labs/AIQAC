import { describe, expect, test } from "bun:test";
import { canonicaliseStates, extensionKey, type CanonicalState } from "#src/canonicalize.ts";
import { statesBodySchema, type ElementView } from "#src/schema.ts";

const ELEMENTS: ElementView[] = [
  {
    id: "rel:Document.id<-Recipient.documentId:cardinality",
    values: ["zero", "one", "many"],
    derivedFrom: null,
  },
  {
    id: "rel:Document.id<-Recipient.documentId:existence",
    values: ["exists", "not_exists"],
    derivedFrom: "rel:Document.id<-Recipient.documentId:cardinality",
  },
  { id: "col:Document.status", values: ["DRAFT", "PENDING"], derivedFrom: null },
  { id: "col:Document.kind", values: ["ONLY"], derivedFrom: null },
];

function canonical(valuations: [string, string][]) {
  return canonicaliseStates(
    statesBodySchema.parse({
      states: [
        {
          name: "s",
          rationale: "",
          valuations: valuations.map(([element, value]) => ({ element, value })),
        },
      ],
    }),
    ELEMENTS,
  );
}

/** `!` is banned repo-wide; a fixture that produced nothing is a broken fixture. */
function first(states: readonly CanonicalState[]): CanonicalState {
  const state = states[0];
  if (state === undefined) {
    throw new Error("fixture produced no state");
  }
  return state;
}

describe("canonicaliseStates", () => {
  // 63 of documenso's 228 elements are strict functions of another 63. A run
  // encoding a state as `existence=exists` and one encoding it as
  // `cardinality=many` are agreeing, and a comparator blind to that measures the
  // schema's encoding freedom rather than the selector.
  test("a derived element folds onto its base", () => {
    const viaDerived = canonical([["rel:Document.id<-Recipient.documentId:existence", "exists"]]);
    const viaBase = canonical([["rel:Document.id<-Recipient.documentId:cardinality", "many"]]);
    expect(extensionKey(first(viaDerived))).toBe(extensionKey(first(viaBase)));
  });

  test("the two zero encodings meet", () => {
    const notExists = canonical([
      ["rel:Document.id<-Recipient.documentId:existence", "not_exists"],
    ]);
    const zero = canonical([["rel:Document.id<-Recipient.documentId:cardinality", "zero"]]);
    expect(extensionKey(first(notExists))).toBe(extensionKey(first(zero)));
  });

  test("zero and nonzero stay apart after coarsening", () => {
    const zero = canonical([["rel:Document.id<-Recipient.documentId:cardinality", "zero"]]);
    const many = canonical([["rel:Document.id<-Recipient.documentId:cardinality", "many"]]);
    expect(extensionKey(first(zero))).not.toBe(extensionKey(first(many)));
  });

  // A constant carries no distinction; keeping it would let two runs agree on
  // something neither of them chose.
  test("a single-valued element is dropped", () => {
    expect(canonical([["col:Document.kind", "ONLY"]])).toEqual([]);
  });

  test("an ungrounded valuation is dropped, not carried", () => {
    const out = canonical([
      ["col:Document.status", "DRAFT"],
      ["col:Document.invented", "yes"],
    ]);
    expect(out[0]?.extension).toEqual([{ element: "col:Document.status", value: "DRAFT" }]);
  });

  // An empty extension matching another empty extension would inflate agreement.
  test("a state left empty by canonicalisation is dropped entirely", () => {
    expect(canonical([["col:Document.invented", "yes"]])).toEqual([]);
  });

  test("extensions sort byte-wise so set equality is order-free", () => {
    const forward = canonical([
      ["col:Document.status", "DRAFT"],
      ["rel:Document.id<-Recipient.documentId:cardinality", "many"],
    ]);
    const backward = canonical([
      ["rel:Document.id<-Recipient.documentId:cardinality", "many"],
      ["col:Document.status", "DRAFT"],
    ]);
    expect(extensionKey(first(forward))).toBe(extensionKey(first(backward)));
  });
});
