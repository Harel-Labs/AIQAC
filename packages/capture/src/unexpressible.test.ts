import { describe, expect, test } from "bun:test";
import type { Write } from "#src/transitions.ts";
import { unexpressibleWrites } from "#src/unexpressible.ts";
import type { Vocabulary } from "#src/vocabulary.ts";

const VOCABULARY: Vocabulary = {
  elements: [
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
      id: "rel:Envelope.id<-Recipient.envelopeId:cardinality",
      subkind: "fk_cardinality",
      parentTable: "Envelope",
      parentColumn: "id",
      childTable: "Recipient",
      childColumn: "envelopeId",
      derivedFrom: null,
      values: ["zero", "one", "many"],
    },
    {
      kind: "invariant",
      id: "inv:Recipient.Recipient_templateId_documentId_check",
      subkind: "check_xor",
      table: "Recipient",
      columns: ["documentId", "templateId"],
      expression:
        '("templateId" IS NULL AND "documentId" IS NOT NULL) OR ("templateId" IS NOT NULL AND "documentId" IS NULL)',
      values: ["holds", "violated", "unknown"],
    },
  ],
  primaryKeys: new Map([["Recipient", ["id"]]]),
};

function insert(column: string): Write {
  return { table: "Recipient", column, verb: "insert" };
}

describe("unexpressibleWrites", () => {
  test("keeps only the columns no element, and no key, accounts for", () => {
    const writes = ["id", "envelopeId", "signingStatus", "templateId", "email", "createdAt"].map(
      insert,
    );
    expect(unexpressibleWrites(writes, VOCABULARY)).toEqual([insert("createdAt"), insert("email")]);
  });

  test("reports each write once, in sort order", () => {
    expect(
      unexpressibleWrites([insert("email"), insert("email"), insert("createdAt")], VOCABULARY),
    ).toEqual([insert("createdAt"), insert("email")]);
  });

  test("a table with no elements at all is wholly unexpressible", () => {
    const write: Write = { table: "AuditLog", column: "payload", verb: "insert" };
    expect(unexpressibleWrites([write], VOCABULARY)).toEqual([write]);
  });
});
