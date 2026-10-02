import { describe, expect, test } from "bun:test";
import { parseArrayLiteral, readColumnar } from "#src/columnar.ts";
import { IncompleteImageError } from "#src/row.ts";
import type { ColumnarSpec } from "#src/vocabulary.ts";

const STATUS: ColumnarSpec = {
  kind: "columnar",
  id: "col:Envelope.status",
  subkind: "enum",
  table: "Envelope",
  column: "status",
  values: ["DRAFT", "PENDING", "COMPLETED", "REJECTED", "CANCELLED"],
};
const INSERTED: ColumnarSpec = {
  kind: "columnar",
  id: "col:Field.inserted",
  subkind: "boolean",
  table: "Field",
  column: "inserted",
  values: ["false", "true"],
};
const FOLDER: ColumnarSpec = {
  kind: "columnar",
  id: "col:Envelope.folderId",
  subkind: "nullable_fk",
  table: "Envelope",
  column: "folderId",
  values: ["absent", "present"],
};
const ADMIN: ColumnarSpec = {
  kind: "columnar",
  id: "col:User.roles[ADMIN]",
  subkind: "enum_set",
  table: "User",
  column: "roles",
  values: ["absent", "present"],
};
const AMOUNT: ColumnarSpec = {
  kind: "columnar",
  id: "col:Invoice.amount",
  subkind: "numeric",
  table: "Invoice",
  column: "amount",
  values: ["below", "at", "above"],
};

describe("readColumnar", () => {
  test("an enum reads its declared value", () => {
    expect(readColumnar(STATUS, { status: "PENDING" })).toEqual({
      kind: "value",
      value: "PENDING",
    });
  });

  test("an enum value the schema never declared is reported, not dropped", () => {
    expect(readColumnar(STATUS, { status: "ARCHIVED" })).toEqual({
      kind: "out-of-vocabulary",
      raw: "ARCHIVED",
    });
  });

  test("a NULL enum is outside the declared set", () => {
    expect(readColumnar(STATUS, { status: null })).toEqual({
      kind: "out-of-vocabulary",
      raw: null,
    });
  });

  test("a boolean accepts both decoder spellings, and nothing else", () => {
    expect(readColumnar(INSERTED, { inserted: "t" })).toEqual({ kind: "value", value: "true" });
    expect(readColumnar(INSERTED, { inserted: "false" })).toEqual({
      kind: "value",
      value: "false",
    });
    expect(readColumnar(INSERTED, { inserted: "yes" })).toEqual({
      kind: "out-of-vocabulary",
      raw: "yes",
    });
  });

  test("a nullable foreign key is absent or present", () => {
    expect(readColumnar(FOLDER, { folderId: null })).toEqual({ kind: "value", value: "absent" });
    expect(readColumnar(FOLDER, { folderId: "f1" })).toEqual({ kind: "value", value: "present" });
  });

  test("an enum-set element reads membership of its one member", () => {
    expect(readColumnar(ADMIN, { roles: "{USER,ADMIN}" })).toEqual({
      kind: "value",
      value: "present",
    });
    expect(readColumnar(ADMIN, { roles: "{USER}" })).toEqual({ kind: "value", value: "absent" });
    expect(readColumnar(ADMIN, { roles: "{}" })).toEqual({ kind: "value", value: "absent" });
    expect(readColumnar(ADMIN, { roles: null })).toEqual({ kind: "value", value: "absent" });
    expect(readColumnar(ADMIN, { roles: "ADMIN" })).toEqual({
      kind: "out-of-vocabulary",
      raw: "ADMIN",
    });
  });

  test("a numeric element is unevaluated rather than bucketed", () => {
    expect(readColumnar(AMOUNT, { amount: "42" }).kind).toBe("unevaluated");
  });

  // "Could not see it" must not read as NULL — for a nullable FK, NULL is the
  // perfectly legal value `absent`.
  test("an image without the column throws instead of reading NULL", () => {
    expect(() => readColumnar(FOLDER, { id: "e1" })).toThrow(IncompleteImageError);
  });
});

describe("parseArrayLiteral", () => {
  test("unquotes quoted members", () => {
    expect(parseArrayLiteral('{ADMIN,"TEAM LEAD"}')).toEqual(["ADMIN", "TEAM LEAD"]);
  });

  test("something not shaped like an array is not an empty array", () => {
    expect(parseArrayLiteral("ADMIN")).toBeNull();
  });
});
