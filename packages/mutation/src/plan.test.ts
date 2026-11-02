import type { Element } from "@qarth/alphabet";
import { describe, expect, test } from "bun:test";
import { columnar, relational } from "#src/elements.test-support.ts";
import { planMutations, verdictOf, type CleanRun, type MutantRun } from "#src/plan.ts";
import { triggerName } from "#src/sql.ts";

describe("the plan", () => {
  const elements: Element[] = [
    relational(),
    columnar({ subkind: "enum" }),
    columnar({
      subkind: "boolean",
      id: "col:Survey.isDraft",
      column: "isDraft",
      values: ["false", "true"],
    }),
  ];

  test("is sorted by id and carries both operators an enum earns", () => {
    const plan = planMutations(elements);
    expect(plan.mutations.map((m) => m.id)).toEqual([
      "divert:col:Survey.status",
      "drop:rel:Survey.id<-Response.surveyId:cardinality",
      "freeze:col:Survey.isDraft",
      "freeze:col:Survey.status",
    ]);
  });

  test("is byte-identical whatever order the elements arrive in", () => {
    const forward = JSON.stringify(planMutations(elements));
    const backward = JSON.stringify(planMutations([...elements].reverse()));
    expect(forward).toBe(backward);
  });

  test("gives every mutation a distinct trigger name that fits an identifier", () => {
    const names = planMutations(elements).mutations.map((m) => triggerName(m.operator, m.element));
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(name.length).toBeLessThanOrEqual(63);
      expect(name).toMatch(/^qarth_mut_[A-Za-z0-9_]+$/);
    }
  });
});

describe("the verdict", () => {
  const mutation = planMutations([columnar({ subkind: "enum" })]).mutations[1] ?? {
    id: "freeze:col:Survey.status",
    operator: "freeze" as const,
    element: "col:Survey.status",
    table: "Survey",
    install: "",
    remove: "",
    spec: { operator: "freeze" as const, table: "Survey", column: "status", values: [] },
  };
  const clean = (passed: string[], flaky: string[] = []): CleanRun => ({
    passed: new Set(passed),
    flaky: new Set(flaky),
    wroteTable: new Map([["Survey", new Set(passed)]]),
  });
  const firedInBody = (tests: string[]): MutantRun["fired"] => ({
    body: new Set(tests),
    fixture: new Set(),
    outside: 0,
  });

  test("a test that never wrote the table can still kill — reading it is enough", () => {
    // It fired in t1's body; t3 wrote nothing and failed. The rule is "a clean
    // test now fails", not "a writer now fails".
    const outcome = verdictOf(mutation, clean(["t1", "t3"]), {
      mutation: mutation.id,
      failed: new Set(["t3"]),
      fired: firedInBody(["t1"]),
    });
    expect(outcome.verdict).toBe("killed");
    expect(outcome.killedBy).toEqual(["t3"]);
  });

  test("a flaky test cannot kill, and one that was already failing cannot either", () => {
    const flaky = verdictOf(mutation, clean(["t1"], ["t1"]), {
      mutation: mutation.id,
      failed: new Set(["t1"]),
      fired: firedInBody(["t1"]),
    });
    expect(flaky.verdict).toBe("unreached");
    expect(flaky.unreachedBecause).toBe("failing-or-flaky-only");

    const alreadyFailing = verdictOf(mutation, clean([]), {
      mutation: mutation.id,
      failed: new Set(["t1"]),
      fired: firedInBody(["t1"]),
    });
    expect(alreadyFailing.verdict).toBe("unreached");
  });

  test("invalid when the operator itself raised, which is not the suite noticing", () => {
    const outcome = verdictOf(mutation, clean(["t1"]), {
      mutation: mutation.id,
      failed: new Set(["t1"]),
      fired: firedInBody([]),
      applyError: 'column "status" does not exist',
    });
    expect(outcome.verdict).toBe("invalid");
  });
});
