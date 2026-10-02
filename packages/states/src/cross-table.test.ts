import { describe, expect, test } from "bun:test";
import { groundStates } from "#src/ground.ts";
import { statesBodySchema, type ElementView } from "#src/schema.ts";

/** Real documenso vocabulary, restricted to what the seed-1 nodes below use. */
const CARDINALITY = "rel:Envelope.id<-Recipient.envelopeId:cardinality";
const SIGNATURE_CARDINALITY = "rel:Field.id<-Signature.fieldId:cardinality";

const ELEMENTS: ElementView[] = [
  {
    id: "col:Envelope.status",
    values: ["DRAFT", "PENDING", "COMPLETED", "REJECTED", "CANCELLED"],
    derivedFrom: null,
  },
  {
    id: "col:Envelope.source",
    values: ["DOCUMENT", "TEMPLATE", "TEMPLATE_DIRECT_LINK"],
    derivedFrom: null,
  },
  {
    id: "col:Recipient.signingStatus",
    values: ["NOT_SIGNED", "SIGNED", "REJECTED"],
    derivedFrom: null,
  },
  { id: "col:Recipient.notarisedById", values: ["absent", "present"], derivedFrom: null },
  { id: "col:TemplateDirectLink.enabled", values: ["false", "true"], derivedFrom: null },
  {
    id: "col:BackgroundJob.status",
    values: ["PENDING", "PROCESSING", "COMPLETED", "FAILED"],
    derivedFrom: null,
  },
  {
    id: "col:BackgroundJobTask.status",
    values: ["PENDING", "COMPLETED", "FAILED"],
    derivedFrom: null,
  },
  { id: "col:Field.inserted", values: ["false", "true"], derivedFrom: null },
  { id: CARDINALITY, values: ["zero", "one", "many"], derivedFrom: null },
  {
    id: "rel:Envelope.id<-Recipient.envelopeId:existence",
    values: ["not_exists", "exists"],
    derivedFrom: CARDINALITY,
  },
  { id: SIGNATURE_CARDINALITY, values: ["zero", "one", "many"], derivedFrom: null },
  {
    id: "rel:Field.id<-Signature.fieldId:existence",
    values: ["not_exists", "exists"],
    derivedFrom: SIGNATURE_CARDINALITY,
  },
];

function states(nodes: { name: string; valuations: [string, string][] }[]) {
  return statesBodySchema.parse({
    states: nodes.map((n) => ({
      name: n.name,
      rationale: "",
      valuations: n.valuations.map(([element, value]) => ({ element, value })),
    })),
  });
}

/** Seed 1's five multi-table-looking nodes, verbatim, numbered as in the R1 plan. */
const SEED_1 = states([
  {
    name: "#5 Document rejected by a recipient",
    valuations: [
      ["col:Envelope.status", "REJECTED"],
      ["col:Recipient.signingStatus", "REJECTED"],
    ],
  },
  {
    name: "#10 Direct-link signing session open",
    valuations: [
      ["col:Envelope.source", "TEMPLATE_DIRECT_LINK"],
      ["col:TemplateDirectLink.enabled", "true"],
    ],
  },
  { name: "#17 Multi-party envelope", valuations: [[CARDINALITY, "many"]] },
  {
    name: "#19 Field carries a captured signature",
    valuations: [
      ["col:Field.inserted", "true"],
      ["rel:Field.id<-Signature.fieldId:existence", "exists"],
    ],
  },
  {
    name: "#24 Background job failed",
    valuations: [
      ["col:BackgroundJob.status", "FAILED"],
      ["col:BackgroundJobTask.status", "FAILED"],
    ],
  },
]);

function crossTable(result: ReturnType<typeof groundStates>): string[] {
  return result.violations.filter((v) => v.kind === "cross-table-state").map((v) => v.stateName);
}

describe("cross-table-state", () => {
  test("flags exactly seed 1's nodes 5, 10 and 24", () => {
    expect(crossTable(groundStates(SEED_1, ELEMENTS))).toEqual([
      "#5 Document rejected by a recipient",
      "#10 Direct-link signing session open",
      "#24 Background job failed",
    ]);
  });

  test("names the tables involved", () => {
    const five = groundStates(SEED_1, ELEMENTS).violations.find(
      (v) => v.kind === "cross-table-state",
    );
    expect(five?.element).toBe("Envelope|Recipient");
  });

  test("leaves per-valuation grounding counts alone", () => {
    const result = groundStates(SEED_1, ELEMENTS);
    expect(result.grounded).toBe(result.total);
  });

  // The fix the R1 draft proposed. A join names the relationship and still does
  // not say the REJECTED recipient is the one that exists, so it must still fail.
  test("adding a rel: join does not rescue a child-column valuation", () => {
    const joined = states([
      {
        name: "joined",
        valuations: [
          ["col:Envelope.status", "REJECTED"],
          ["rel:Envelope.id<-Recipient.envelopeId:existence", "exists"],
          ["col:Recipient.signingStatus", "REJECTED"],
        ],
      },
    ]);
    expect(crossTable(groundStates(joined, ELEMENTS))).toEqual(["joined"]);
  });

  test("a decoy's table is not counted twice", () => {
    const withDecoy = states([
      {
        name: "decoy",
        valuations: [
          ["col:Envelope.status", "COMPLETED"],
          ["col:Recipient.notarisedById", "present"],
        ],
      },
    ]);
    const result = groundStates(withDecoy, ELEMENTS, ["col:Recipient.notarisedById"]);
    expect(result.violations.map((v) => v.kind)).toEqual(["decoy-element"]);
  });
});
