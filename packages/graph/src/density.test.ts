import { describe, expect, test } from "bun:test";
import { UnknownTestError, writeDensity } from "#src/density.ts";
import { transition } from "#src/fixtures.test-support.ts";
import type { StateView } from "#src/views.ts";

const STATUS = "col:Envelope.status";
const WRITE = [{ table: "Envelope", column: "status", verb: "update" }] as const;
const PENDING: StateView = {
  key: "k:pending",
  name: "Pending",
  valuations: [{ element: STATUS, value: "PENDING" }],
};

const TESTS = [
  { testId: "a-decorative" },
  { testId: "b-resave" },
  { testId: "c-changes" },
  { testId: "d-setup-only" },
];

const TRANSITIONS = [
  transition("b-resave", [{ element: STATUS, before: "DRAFT", after: "DRAFT" }], {
    writes: [...WRITE],
  }),
  transition("c-changes", [{ element: STATUS, before: "DRAFT", after: "PENDING" }], {
    writes: [...WRITE],
  }),
  transition("d-setup-only", [{ element: STATUS, before: "DRAFT", after: "PENDING" }], {
    writes: [...WRITE],
    span: "setup",
  }),
];

describe("writeDensity", () => {
  // The headline verdict must not wait on the model stage.
  test("computes every verdict it can with no states at all", () => {
    const { counts, perTest } = writeDensity(TESTS, TRANSITIONS, null);
    expect(perTest.map((t) => [t.testId, t.verdict])).toEqual([
      ["a-decorative", "no-effect"],
      ["b-resave", "effect-without-valuation-change"],
      ["c-changes", "valuation-change"],
      ["d-setup-only", "no-effect"],
    ]);
    expect(counts).toEqual({
      tests: 4,
      wrote: 2,
      changedValuation: 1,
      crossedState: null,
      inferredOnly: 0,
      wroteRatio: 5000,
      changedValuationRatio: 2500,
      crossedStateRatio: null,
    });
  });

  test("with states, a boundary crossing is its own verdict and K over the graph is counted", () => {
    const { counts, perTest } = writeDensity(TESTS, TRANSITIONS, [PENDING]);
    expect(perTest.find((t) => t.testId === "c-changes")?.verdict).toBe("state-crossed");
    expect(counts.crossedState).toBe(1);
    expect(counts.crossedStateRatio).toBe(2500);
  });

  // An idempotent re-save wrote and changed nothing: weaker than a change, and
  // not decorative. Collapsing the two overstates the headline.
  test("an effect without a valuation change is kept apart from no effect", () => {
    const { perTest } = writeDensity(TESTS, TRANSITIONS, null);
    expect(perTest.find((t) => t.testId === "b-resave")?.verdict).toBe(
      "effect-without-valuation-change",
    );
  });

  test("a test whose only effects were inferred is excluded from M and counted apart", () => {
    const inferred = [
      transition("a-decorative", [{ element: STATUS, before: "DRAFT", after: "PENDING" }], {
        writes: [...WRITE],
        provenance: "inferred",
      }),
    ];
    const { counts, perTest } = writeDensity(TESTS, inferred, null);
    expect(counts.wrote).toBe(0);
    expect(counts.inferredOnly).toBe(1);
    expect(perTest.find((t) => t.testId === "a-decorative")).toEqual({
      testId: "a-decorative",
      verdict: "no-effect",
      inferredOnly: true,
    });
  });

  test("a transition attributed to a test the runner never reported throws", () => {
    expect(() => writeDensity(TESTS, [transition("z-ghost", [])], null)).toThrow(UnknownTestError);
  });

  test("a duplicated test id is refused rather than inflating N", () => {
    expect(() => writeDensity([{ testId: "a" }, { testId: "a" }], [], null)).toThrow();
  });

  test("no tests gives zero ratios, not a division error", () => {
    expect(writeDensity([], [], null).counts.wroteRatio).toBe(0);
  });
});
