import { describe, expect, test } from "bun:test";
import type { Vocabulary } from "@qarth/capture";
import { runCapturePass, type CapturePassInput } from "#src/capture-pass.ts";
import { insert, tx, update } from "#src/fixtures.test-support.ts";
import { tag } from "#src/tags.ts";

const VOCABULARY: Vocabulary = {
  elements: [
    {
      kind: "columnar",
      id: "col:Envelope.status",
      subkind: "enum",
      table: "Envelope",
      column: "status",
      values: ["DRAFT", "PENDING"],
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
  ],
  primaryKeys: new Map([
    ["Envelope", ["id"]],
    ["Recipient", ["id"]],
  ]),
};

const ENVELOPE = { table: "Envelope", row: { id: "e1", status: "DRAFT" } };
const R1 = { table: "Recipient", row: { id: "1", envelopeId: "e1", name: "fixture" } };
const R2 = { id: "2", envelopeId: "e1", name: tag("W1", 0) };

const BASE: CapturePassInput = {
  vocabulary: VOCABULARY,
  baselineCounts: [
    { childTable: "Recipient", childColumn: "envelopeId", parentValue: "e1", count: 1 },
  ],
  baselineRows: [ENVELOPE, R1],
  transactions: [tx("10", insert("Recipient", R2))],
  freshCounts: [
    { childTable: "Recipient", childColumn: "envelopeId", parentValue: "e1", count: 2 },
  ],
  freshRows: [ENVELOPE, R1, { table: "Recipient", row: R2 }],
};

describe("runCapturePass", () => {
  test("derived counts and mirror rows that agree with the database report nothing", () => {
    expect(runCapturePass(BASE)).toMatchObject({
      transactions: 1,
      errors: [],
      countMismatches: [],
      mirrorMismatches: [],
      databaseRows: 3,
      extraInstances: 0,
    });
  });

  test("a count, a row and an instance that disagree are each named", () => {
    const pass = runCapturePass({
      ...BASE,
      freshCounts: [
        { childTable: "Recipient", childColumn: "envelopeId", parentValue: "e1", count: 3 },
      ],
      freshRows: [
        { table: "Envelope", row: { id: "e1", status: "PENDING" } },
        { table: "Recipient", row: R2 },
      ],
    });
    expect(pass.countMismatches).toEqual([
      {
        childTable: "Recipient",
        childColumn: "envelopeId",
        parentValue: "e1",
        derived: 2,
        counted: 3,
      },
    ]);
    expect(pass.mirrorMismatches).toEqual([
      { table: "Envelope", instanceKey: '[["id","e1"]]', kind: "differs", columns: ["status"] },
    ]);
    expect(pass.extraInstances).toBe(1);
  });

  test("an evaluator error is listed against the operation whose rows triggered it", () => {
    const pass = runCapturePass({
      ...BASE,
      transactions: [tx("11", update("Recipient", null, { ...R2, name: tag("W12", 0) }))],
    });
    expect(pass.errors).toEqual([
      expect.objectContaining({ xid: "11", groups: ["W12"], error: "MissingBeforeImageError" }),
    ]);
  });
});
