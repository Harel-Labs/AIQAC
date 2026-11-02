import { describe, expect, test } from "bun:test";
import {
  childCountsSql,
  quoteIdent,
  quoteLiteral,
  tableCountsSql,
  tableRowsSql,
} from "#src/baseline.ts";
import { assertSlotName, changesSql, createSlotSql, dropSlotSql } from "#src/slot.ts";

describe("slot SQL", () => {
  test("refuses a slot name that would need quoting", () => {
    expect(() => assertSlotName("qarth_e4")).not.toThrow();
    expect(() => assertSlotName("x'); DROP TABLE t; --")).toThrow();
    expect(() => assertSlotName("Qarth")).toThrow();
  });

  test("reads with xids and without empty transactions, in slot order", () => {
    const sql = changesSql("qarth_e4", "peek");
    expect(sql).toContain("pg_logical_slot_peek_changes('qarth_e4'");
    expect(sql).toContain("'include-xids', '1'");
    expect(sql).toContain("'skip-empty-xacts', '1'");
    expect(sql).toContain("ORDER BY c.n");
    expect(changesSql("qarth_e4", "consume")).toContain("pg_logical_slot_get_changes(");
  });

  test("creates on test_decoding, and drops idempotently", () => {
    expect(createSlotSql("qarth_e4")).toContain("'test_decoding'");
    expect(dropSlotSql("qarth_e4")).toContain(
      "FROM pg_replication_slots WHERE slot_name = 'qarth_e4'",
    );
  });
});

describe("baseline SQL", () => {
  test("quotes identifiers and literals the way the server reads them", () => {
    expect(quoteIdent('we"ird')).toBe('"we""ird"');
    expect(quoteLiteral("it's")).toBe("'it''s'");
  });

  test("counts each child edge once, excluding NULL parents", () => {
    const sql = childCountsSql([
      { childTable: "Recipient", childColumn: "envelopeId" },
      { childTable: "Recipient", childColumn: "envelopeId" },
    ]);
    expect(sql?.match(/UNION ALL/g)).toBeNull();
    expect(sql).toContain('WHERE "envelopeId" IS NOT NULL GROUP BY "envelopeId"');
  });

  test("selects rows as text, not as JSON encodings of their types", () => {
    const sql = tableRowsSql([{ table: "Envelope", columns: ["id", "createdAt"] }]);
    expect(sql).toContain(
      `ARRAY['id', 'createdAt']::text[], ARRAY["id"::text, "createdAt"::text]::text[]`,
    );
    expect(sql).not.toContain("row_to_json");
  });

  test("asks nothing when there is nothing to ask", () => {
    expect(childCountsSql([])).toBeNull();
    expect(tableRowsSql([])).toBeNull();
    expect(tableCountsSql([])).toBeNull();
  });
});
