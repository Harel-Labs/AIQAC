import { describe, expect, test } from "bun:test";
import {
  deltasOf,
  transitionSchema,
  transitionsBodySchema,
  withAttribution,
  type DerivedTransition,
} from "#src/transitions.ts";

const DERIVED: DerivedTransition = {
  txId: "tx1",
  anchorTable: "Envelope",
  instanceKey: '[["id","e1"]]',
  valuations: [
    { element: "col:Envelope.status", before: "DRAFT", after: "PENDING" },
    { element: "rel:Envelope.id<-Recipient.envelopeId:cardinality", before: "one", after: "one" },
  ],
  writes: [{ table: "Envelope", column: "status", verb: "update" }],
  outOfVocabulary: [],
};

const BOUNDED = { testId: "sends a document for signing", provenance: "bounded" } as const;

describe("transitionSchema", () => {
  test("a bounded body-span transition round-trips", () => {
    const [transition] = withAttribution([DERIVED], BOUNDED, "body");
    if (transition === undefined) {
      throw new Error("fixture produced no transition");
    }
    expect(transitionSchema.parse(transition)).toEqual(transition);
  });

  // Attribution is read from an interval between two markers, never from an
  // instant — so `direct` must not even parse.
  test("direct attribution does not parse", () => {
    const [transition] = withAttribution([DERIVED], BOUNDED, "body");
    expect(() =>
      transitionSchema.parse({ ...transition, attribution: { testId: "t", provenance: "direct" } }),
    ).toThrow();
  });

  test("unsorted valuations do not parse", () => {
    const [transition] = withAttribution(
      [{ ...DERIVED, valuations: [...DERIVED.valuations].reverse() }],
      BOUNDED,
      "body",
    );
    expect(() => transitionSchema.parse(transition)).toThrow();
  });

  test("a repeated write does not parse", () => {
    const write = { table: "Envelope", column: "status", verb: "update" } as const;
    const [transition] = withAttribution([{ ...DERIVED, writes: [write, write] }], BOUNDED, "body");
    expect(() => transitionSchema.parse(transition)).toThrow();
  });

  test("an unknown field does not parse", () => {
    const [transition] = withAttribution([DERIVED], BOUNDED, "body");
    expect(() => transitionSchema.parse({ ...transition, node: "Draft document" })).toThrow();
  });
});

describe("deltasOf", () => {
  test("keeps only the elements whose value moved", () => {
    expect(deltasOf(DERIVED)).toEqual([
      { element: "col:Envelope.status", before: "DRAFT", after: "PENDING" },
    ]);
  });

  test("a row appearing is a delta on every element it carries", () => {
    expect(
      deltasOf({ valuations: [{ element: "col:Envelope.status", before: null, after: "DRAFT" }] }),
    ).toHaveLength(1);
  });
});

describe("transitionsBodySchema", () => {
  test("wraps transitions", () => {
    const body = { transitions: withAttribution([DERIVED], BOUNDED, "setup") };
    expect(transitionsBodySchema.parse(body)).toEqual(body);
  });
});
