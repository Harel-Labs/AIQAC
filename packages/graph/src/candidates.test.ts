import { describe, expect, test } from "bun:test";
import type { CaptureElement } from "@qarth/capture";
import { compareCandidates, enumerateCandidates } from "#src/candidates.ts";

const STATUS: CaptureElement = {
  kind: "columnar",
  id: "col:Envelope.status",
  subkind: "enum",
  table: "Envelope",
  column: "status",
  values: ["DRAFT", "PENDING", "COMPLETED", "REJECTED", "CANCELLED"],
};
const AMOUNT: CaptureElement = {
  kind: "columnar",
  id: "col:Invoice.amount",
  subkind: "numeric",
  table: "Invoice",
  column: "amount",
  values: ["below", "at", "above"],
};
const ARC: CaptureElement = {
  kind: "invariant",
  id: "inv:Field.Field_templateId_documentId_check",
  subkind: "check_xor",
  table: "Field",
  columns: ["documentId", "templateId"],
  expression:
    '("templateId" IS NULL AND "documentId" IS NOT NULL) OR ("templateId" IS NOT NULL AND "documentId" IS NULL)',
  values: ["holds", "violated", "unknown"],
};
const CARDINALITY: CaptureElement = {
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

describe("enumerateCandidates", () => {
  test("a five-value enum yields 20 value changes and 10 appear/disappear candidates", () => {
    expect(enumerateCandidates([STATUS])).toHaveLength(30);
  });

  test("a relational element yields its count changes and its row appearing and disappearing", () => {
    const candidates = enumerateCandidates([CARDINALITY]);
    expect(candidates).toHaveLength(12);
    expect(candidates).toContainEqual({ element: CARDINALITY.id, before: "zero", after: "one" });
    expect(candidates).toContainEqual({ element: CARDINALITY.id, before: null, after: "zero" });
  });

  // Postgres refuses a write that changes a committed row's CHECK outcome.
  test("an invariant only appears and disappears with its row", () => {
    const candidates = enumerateCandidates([ARC]);
    expect(candidates).toHaveLength(6);
    expect(candidates.every((c) => c.before === null || c.after === null)).toBe(true);
  });

  test("a numeric element yields nothing, since capture never evaluates one", () => {
    expect(enumerateCandidates([AMOUNT])).toEqual([]);
  });

  test("candidates are unique and sorted", () => {
    const candidates = enumerateCandidates([STATUS, STATUS, CARDINALITY]);
    expect(candidates).toHaveLength(42);
    expect([...candidates].sort(compareCandidates)).toEqual(candidates);
  });
});
