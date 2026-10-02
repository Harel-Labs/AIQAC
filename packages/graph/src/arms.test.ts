import { describe, expect, test } from "bun:test";
import type { CaptureElement } from "@qarth/capture";
import { pairArms } from "#src/arms.ts";
import { enumerateCandidates } from "#src/candidates.ts";
import { transition } from "#src/fixtures.test-support.ts";

const STATUS = "col:Envelope.status";
const ELEMENTS: CaptureElement[] = [
  {
    kind: "columnar",
    id: STATUS,
    subkind: "enum",
    table: "Envelope",
    column: "status",
    values: ["DRAFT", "PENDING"],
  },
];
const CANDIDATES = enumerateCandidates(ELEMENTS);

describe("pairArms", () => {
  test("a change a body produced is paired and counted; the rest are hypothesised only", () => {
    const arms = pairArms(
      [
        transition("t1", [{ element: STATUS, before: "DRAFT", after: "PENDING" }]),
        transition("t2", [{ element: STATUS, before: "DRAFT", after: "PENDING" }]),
      ],
      CANDIDATES,
    );
    expect(arms.produced).toEqual([
      { candidate: { element: STATUS, before: "DRAFT", after: "PENDING" }, count: 2 },
    ]);
    expect(arms.hypothesisedOnly).toHaveLength(CANDIDATES.length - 1);
    expect(arms.hypothesisedOnly).toContainEqual({
      element: STATUS,
      before: "PENDING",
      after: "DRAFT",
    });
  });

  // Schema candidates come from the vocabulary capture reads. A legal observed
  // change outside them would mean the enumeration is wrong.
  test("observedOnly is empty for every change the vocabulary permits", () => {
    const arms = pairArms(
      [
        transition("t1", [{ element: STATUS, before: null, after: "DRAFT" }]),
        transition("t2", [{ element: STATUS, before: "DRAFT", after: "PENDING" }]),
        transition("t3", [{ element: STATUS, before: "PENDING", after: null }]),
      ],
      CANDIDATES,
    );
    expect(arms.observedOnly).toEqual([]);
  });

  test("a change outside the vocabulary lands in observedOnly, where it cannot be missed", () => {
    const arms = pairArms(
      [transition("t1", [{ element: STATUS, before: "DRAFT", after: "ARCHIVED" }])],
      CANDIDATES,
    );
    expect(arms.observedOnly).toEqual([{ element: STATUS, before: "DRAFT", after: "ARCHIVED" }]);
  });

  test("setup-span changes are not coverage", () => {
    const arms = pairArms(
      [
        transition("t1", [{ element: STATUS, before: "DRAFT", after: "PENDING" }], {
          span: "setup",
        }),
      ],
      CANDIDATES,
    );
    expect(arms.produced).toEqual([]);
  });

  test("unchanged valuations are not produced changes", () => {
    const arms = pairArms(
      [transition("t1", [{ element: STATUS, before: "DRAFT", after: "DRAFT" }])],
      CANDIDATES,
    );
    expect(arms.produced).toEqual([]);
  });
});
