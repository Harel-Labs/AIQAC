import { describe, expect, test } from "bun:test";
import { insert, remove, tx, update } from "#src/fixtures.test-support.ts";
import { checkPriorImages } from "#src/images.ts";

const KEYS = new Map([["Envelope", ["id"]]]);
const BASELINE = [{ table: "Envelope", row: { id: "a", status: "DRAFT", title: "t" } }];

describe("checkPriorImages", () => {
  test("a prior row equal to the baseline row is complete", () => {
    const check = checkPriorImages(
      [
        tx(
          "1",
          update(
            "Envelope",
            { id: "a", status: "DRAFT", title: "t" },
            { id: "a", status: "PENDING", title: "t" },
          ),
        ),
      ],
      BASELINE,
      KEYS,
    );
    expect(check).toMatchObject({ checked: 1, complete: 1, mismatches: [] });
  });

  test("a column the decoder dropped arrives as a filled NULL, and disagrees with the known value", () => {
    const check = checkPriorImages(
      [
        tx(
          "1",
          update(
            "Envelope",
            { id: "a", status: "DRAFT", title: null },
            { id: "a", status: "PENDING", title: "t" },
          ),
        ),
      ],
      BASELINE,
      KEYS,
    );
    expect(check.complete).toBe(0);
    expect(check.mismatches[0]?.differing).toEqual([
      { column: "title", decoded: null, known: "t" },
    ]);
  });

  test("a later change is checked against the stream's own earlier after-image, across a key change", () => {
    const check = checkPriorImages(
      [
        tx("1", insert("Envelope", { id: "b", status: "DRAFT", title: "x" })),
        tx(
          "2",
          update(
            "Envelope",
            { id: "b", status: "DRAFT", title: "x" },
            { id: "c", status: "DRAFT", title: "x" },
          ),
        ),
        tx("3", remove("Envelope", { id: "c", status: "DRAFT", title: "x" })),
      ],
      [],
      KEYS,
    );
    expect(check).toMatchObject({ checked: 2, complete: 2, unverifiable: 0 });
  });

  test("an unknown row is unverifiable, and a missing prior row is counted separately", () => {
    const check = checkPriorImages(
      [
        tx("1", remove("Envelope", { id: "zzz", status: "DRAFT", title: "t" })),
        tx("2", remove("Envelope", null)),
      ],
      BASELINE,
      KEYS,
    );
    expect(check).toMatchObject({ checked: 0, unverifiable: 1, missingBefore: 1 });
  });

  test("a prior row missing a known column is a mismatch, not a match", () => {
    const check = checkPriorImages(
      [tx("1", remove("Envelope", { id: "a", status: "DRAFT" }))],
      BASELINE,
      KEYS,
    );
    expect(check.mismatches[0]?.missing).toEqual(["title"]);
  });
});
