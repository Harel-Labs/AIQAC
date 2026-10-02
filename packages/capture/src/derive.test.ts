import { describe, expect, test } from "bun:test";
import { deriveTransitions, MixedTransactionError } from "#src/derive.ts";
import { InstanceMirror, UnseededInstanceError } from "#src/mirror.ts";
import { RelationalCounts } from "#src/relational.ts";
import { MissingBeforeImageError, type RowChange } from "#src/row.ts";
import { deltasOf } from "#src/transitions.ts";
import { MissingPrimaryKeyError, type Vocabulary } from "#src/vocabulary.ts";

const STATUS = "col:Envelope.status";
const CARDINALITY = "rel:Envelope.id<-Recipient.envelopeId:cardinality";
const EXISTENCE = "rel:Envelope.id<-Recipient.envelopeId:existence";

const RELATIONS: Vocabulary["elements"] = [
  {
    kind: "relational",
    id: CARDINALITY,
    subkind: "fk_cardinality",
    parentTable: "Envelope",
    parentColumn: "id",
    childTable: "Recipient",
    childColumn: "envelopeId",
    derivedFrom: null,
    values: ["zero", "one", "many"],
  },
  {
    kind: "relational",
    id: EXISTENCE,
    subkind: "fk_existence",
    parentTable: "Envelope",
    parentColumn: "id",
    childTable: "Recipient",
    childColumn: "envelopeId",
    derivedFrom: CARDINALITY,
    values: ["not_exists", "exists"],
  },
];

const PRIMARY_KEYS = new Map([
  ["Envelope", ["id"]],
  ["Recipient", ["id"]],
]);

const VOCABULARY: Vocabulary = {
  elements: [
    {
      kind: "columnar",
      id: STATUS,
      subkind: "enum",
      table: "Envelope",
      column: "status",
      values: ["DRAFT", "PENDING", "COMPLETED"],
    },
    {
      kind: "columnar",
      id: "col:Recipient.signingStatus",
      subkind: "enum",
      table: "Recipient",
      column: "signingStatus",
      values: ["NOT_SIGNED", "SIGNED", "REJECTED"],
    },
    ...RELATIONS,
  ],
  primaryKeys: PRIMARY_KEYS,
};

const E1 = JSON.stringify([["id", "e1"]]);

function addRecipient(id: string, txId = "tx1"): RowChange {
  return {
    txId,
    table: "Recipient",
    op: "insert",
    before: null,
    after: { id, envelopeId: "e1", signingStatus: "NOT_SIGNED" },
  };
}

function envelopeStatus(from: string, to: string, txId = "tx1"): RowChange {
  return {
    txId,
    table: "Envelope",
    op: "update",
    before: { id: "e1", status: from },
    after: { id: "e1", status: to },
  };
}

function oneRecipient(): RelationalCounts {
  return new RelationalCounts([
    { childTable: "Recipient", childColumn: "envelopeId", parentValue: "e1", count: 1 },
  ]);
}

function mirrorWith(status: string): InstanceMirror {
  return new InstanceMirror(VOCABULARY, [{ table: "Envelope", row: { id: "e1", status } }]);
}

describe("deriveTransitions", () => {
  // The planted regression, now with the parent's own columns. A state like
  // "PENDING with a recipient" needs status, which the stream never carried.
  test("a child insert yields the parent's full valuation, its own columns from the mirror", () => {
    const [envelope, recipient] = deriveTransitions(
      [addRecipient("r1")],
      VOCABULARY,
      new RelationalCounts(),
      mirrorWith("PENDING"),
    );
    expect(envelope?.anchorTable).toBe("Envelope");
    expect(envelope?.instanceKey).toBe(E1);
    expect(envelope?.valuations).toEqual([
      { element: STATUS, before: "PENDING", after: "PENDING" },
      { element: CARDINALITY, before: "zero", after: "one" },
      { element: EXISTENCE, before: "not_exists", after: "exists" },
    ]);
    expect(envelope?.writes).toEqual([]);
    expect(recipient?.anchorTable).toBe("Recipient");
  });

  test("a parent the mirror never saw throws rather than reading as an empty row", () => {
    expect(() =>
      deriveTransitions(
        [addRecipient("r1")],
        VOCABULARY,
        new RelationalCounts(),
        new InstanceMirror(VOCABULARY),
      ),
    ).toThrow(UnseededInstanceError);
  });

  test("a parent table with no row-scoped elements needs no mirror entry", () => {
    const relationalOnly: Vocabulary = { elements: RELATIONS, primaryKeys: PRIMARY_KEYS };
    const [envelope] = deriveTransitions(
      [addRecipient("r1")],
      relationalOnly,
      new RelationalCounts(),
      new InstanceMirror(relationalOnly),
    );
    expect(envelope?.valuations.map((v) => v.element)).toEqual([CARDINALITY, EXISTENCE]);
  });

  test("a parent update and a child insert in one transaction land in one transition", () => {
    const transitions = deriveTransitions(
      [envelopeStatus("DRAFT", "PENDING"), addRecipient("r2")],
      VOCABULARY,
      oneRecipient(),
      mirrorWith("DRAFT"),
    );
    const envelopes = transitions.filter((t) => t.anchorTable === "Envelope");
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0]?.valuations).toEqual([
      { element: STATUS, before: "DRAFT", after: "PENDING" },
      { element: CARDINALITY, before: "one", after: "many" },
      { element: EXISTENCE, before: "exists", after: "exists" },
    ]);
    expect(envelopes[0]?.writes).toEqual([{ table: "Envelope", column: "status", verb: "update" }]);
  });

  test("a written row carries its unchanged anchored elements, and deltasOf keeps only what moved", () => {
    const [envelope] = deriveTransitions(
      [envelopeStatus("DRAFT", "PENDING")],
      VOCABULARY,
      oneRecipient(),
      mirrorWith("DRAFT"),
    );
    expect(envelope?.valuations.map((v) => v.element)).toEqual([STATUS, CARDINALITY, EXISTENCE]);
    expect(envelope === undefined ? [] : deltasOf(envelope)).toEqual([
      { element: STATUS, before: "DRAFT", after: "PENDING" },
    ]);
  });

  test("an inserted row has no before-side value", () => {
    const recipient = deriveTransitions(
      [addRecipient("r1")],
      VOCABULARY,
      new RelationalCounts(),
      mirrorWith("DRAFT"),
    ).find((t) => t.anchorTable === "Recipient");
    expect(recipient?.valuations).toEqual([
      { element: "col:Recipient.signingStatus", before: null, after: "NOT_SIGNED" },
    ]);
    expect(recipient?.writes.map((w) => w.column)).toEqual(["envelopeId", "id", "signingStatus"]);
  });

  test("repeated changes to one row fold to first before and last after", () => {
    const [envelope] = deriveTransitions(
      [envelopeStatus("DRAFT", "PENDING"), envelopeStatus("PENDING", "COMPLETED")],
      VOCABULARY,
      oneRecipient(),
      mirrorWith("DRAFT"),
    );
    expect(envelope === undefined ? [] : deltasOf(envelope)).toEqual([
      { element: STATUS, before: "DRAFT", after: "COMPLETED" },
    ]);
  });

  // E3's M−K bucket: it wrote, and no modelled valuation changed.
  test("a row returned to where it started keeps its writes and has no delta", () => {
    const [envelope] = deriveTransitions(
      [envelopeStatus("DRAFT", "PENDING"), envelopeStatus("PENDING", "DRAFT")],
      VOCABULARY,
      oneRecipient(),
      mirrorWith("DRAFT"),
    );
    expect(envelope === undefined ? ["missing"] : deltasOf(envelope)).toEqual([]);
    expect(envelope?.writes).toEqual([{ table: "Envelope", column: "status", verb: "update" }]);
  });

  test("the mirror follows the transactions it is fed", () => {
    const counts = oneRecipient();
    const mirror = mirrorWith("DRAFT");
    deriveTransitions([envelopeStatus("DRAFT", "PENDING", "tx1")], VOCABULARY, counts, mirror);
    const [envelope] = deriveTransitions([addRecipient("r2", "tx2")], VOCABULARY, counts, mirror);
    expect(envelope?.valuations[0]).toEqual({
      element: STATUS,
      before: "PENDING",
      after: "PENDING",
    });
  });

  test("a deleted row leaves the mirror", () => {
    const counts = new RelationalCounts();
    const mirror = mirrorWith("DRAFT");
    const removal: RowChange = {
      txId: "tx1",
      table: "Envelope",
      op: "delete",
      before: { id: "e1", status: "DRAFT" },
      after: null,
    };
    const [gone] = deriveTransitions([removal], VOCABULARY, counts, mirror);
    expect(gone?.valuations).toContainEqual({ element: STATUS, before: "DRAFT", after: null });
    expect(() =>
      deriveTransitions([addRecipient("r1", "tx2")], VOCABULARY, counts, mirror),
    ).toThrow(UnseededInstanceError);
  });

  test("a value outside the vocabulary is reported and left out of the valuations", () => {
    const [envelope] = deriveTransitions(
      [envelopeStatus("DRAFT", "ARCHIVED")],
      VOCABULARY,
      oneRecipient(),
      mirrorWith("DRAFT"),
    );
    expect(envelope?.outOfVocabulary).toEqual([{ element: STATUS, raw: "ARCHIVED" }]);
    expect(envelope?.valuations.map((v) => v.element)).toEqual([CARDINALITY, EXISTENCE]);
  });

  test("an update without a before-image throws", () => {
    const blind: RowChange = {
      txId: "tx1",
      table: "Envelope",
      op: "update",
      before: null,
      after: { id: "e1", status: "PENDING" },
    };
    expect(() =>
      deriveTransitions([blind], VOCABULARY, oneRecipient(), mirrorWith("DRAFT")),
    ).toThrow(MissingBeforeImageError);
  });

  test("changes from two transactions are refused", () => {
    expect(() =>
      deriveTransitions(
        [envelopeStatus("DRAFT", "PENDING", "tx1"), addRecipient("r2", "tx2")],
        VOCABULARY,
        oneRecipient(),
        mirrorWith("DRAFT"),
      ),
    ).toThrow(MixedTransactionError);
  });

  test("a table with no known primary key is refused", () => {
    const unknown: RowChange = {
      txId: "tx1",
      table: "Signature",
      op: "insert",
      before: null,
      after: { id: "s1" },
    };
    expect(() =>
      deriveTransitions([unknown], VOCABULARY, oneRecipient(), mirrorWith("DRAFT")),
    ).toThrow(MissingPrimaryKeyError);
  });

  test("no changes, no transitions", () => {
    expect(deriveTransitions([], VOCABULARY, oneRecipient(), mirrorWith("DRAFT"))).toEqual([]);
  });
});
