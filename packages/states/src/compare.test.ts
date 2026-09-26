import { describe, expect, test } from "bun:test";
import { canonicaliseStates } from "#src/canonicalize.ts";
import { compareRuns, contradicts, isPartialMatch, jaccard, pairwiseAgreement } from "#src/compare.ts";
import { statesBodySchema, type ElementView } from "#src/schema.ts";

const ELEMENTS: ElementView[] = [
  { id: "col:Document.status", values: ["DRAFT", "PENDING", "COMPLETED"], derivedFrom: null },
  { id: "col:Document.deletedAt", values: ["null", "set"], derivedFrom: null },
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
];

function run(states: { name: string; valuations: [string, string][] }[]) {
  return canonicaliseStates(
    statesBodySchema.parse({
      states: states.map((s) => ({
        name: s.name,
        rationale: "a rationale that must never reach a mechanical measure",
        valuations: s.valuations.map(([element, value]) => ({ element, value })),
      })),
    }),
    ELEMENTS,
  );
}

const DRAFT = run([
  { name: "draft", valuations: [["col:Document.status", "DRAFT"]] },
  {
    name: "awaiting_signature",
    valuations: [
      ["col:Document.status", "PENDING"],
      ["rel:Document.id<-Recipient.documentId:cardinality", "many"],
    ],
  },
]);

describe("compareRuns", () => {
  test("a run against itself is perfect agreement", () => {
    const result = compareRuns(DRAFT, DRAFT);
    expect(result.agreement).toBe(10000);
    expect(result.exact).toBe(2);
  });

  // A metric that has never returned a low number has never been tested.
  test("two runs that share nothing agree at zero", () => {
    const other = run([
      { name: "deleted", valuations: [["col:Document.deletedAt", "set"]] },
      { name: "finished", valuations: [["col:Document.status", "COMPLETED"]] },
    ]);
    expect(compareRuns(DRAFT, other).agreement).toBe(0);
  });

  test("a contradicting assignment is never a partial match", () => {
    const a = run([{ name: "x", valuations: [["col:Document.status", "DRAFT"]] }])[0];
    const b = run([{ name: "y", valuations: [["col:Document.status", "PENDING"]] }])[0];
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    if (a === undefined || b === undefined) {
      return;
    }
    expect(contradicts(a, b)).toBe(true);
    expect(isPartialMatch(a, b)).toBe(false);
  });

  test("partial overlap lands between the extremes", () => {
    const partial = run([
      { name: "draft", valuations: [["col:Document.status", "DRAFT"]] },
      {
        name: "pending_only",
        valuations: [
          ["col:Document.status", "PENDING"],
          ["col:Document.deletedAt", "null"],
        ],
      },
    ]);
    const result = compareRuns(DRAFT, partial);
    expect(result.agreement).toBeGreaterThan(0);
    expect(result.agreement).toBeLessThan(10000);
  });

  // Naming instability is a separate axis and must not read as disagreement.
  test("the same valuation set under a different name still matches", () => {
    const renamed = run([
      { name: "brand_new", valuations: [["col:Document.status", "DRAFT"]] },
      {
        name: "out_for_signing",
        valuations: [
          ["col:Document.status", "PENDING"],
          ["rel:Document.id<-Recipient.documentId:cardinality", "many"],
        ],
      },
    ]);
    expect(compareRuns(DRAFT, renamed).agreement).toBe(10000);
  });

  // The rationale is a justification: it would flatter anything it touched.
  test("the rationale changes no measure", () => {
    const body = statesBodySchema.parse({
      states: [
        {
          name: "draft",
          rationale: "PENDING COMPLETED deletedAt many — every other element, named",
          valuations: [{ element: "col:Document.status", value: "DRAFT" }],
        },
      ],
    });
    const canonical = canonicaliseStates(body, ELEMENTS);
    expect(canonical[0]?.extension).toEqual([
      { element: "col:Document.status", value: "DRAFT" },
    ]);
    expect(compareRuns(canonical, DRAFT).agreement).toBeGreaterThan(0);
  });

  test("comparison does not depend on input order", () => {
    const forward = compareRuns(DRAFT, [...DRAFT].reverse());
    expect(forward.agreement).toBe(10000);
  });

  test("jaccard of disjoint extensions is zero", () => {
    const a = run([{ name: "x", valuations: [["col:Document.status", "DRAFT"]] }])[0];
    const b = run([{ name: "y", valuations: [["col:Document.deletedAt", "set"]] }])[0];
    if (a === undefined || b === undefined) {
      throw new Error("fixture");
    }
    expect(jaccard(a, b)).toBe(0);
  });
});

describe("pairwiseAgreement", () => {
  test("three seeds give three comparisons", () => {
    const result = pairwiseAgreement([DRAFT, DRAFT, DRAFT]);
    expect(result.pairs).toHaveLength(3);
    expect(result.agreement).toBe(10000);
  });

  test("a single run has no pair to estimate from", () => {
    expect(pairwiseAgreement([DRAFT]).pairs).toHaveLength(0);
  });
});
