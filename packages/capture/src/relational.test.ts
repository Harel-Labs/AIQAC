import { describe, expect, test } from "bun:test";
import {
  BaselineMismatchError,
  cardinalityOf,
  existenceOf,
  RelationalCounts,
} from "#src/relational.ts";
import { IncompleteImageError, MissingBeforeImageError, type RowChange } from "#src/row.ts";
import type { RelationalSpec } from "#src/vocabulary.ts";

const CARDINALITY: RelationalSpec = {
  kind: "relational",
  id: "rel:Envelope.id<-Recipient.envelopeId:cardinality",
  subkind: "fk_cardinality",
  parentTable: "Envelope",
  parentColumn: "id",
  childTable: "Recipient",
  childColumn: "envelopeId",
  derivedFrom: null,
  values: ["zero", "one", "many"],
};
const EXISTENCE: RelationalSpec = {
  ...CARDINALITY,
  id: "rel:Envelope.id<-Recipient.envelopeId:existence",
  subkind: "fk_existence",
  derivedFrom: CARDINALITY.id,
  values: ["not_exists", "exists"],
};
const RELATIONS = [CARDINALITY, EXISTENCE];

function withOneRecipient(): RelationalCounts {
  return new RelationalCounts([
    { childTable: "Recipient", childColumn: "envelopeId", parentValue: "e1", count: 1 },
  ]);
}

function recipient(
  op: RowChange["op"],
  before: RowChange["before"],
  after: RowChange["after"],
): RowChange {
  return { txId: "tx1", table: "Recipient", op, before, after };
}

describe("cardinalityOf / existenceOf", () => {
  test("zero, one, many — and existence is non-zero", () => {
    expect([0, 1, 2, 7].map(cardinalityOf)).toEqual(["zero", "one", "many", "many"]);
    expect([0, 1, 3].map(existenceOf)).toEqual(["not_exists", "exists", "exists"]);
  });
});

describe("RelationalCounts", () => {
  test("a second recipient moves its envelope from one to many", () => {
    const counts = withOneRecipient();
    const moves = counts.apply(
      recipient("insert", null, { id: "r2", envelopeId: "e1" }),
      RELATIONS,
    );
    expect(moves).toEqual([{ spec: CARDINALITY, parentValue: "e1", before: 1, after: 2 }]);
    expect(counts.count("Recipient", "envelopeId", "e1")).toBe(2);
  });

  test("a delete moves it back", () => {
    const counts = withOneRecipient();
    const moves = counts.apply(
      recipient("delete", { id: "r1", envelopeId: "e1" }, null),
      RELATIONS,
    );
    expect(moves).toEqual([{ spec: CARDINALITY, parentValue: "e1", before: 1, after: 0 }]);
  });

  // Needs the old tuple: without it, the envelope losing a recipient is invisible.
  test("re-parenting moves both envelopes", () => {
    const counts = withOneRecipient();
    const moves = counts.apply(
      recipient("update", { id: "r1", envelopeId: "e1" }, { id: "r1", envelopeId: "e2" }),
      RELATIONS,
    );
    expect(moves).toEqual([
      { spec: CARDINALITY, parentValue: "e1", before: 1, after: 0 },
      { spec: CARDINALITY, parentValue: "e2", before: 0, after: 1 },
    ]);
  });

  test("an update that leaves the foreign key alone moves nothing", () => {
    const moves = withOneRecipient().apply(
      recipient(
        "update",
        { id: "r1", envelopeId: "e1", email: "a" },
        { id: "r1", envelopeId: "e1", email: "b" },
      ),
      RELATIONS,
    );
    expect(moves).toEqual([]);
  });

  test("a change to an unrelated table moves nothing", () => {
    const change: RowChange = {
      txId: "tx1",
      table: "Field",
      op: "insert",
      before: null,
      after: { id: "f1" },
    };
    expect(withOneRecipient().apply(change, RELATIONS)).toEqual([]);
  });

  test("an update without a before-image throws", () => {
    expect(() =>
      withOneRecipient().apply(
        recipient("update", null, { id: "r1", envelopeId: "e2" }),
        RELATIONS,
      ),
    ).toThrow(MissingBeforeImageError);
  });

  // What a default-replica-identity DELETE actually decodes to: the key only.
  test("a delete carrying only its key throws rather than decrementing nothing", () => {
    expect(() =>
      withOneRecipient().apply(recipient("delete", { id: "r1" }, null), RELATIONS),
    ).toThrow(IncompleteImageError);
  });

  test("a count below zero indicts the baseline instead of clamping", () => {
    const counts = new RelationalCounts();
    expect(() =>
      counts.apply(recipient("delete", { id: "r1", envelopeId: "e1" }, null), RELATIONS),
    ).toThrow(BaselineMismatchError);
  });
});
