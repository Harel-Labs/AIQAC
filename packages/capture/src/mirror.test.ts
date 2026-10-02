import { describe, expect, test } from "bun:test";
import { InstanceMirror, UnseededInstanceError } from "#src/mirror.ts";
import type { Vocabulary } from "#src/vocabulary.ts";

const VOCABULARY: Vocabulary = {
  elements: [],
  primaryKeys: new Map([
    ["Envelope", ["id"]],
    ["Membership", ["userId", "orgId"]],
  ]),
};

const E1 = JSON.stringify([["id", "e1"]]);

describe("InstanceMirror", () => {
  test("a baseline row is found by its primary key", () => {
    const mirror = new InstanceMirror(VOCABULARY, [
      { table: "Envelope", row: { id: "e1", status: "DRAFT" } },
    ]);
    expect(mirror.require("Envelope", E1)).toEqual({ id: "e1", status: "DRAFT" });
  });

  test("an instance never seen throws, and is not reported as present", () => {
    const mirror = new InstanceMirror(VOCABULARY);
    expect(mirror.has("Envelope", E1)).toBe(false);
    expect(() => mirror.require("Envelope", E1)).toThrow(UnseededInstanceError);
  });

  test("a later image replaces the earlier one", () => {
    const mirror = new InstanceMirror(VOCABULARY, [
      { table: "Envelope", row: { id: "e1", status: "DRAFT" } },
    ]);
    mirror.put("Envelope", E1, { id: "e1", status: "PENDING" });
    expect(mirror.require("Envelope", E1)).toEqual({ id: "e1", status: "PENDING" });
  });

  test("a null image removes the row", () => {
    const mirror = new InstanceMirror(VOCABULARY, [
      { table: "Envelope", row: { id: "e1", status: "DRAFT" } },
    ]);
    mirror.put("Envelope", E1, null);
    expect(() => mirror.require("Envelope", E1)).toThrow(UnseededInstanceError);
  });

  test("a composite key renders one way whatever order the columns were declared in", () => {
    const mirror = new InstanceMirror(VOCABULARY, [
      { table: "Membership", row: { userId: "u1", orgId: "o1", role: "ADMIN" } },
    ]);
    expect(
      mirror.require(
        "Membership",
        JSON.stringify([
          ["orgId", "o1"],
          ["userId", "u1"],
        ]),
      ),
    ).toEqual({
      userId: "u1",
      orgId: "o1",
      role: "ADMIN",
    });
  });
});
