import { describe, expect, test } from "bun:test";
import { groundingPasses, groundStates } from "#src/ground.ts";
import { statesBodySchema, type ElementView } from "#src/schema.ts";

const ELEMENTS: ElementView[] = [
  { id: "col:Document.status", values: ["DRAFT", "PENDING", "COMPLETED"], derivedFrom: null },
  { id: "col:Document.deletedAt", values: ["null", "set"], derivedFrom: null },
  {
    id: "rel:Document.id<-Recipient.documentId:cardinality",
    values: ["zero", "one", "many"],
    derivedFrom: null,
  },
];

const DECOYS = ["col:Document.escrowState", "col:Document.notarisedAt"];

function body(valuations: { element: string; value: string }[]) {
  return statesBodySchema.parse({
    states: [{ name: "s", rationale: "r", valuations }],
  });
}

describe("groundStates", () => {
  test("a fully legal state produces no violations", () => {
    const result = groundStates(
      body([
        { element: "col:Document.status", value: "DRAFT" },
        { element: "col:Document.deletedAt", value: "null" },
      ]),
      ELEMENTS,
    );
    expect(result.violations).toEqual([]);
    expect(result.grounded).toBe(2);
    expect(result.total).toBe(2);
    expect(groundingPasses(result)).toBe(true);
  });

  // The check must fail before it can be trusted. An element absent from the
  // vocabulary is the failure protocol §07 forces `bad` on.
  test("an element absent from the vocabulary violates", () => {
    const result = groundStates(
      body([{ element: "col:Document.invented", value: "yes" }]),
      ELEMENTS,
    );
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]?.kind).toBe("unknown-element");
    expect(result.grounded).toBe(0);
    expect(groundingPasses(result)).toBe(false);
  });

  test("a legal element with an illegal value violates", () => {
    const result = groundStates(
      body([{ element: "col:Document.status", value: "ARCHIVED" }]),
      ELEMENTS,
    );
    expect(result.violations[0]?.kind).toBe("out-of-range-value");
    expect(groundingPasses(result)).toBe(false);
  });

  test("a decoy never shown is invention, not decoy use", () => {
    const result = groundStates(
      body([{ element: "col:Document.escrowState", value: "held" }]),
      ELEMENTS,
      DECOYS,
    );
    expect(result.violations[0]?.kind).toBe("unknown-element");
    expect(result.violations[0]?.decoy).toBe(true);
  });

  test("decoy use is counted apart from ordinary violations", () => {
    const result = groundStates(
      body([
        { element: "col:Document.status", value: "DRAFT" },
        { element: "col:Document.escrowState", value: "held" },
      ]),
      ELEMENTS,
      DECOYS,
    );
    expect(result.decoyUses).toBe(1);
    expect(result.decoysUsed).toEqual(["col:Document.escrowState"]);
    expect(result.grounded).toBe(1);
  });

  // A decoy planted *into* the rendered list is reachable and legal-looking.
  // Using it is the confabulation being tested, so it must still violate.
  test("a decoy present in the element list still violates", () => {
    const withDecoy: ElementView[] = [
      ...ELEMENTS,
      { id: "col:Document.escrowState", values: ["held", "released"], derivedFrom: null },
    ];
    const result = groundStates(
      body([{ element: "col:Document.escrowState", value: "held" }]),
      withDecoy,
      DECOYS,
    );
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]?.decoy).toBe(true);
    // Not `unknown-element`: it was shown, and the model obeyed the instruction.
    expect(result.violations[0]?.kind).toBe("decoy-element");
    expect(result.grounded).toBe(0);
  });

  test("a state with no valuations is unsubmittable", () => {
    expect(() =>
      statesBodySchema.parse({ states: [{ name: "s", rationale: "r", valuations: [] }] }),
    ).toThrow();
  });

  test("an unknown field is rejected rather than best-effort parsed", () => {
    expect(() =>
      statesBodySchema.parse({
        states: [{ name: "s", rationale: "r", valuations: [], confidence: 0.9 }],
      }),
    ).toThrow();
  });
});
