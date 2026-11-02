import { describe, expect, test } from "bun:test";
import type { Mutation } from "#src/operators.ts";
import { verdictOf, type CleanRun, type MutantRun } from "#src/plan.ts";

/**
 * E3 round 03, §04: reach is firing, not a written table.
 *
 * Written against the round-02 code and seen to fail there before the fix —
 * every case below except the two controls was scored `escaped` or `killed`
 * by a rule that asked only whether some test wrote the mutated table.
 */

const FREEZE: Mutation = {
  id: "freeze:col:Booking.status",
  operator: "freeze",
  element: "col:Booking.status",
  table: "Booking",
  install: "",
  remove: "",
  spec: { operator: "freeze", table: "Booking", column: "status", values: [] },
};

const DROP: Mutation = {
  id: "drop:rel:Booking.id<-Attendee.bookingId:cardinality",
  operator: "drop",
  element: "rel:Booking.id<-Attendee.bookingId:cardinality",
  table: "Attendee",
  install: "",
  remove: "",
  spec: { operator: "drop", table: "Attendee", column: "bookingId", values: [] },
};

/** t1 and t2 passed every clean run and both wrote the table — the round-02 rule called that "reached". */
function clean(table: string): CleanRun {
  return {
    passed: new Set(["t1", "t2"]),
    flaky: new Set(),
    wroteTable: new Map([[table, new Set(["t1", "t2"])]]),
  };
}

function mutant(
  mutation: Mutation,
  failed: string[],
  fired: { body?: string[]; fixture?: string[]; outside?: number },
): MutantRun {
  return {
    mutation: mutation.id,
    failed: new Set(failed),
    fired: {
      body: new Set(fired.body ?? []),
      fixture: new Set(fired.fixture ?? []),
      outside: fired.outside ?? 0,
    },
  };
}

describe("reach is firing, not a written table", () => {
  test("an insert-only writer against a freeze mutation is unreached — the external review's case", () => {
    // Both tests inserted into Booking; freeze is BEFORE UPDATE and never ran.
    const outcome = verdictOf(FREEZE, clean("Booking"), mutant(FREEZE, [], {}));
    expect(outcome.verdict).toBe("unreached");
    expect(outcome.unreachedBecause).toBe("never-fired");
  });

  test("fired only during setup, with nothing failing, is unreached — a fixture is not the test", () => {
    const outcome = verdictOf(FREEZE, clean("Booking"), mutant(FREEZE, [], { fixture: ["t1"] }));
    expect(outcome.verdict).toBe("unreached");
    expect(outcome.unreachedBecause).toBe("fixtures-only");
  });

  test("a drop whose every insert already left the key null is unreached — the trigger changed nothing", () => {
    const outcome = verdictOf(DROP, clean("Attendee"), mutant(DROP, [], {}));
    expect(outcome.verdict).toBe("unreached");
    expect(outcome.unreachedBecause).toBe("never-fired");
  });

  test("a clean test that fails while the mutation never fired is anomalous, not a kill", () => {
    const outcome = verdictOf(FREEZE, clean("Booking"), mutant(FREEZE, ["t2"], {}));
    expect(outcome.verdict).toBe("anomalous");
    expect(outcome.killedBy).toEqual([]);
  });
});

describe("controls — these must not move", () => {
  test("fired in the body of a passing test and nothing failed: escaped", () => {
    const outcome = verdictOf(FREEZE, clean("Booking"), mutant(FREEZE, [], { body: ["t1"] }));
    expect(outcome.verdict).toBe("escaped");
  });

  test("fired in a beforeAll fixture and a test failed: killed — the suite noticed", () => {
    const outcome = verdictOf(FREEZE, clean("Booking"), mutant(FREEZE, ["t2"], { outside: 1 }));
    expect(outcome.verdict).toBe("killed");
    expect(outcome.killedBy).toEqual(["t2"]);
  });
});
