import { describe, expect, test } from "bun:test";
import { deriveTransitions, MixedTransactionError } from "#src/derive.ts";
import { RelationalCounts } from "#src/relational.ts";
import { MissingBeforeImageError, type RowChange } from "#src/row.ts";
import { MissingPrimaryKeyError, type Vocabulary } from "#src/vocabulary.ts";

const CARDINALITY = "rel:Envelope.id<-Recipient.envelopeId:cardinality";
const EXISTENCE = "rel:Envelope.id<-Recipient.envelopeId:existence";

const VOCABULARY: Vocabulary = {
  elements: [
    {
      kind: "columnar",
      id: "col:Envelope.status",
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
  ],
  primaryKeys: new Map([
    ["Envelope", ["id"]],
    ["Recipient", ["id"]],
  ]),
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
  return { txId, table: "Envelope", op: "update", before: { id: "e1", status: from }, after: { id: "e1", status: to } };
}

function oneRecipient(): RelationalCounts {
  return new RelationalCounts([{ childTable: "Recipient", childColumn: "envelopeId", parentValue: "e1", count: 1 }]);
}

describe("deriveTransitions", () => {
  // The planted regression. The R1 draft's loop re-evaluated only the table a
  // write touched, so this delta on an Envelope nobody wrote was invisible.
  test("a child insert changes its parent even though the parent was never written", () => {
    const [envelope, recipient] = deriveTransitions([addRecipient("r1")], VOCABULARY, new RelationalCounts());
    expect(envelope?.anchorTable).toBe("Envelope");
    expect(envelope?.instanceKey).toBe(E1);
    expect(envelope?.deltas).toEqual([
      { element: CARDINALITY, before: "zero", after: "one" },
      { element: EXISTENCE, before: "not_exists", after: "exists" },
    ]);
    expect(envelope?.writes).toEqual([]);
    expect(recipient?.anchorTable).toBe("Recipient");
  });

  test("a parent update and a child insert in one transaction land in one parent transition", () => {
    const transitions = deriveTransitions(
      [envelopeStatus("DRAFT", "PENDING"), addRecipient("r2")],
      VOCABULARY,
      oneRecipient(),
    );
    const envelope = transitions.find((t) => t.anchorTable === "Envelope");
    expect(transitions.filter((t) => t.anchorTable === "Envelope")).toHaveLength(1);
    expect(envelope?.txId).toBe("tx1");
    // Existence stays `exists` across one→many, so it produces no delta.
    expect(envelope?.deltas).toEqual([
      { element: "col:Envelope.status", before: "DRAFT", after: "PENDING" },
      { element: CARDINALITY, before: "one", after: "many" },
    ]);
    expect(envelope?.writes).toEqual([{ table: "Envelope", column: "status", verb: "update" }]);
  });

  test("an inserted row has no before-side value", () => {
    const recipient = deriveTransitions([addRecipient("r1")], VOCABULARY, new RelationalCounts()).find(
      (t) => t.anchorTable === "Recipient",
    );
    expect(recipient?.deltas).toEqual([{ element: "col:Recipient.signingStatus", before: null, after: "NOT_SIGNED" }]);
    expect(recipient?.writes.map((w) => w.column)).toEqual(["envelopeId", "id", "signingStatus"]);
  });

  test("repeated changes to one row fold to first before and last after", () => {
    const [envelope] = deriveTransitions(
      [envelopeStatus("DRAFT", "PENDING"), envelopeStatus("PENDING", "COMPLETED")],
      VOCABULARY,
      oneRecipient(),
    );
    expect(envelope?.deltas).toEqual([{ element: "col:Envelope.status", before: "DRAFT", after: "COMPLETED" }]);
  });

  // E3's M−K bucket: it wrote, and no modelled valuation changed.
  test("a row returned to where it started keeps its writes and has no delta", () => {
    const [envelope] = deriveTransitions(
      [envelopeStatus("DRAFT", "PENDING"), envelopeStatus("PENDING", "DRAFT")],
      VOCABULARY,
      oneRecipient(),
    );
    expect(envelope?.deltas).toEqual([]);
    expect(envelope?.writes).toEqual([{ table: "Envelope", column: "status", verb: "update" }]);
  });

  test("a value outside the vocabulary is reported, and produces no delta", () => {
    const [envelope] = deriveTransitions([envelopeStatus("DRAFT", "ARCHIVED")], VOCABULARY, oneRecipient());
    expect(envelope?.outOfVocabulary).toEqual([{ element: "col:Envelope.status", raw: "ARCHIVED" }]);
    expect(envelope?.deltas).toEqual([]);
  });

  test("an update without a before-image throws", () => {
    const blind: RowChange = { txId: "tx1", table: "Envelope", op: "update", before: null, after: { id: "e1", status: "PENDING" } };
    expect(() => deriveTransitions([blind], VOCABULARY, oneRecipient())).toThrow(MissingBeforeImageError);
  });

  test("changes from two transactions are refused", () => {
    expect(() =>
      deriveTransitions([envelopeStatus("DRAFT", "PENDING", "tx1"), addRecipient("r2", "tx2")], VOCABULARY, oneRecipient()),
    ).toThrow(MixedTransactionError);
  });

  test("a table with no known primary key is refused", () => {
    const unknown: RowChange = { txId: "tx1", table: "Signature", op: "insert", before: null, after: { id: "s1" } };
    expect(() => deriveTransitions([unknown], VOCABULARY, oneRecipient())).toThrow(MissingPrimaryKeyError);
  });

  test("no changes, no transitions", () => {
    expect(deriveTransitions([], VOCABULARY, oneRecipient())).toEqual([]);
  });
});
