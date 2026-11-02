import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  decodeTransaction,
  DecodingFramingError,
  frameTransactions,
  UnsupportedDecodingError,
  type DecodingCatalog,
  type FramedTransaction,
  type SlotRow,
} from "#src/decoded.ts";
import { DecodingParseError, parseTestDecodingLine } from "#src/test-decoding.ts";

/** Real output from postgres:15, captured with include-xids and skip-empty-xacts. */
const ROWS: readonly SlotRow[] = JSON.parse(
  readFileSync(new URL("test-decoding.fixture.json", import.meta.url), "utf8"),
);

const CATALOG: DecodingCatalog = new Map([
  [
    'We"ird',
    {
      columns: [
        "Key",
        "plain",
        "Mixed Col",
        "flags",
        "vbits",
        "f8",
        "big",
        "js",
        "jb",
        "ts",
        "arr",
        "earr",
        "note",
      ],
      replicaFull: true,
    },
  ],
  ["plain_default", { columns: ["id", "v"], replicaFull: false }],
  ["Recipient", { columns: ["id", "envelopeId", "email"], replicaFull: true }],
]);

const FRAMED = frameTransactions(ROWS);

function tx(xid: string): FramedTransaction {
  const found = FRAMED.find((t) => t.xid === xid);
  if (found === undefined) {
    throw new Error(`fixture has no transaction ${xid}`);
  }
  return found;
}

function only(xid: string): ReturnType<typeof decodeTransaction>["changes"][number] {
  const [change] = decodeTransaction(tx(xid), CATALOG).changes;
  if (change === undefined) {
    throw new Error(`transaction ${xid} decoded no change`);
  }
  return change;
}

describe("parseTestDecodingLine on real output", () => {
  test("frames every fixture row into nine transactions", () => {
    expect(FRAMED.map((t) => t.xid)).toEqual([
      "753",
      "754",
      "755",
      "756",
      "757",
      "758",
      "759",
      "760",
      "761",
    ]);
  });

  test("reads quoted identifiers, '' escapes, newlines, bit strings and bare numbers", () => {
    const insert = only("753");
    expect(insert.table).toBe('We"ird');
    expect(insert.after?.["Key"]).toBe("1");
    expect(insert.after?.["plain"]).toBe("has new-tuple: inside and x[text]:'y' and ]: too");
    expect(insert.after?.["Mixed Col"]).toBe("line1\nline2\ttab");
    expect(insert.after?.["flags"]).toBe("1010");
    expect(insert.after?.["f8"]).toBe("1.5e+300");
    expect(insert.after?.["big"]).toBe("-9223372036854775808");
    expect(insert.after?.["arr"]).toBe("{1,NULL,3}");
    expect(insert.after?.["earr"]).toBe("{DRAFT,PENDING}");
  });

  test("keeps nested array types whole", () => {
    const line = parseTestDecodingLine(
      ROWS.find((r) => r.xid === "753" && r.data.startsWith("table"))?.data ?? "",
    );
    expect(line.kind === "change" && line.new?.find((c) => c.name === "earr")?.type).toBe(
      '"Status"[]',
    );
  });
});

describe("prior images", () => {
  test("under FULL, a NULL the plugin skipped is filled back as NULL", () => {
    const update = only("755");
    expect(update.before?.["plain"]).toBeNull();
    expect(Object.keys(update.before ?? {}).sort()).toEqual(
      [...(CATALOG.get('We"ird')?.columns ?? [])].sort(),
    );
  });

  test("under DEFAULT, the prior row is the key alone and nothing is filled", () => {
    expect(only("757").before).toBeNull();
    expect(only("758").before).toEqual({ id: "1" });
    expect(only("759").before).toEqual({ id: "5" });
  });

  test("an unchanged TOAST value is carried from the FULL prior row, and noted", () => {
    const decoded = decodeTransaction(tx("754"), CATALOG);
    const [update] = decoded.changes;
    expect(update?.after?.["note"]).toBe(update?.before?.["note"] ?? "missing");
    expect((update?.after?.["note"] ?? "").length).toBe(9600);
    expect(decoded.toast).toEqual([{ table: 'We"ird', column: "note", resolved: true }]);
  });
});

describe("what is carried beside the changes", () => {
  test("TRUNCATE names the tables it emptied and folds no row", () => {
    const decoded = decodeTransaction(tx("761"), CATALOG);
    expect(decoded.truncated).toEqual(["Recipient", "plain_default"]);
    expect(decoded.changes).toEqual([]);
  });

  test("a marker keeps its flag, its prefix and a content full of colons", () => {
    expect(
      parseTestDecodingLine(
        "message: transactional: 1 prefix: qarth, sz: 14 content:begin:body:a:b",
      ),
    ).toEqual({
      kind: "message",
      transactional: true,
      prefix: "qarth",
      content: "begin:body:a:b",
    });
    expect(
      parseTestDecodingLine("message: transactional: 0 prefix: qarth, sz: 3 content:end"),
    ).toMatchObject({
      transactional: false,
      content: "end",
    });
  });

  test("an unframed marker is its own transaction, because skip-empty-xacts left out its BEGIN", () => {
    const framed = frameTransactions([
      { xid: "801", data: "message: transactional: 1 prefix: qarth, sz: 12 content:begin:body:t1" },
      { xid: "802", data: "BEGIN 802" },
      { xid: "802", data: "table public.plain_default: INSERT: id[integer]:1 v[text]:'x'" },
      { xid: "802", data: "COMMIT 802" },
    ]);
    expect(framed.map((t) => t.xid)).toEqual(["801", "802"]);
    expect(decodeTransaction(framed[0] ?? { xid: "801", lines: [] }, CATALOG).messages).toEqual([
      { kind: "message", transactional: true, prefix: "qarth", content: "begin:body:t1" },
    ]);
  });

  test("a marker rides inside the transaction that framed it", () => {
    const [framed] = frameTransactions([
      { xid: "800", data: "BEGIN 800" },
      { xid: "800", data: "message: transactional: 1 prefix: qarth, sz: 12 content:begin:body:t1" },
      { xid: "800", data: "table public.plain_default: INSERT: id[integer]:1 v[text]:'x'" },
      { xid: "800", data: "COMMIT 800" },
    ]);
    const decoded = decodeTransaction(framed ?? { xid: "800", lines: [] }, CATALOG);
    expect(decoded.messages).toEqual([
      { kind: "message", transactional: true, prefix: "qarth", content: "begin:body:t1" },
    ]);
    expect(decoded.changes).toHaveLength(1);
  });
});

describe("what is refused", () => {
  test("a table the catalog does not know", () => {
    expect(() => decodeTransaction(tx("753"), new Map())).toThrow(UnsupportedDecodingError);
  });

  test("frames without xids, and lines that are not the grammar", () => {
    expect(() => parseTestDecodingLine("BEGIN")).toThrow(DecodingParseError);
    expect(() => parseTestDecodingLine("table public.t: INSERT: id[integer]:")).toThrow(
      DecodingParseError,
    );
    expect(() => parseTestDecodingLine("table public.t: UPDATE: old-key: id[integer]:1")).toThrow(
      DecodingParseError,
    );
    expect(() =>
      parseTestDecodingLine("message: transactional: 2 prefix: x, sz: 1 content:y"),
    ).toThrow(DecodingParseError);
  });

  test("a change outside a transaction, a mismatched COMMIT, and an unterminated one", () => {
    const change = "table public.plain_default: DELETE: id[integer]:5";
    expect(() => frameTransactions([{ xid: "1", data: change }])).toThrow(DecodingFramingError);
    expect(() =>
      frameTransactions([
        { xid: "1", data: "BEGIN 1" },
        { xid: "1", data: "COMMIT 2" },
      ]),
    ).toThrow(DecodingFramingError);
    expect(() => frameTransactions([{ xid: "1", data: "BEGIN 1" }])).toThrow(DecodingFramingError);
  });
});
