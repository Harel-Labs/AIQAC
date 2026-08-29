import { describe, expect, test } from "bun:test";
import { corpusViolation } from "#src/guard.ts";

describe("corpusViolation", () => {
  test("refuses any path with a dataset/ segment", () => {
    expect(corpusViolation("/repo/experimental/dataset/documenso/.qarth")).not.toBeNull();
  });

  test("allows a path with no dataset/ segment", () => {
    expect(corpusViolation("/repo/experimental/dataset-results/.qarth")).toBeNull();
    expect(corpusViolation("/tmp/out")).toBeNull();
  });

  test("matches a full path segment, not a substring of one", () => {
    // "dataset-results" contains "dataset" as a substring but is not the
    // segment "dataset" — a naive string search would over-refuse here.
    expect(corpusViolation("/repo/dataset-results/out")).toBeNull();
  });
});
