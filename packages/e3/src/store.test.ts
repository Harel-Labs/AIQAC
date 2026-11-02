import { describe, expect, test } from "bun:test";
import {
  applyToData,
  delegateKey,
  physicalNames,
  resolveSpec,
  type DmmfLike,
  type StoreSpec,
} from "#src/hook/store-operators.ts";

/**
 * E3 round 04: the in-memory arm. The operators are the round-03 ones, defined
 * by the outcome the Postgres trigger produces — applied to the `data` a test's
 * code hands an in-memory Prisma store, in the store's own (Prisma) spelling.
 */

// Shaped like cal.com: a model with @@map, an enum with value @map, an FK both
// as a scalar and through a relation field.
const DMMF: DmmfLike = {
  datamodel: {
    models: [
      {
        name: "User",
        dbName: "users",
        fields: [
          { name: "id", kind: "scalar", type: "Int" },
          { name: "locked", kind: "scalar", type: "Boolean" },
        ],
      },
      {
        name: "Booking",
        dbName: null,
        fields: [
          { name: "id", kind: "scalar", type: "Int" },
          { name: "status", kind: "enum", type: "BookingStatus" },
          { name: "userId", kind: "scalar", type: "Int" },
          { name: "user", kind: "object", type: "User", relationFromFields: ["userId"] },
        ],
      },
    ],
    enums: [
      {
        name: "BookingStatus",
        values: [
          { name: "CANCELLED", dbName: "cancelled" },
          { name: "ACCEPTED", dbName: "accepted" },
          { name: "PENDING", dbName: "pending" },
        ],
      },
    ],
  },
};

const spec = (
  operator: StoreSpec["operator"],
  table: string,
  column: string,
  values: string[] = [],
): StoreSpec => ({
  operator,
  table,
  column,
  values,
});
const STATUS = spec("freeze", "Booking", "status", ["cancelled", "accepted", "pending"]);
const DIVERT = { ...STATUS, operator: "divert" as const };
const ORPHAN = spec("orphan", "Booking", "userId", ["absent", "present"]);
const DROP = spec("drop", "Booking", "userId", ["zero", "one", "many"]);

describe("names: the alphabet speaks physical, the store speaks Prisma", () => {
  test("delegate keys follow prismock's camelize", () => {
    expect(delegateKey("User")).toBe("user");
    expect(delegateKey("BookingReference")).toBe("bookingReference");
    expect(delegateKey("oauthClient")).toBe("oauthClient");
  });

  test("a mapped table, a mapped enum and a relation resolve to the store's names", () => {
    expect(resolveSpec(STATUS, DMMF)).toEqual({
      key: "booking",
      field: "status",
      relation: null,
      values: ["CANCELLED", "ACCEPTED", "PENDING"],
    });
    expect(resolveSpec(spec("freeze", "users", "locked", ["false", "true"]), DMMF)?.key).toBe(
      "user",
    );
    expect(resolveSpec(ORPHAN, DMMF)?.relation).toBe("user");
  });

  test("an element the store does not have resolves to null, never to a guess", () => {
    expect(resolveSpec(spec("freeze", "Nope", "status"), DMMF)).toBeNull();
    expect(resolveSpec(spec("freeze", "Booking", "nope"), DMMF)).toBeNull();
  });

  test("observation maps back: store key and field to physical table and column", () => {
    const names = physicalNames(DMMF);
    expect(names.table("user")).toBe("users");
    expect(names.table("booking")).toBe("Booking");
    expect(names.column("booking", "status")).toBe("status");
  });
});

describe("freeze — the value refuses to move", () => {
  const r = resolveSpec(STATUS, DMMF);
  test("an update moving the value: the column is dropped from data, and it fires", () => {
    const out =
      r === null
        ? null
        : applyToData(
            STATUS,
            r,
            "update",
            { status: "CANCELLED", title: "x" },
            { status: "ACCEPTED" },
          );
    expect(out).toEqual({ data: { title: "x" }, fired: true, suppress: false, unhandled: null });
  });
  test("the { set } spelling is the same write", () => {
    const out =
      r === null
        ? null
        : applyToData(
            STATUS,
            r,
            "update",
            { status: { set: "CANCELLED" } },
            { status: "ACCEPTED" },
          );
    expect(out?.fired).toBe(true);
    expect(out?.data).toEqual({});
  });
  test("writing the value it already has does not fire", () => {
    expect(
      r === null
        ? null
        : applyToData(STATUS, r, "update", { status: "ACCEPTED" }, { status: "ACCEPTED" }).fired,
    ).toBe(false);
  });
  test("an update not touching the column does not fire, and a create is never frozen", () => {
    expect(
      r === null
        ? null
        : applyToData(STATUS, r, "update", { title: "x" }, { status: "ACCEPTED" }).fired,
    ).toBe(false);
    expect(
      r === null ? null : applyToData(STATUS, r, "create", { status: "CANCELLED" }, null).fired,
    ).toBe(false);
  });
});

describe("divert — a legal value, and the wrong one", () => {
  const r = resolveSpec(DIVERT, DMMF);
  test("a create with a declared value is rotated to the next one, and fires", () => {
    const out = r === null ? null : applyToData(DIVERT, r, "create", { status: "PENDING" }, null);
    expect(out?.data).toEqual({ status: "CANCELLED" });
    expect(out?.fired).toBe(true);
  });
  test("an update changing the value is rotated; one not touching it is left alone", () => {
    expect(
      r === null
        ? null
        : applyToData(DIVERT, r, "update", { status: "CANCELLED" }, { status: "ACCEPTED" }).data,
    ).toEqual({ status: "ACCEPTED" });
    expect(
      r === null
        ? null
        : applyToData(DIVERT, r, "update", { title: "x" }, { status: "ACCEPTED" }).fired,
    ).toBe(false);
  });
});

describe("orphan — a foreign key the schema says may be null", () => {
  const r = resolveSpec(ORPHAN, DMMF);
  test("the scalar spelling is nulled on create, and fires", () => {
    const out = r === null ? null : applyToData(ORPHAN, r, "create", { userId: 7 }, null);
    expect(out?.data).toEqual({ userId: null });
    expect(out?.fired).toBe(true);
  });
  test("the connect spelling is the same edge — the relation is dropped, and fires", () => {
    const out =
      r === null ? null : applyToData(ORPHAN, r, "create", { user: { connect: { id: 7 } } }, null);
    expect(out?.data).toEqual({});
    expect(out?.fired).toBe(true);
  });
  test("a key that is already null cannot be orphaned", () => {
    expect(r === null ? null : applyToData(ORPHAN, r, "create", { userId: null }, null).fired).toBe(
      false,
    );
  });
  test("a connectOrCreate is recorded as unhandled, not guessed at", () => {
    const out =
      r === null
        ? null
        : applyToData(
            ORPHAN,
            r,
            "create",
            { user: { connectOrCreate: { where: { id: 7 }, create: {} } } },
            null,
          );
    expect(out?.fired).toBe(false);
    expect(out?.unhandled).toBe("connectOrCreate");
  });
});

describe("drop — the insert carrying the edge does not happen", () => {
  const r = resolveSpec(DROP, DMMF);
  test("a create carrying the key is suppressed, and fires", () => {
    const out = r === null ? null : applyToData(DROP, r, "create", { userId: 7 }, null);
    expect(out?.suppress).toBe(true);
    expect(out?.fired).toBe(true);
  });
  test("so is one carrying it through connect", () => {
    expect(
      r === null
        ? null
        : applyToData(DROP, r, "create", { user: { connect: { id: 7 } } }, null).suppress,
    ).toBe(true);
  });
  test("a create without the edge lands", () => {
    const out = r === null ? null : applyToData(DROP, r, "create", { userId: null }, null);
    expect(out?.suppress).toBe(false);
    expect(out?.fired).toBe(false);
  });
});
