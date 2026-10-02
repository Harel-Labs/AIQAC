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
  const mutation = planMutations([columnar({ subkind: "enum" })]).mutations[1];
  const clean = (wrote: string[], passed = wrote, flaky: string[] = []): CleanRun => ({
    passed: new Set(passed),
    flaky: new Set(flaky),
    wroteTable: new Map([["Survey", new Set(wrote)]]),
  });
  const mutant = (failed: string[], applyError?: string): MutantRun =>
    applyError === undefined
      ? { mutation: mutation?.id ?? "", failed: new Set(failed) }
      : { mutation: mutation?.id ?? "", failed: new Set(failed), applyError };

  test("a test that never wrote to the table can still kill — reading it is enough", () => {
    // t3 wrote nothing; the design's rule is "a test that passed clean now
    // fails", not "a writer that now fails".
    const outcome = verdictOf(
      mutation ?? {
        id: "",
        operator: "freeze",
        element: "",
        table: "Survey",
        install: "",
        remove: "",
      },
      {
        passed: new Set(["t1", "t3"]),
        flaky: new Set(),
        wroteTable: new Map([["Survey", new Set(["t1"])]]),
      },
      { mutation: "", failed: new Set(["t3"]) },
    );
    expect(outcome.verdict).toBe("killed");
    expect(outcome.killedBy).toEqual(["t3"]);
  });

  test("killed when a test that passed clean now fails", () => {
    const outcome = verdictOf(
      mutation ?? {
        id: "",
        operator: "freeze",
        element: "",
        table: "Survey",
        install: "",
        remove: "",
      },
      clean(["t1", "t2"]),
      mutant(["t2"]),
    );
    expect(outcome.verdict).toBe("killed");
    expect(outcome.killedBy).toEqual(["t2"]);
  });

  test("escaped when every test that reached the table stayed green", () => {
    expect(
      verdictOf(
        mutation ?? {
          id: "",
          operator: "freeze",
          element: "",
          table: "Survey",
          install: "",
          remove: "",
        },
        clean(["t1"]),
        mutant([]),
      ).verdict,
    ).toBe("escaped");
  });

  test("unreached when nothing wrote there — never folded into escaped", () => {
    const outcome = verdictOf(
      mutation ?? {
        id: "",
        operator: "freeze",
        element: "",
        table: "Survey",
        install: "",
        remove: "",
      },
      { passed: new Set(["t1"]), flaky: new Set(), wroteTable: new Map() },
      mutant(["t1"]),
    );
    expect(outcome.verdict).toBe("unreached");
    expect(outcome.killedBy).toEqual([]);
  });

  test("a flaky test cannot kill, and a test that was already failing cannot either", () => {
    expect(
      verdictOf(
        mutation ?? {
          id: "",
          operator: "freeze",
          element: "",
          table: "Survey",
          install: "",
          remove: "",
        },
        clean(["t1"], ["t1"], ["t1"]),
        mutant(["t1"]),
      ).verdict,
    ).toBe("unreached");
    expect(
      verdictOf(
        mutation ?? {
          id: "",
          operator: "freeze",
          element: "",
          table: "Survey",
          install: "",
          remove: "",
        },
        clean(["t1"], []),
        mutant(["t1"]),
      ).verdict,
    ).toBe("unreached");
  });

  test("invalid when the operator itself raised, which is not the suite noticing", () => {
    const outcome = verdictOf(
      mutation ?? {
        id: "",
        operator: "freeze",
        element: "",
        table: "Survey",
        install: "",
        remove: "",
      },
      clean(["t1"]),
      mutant(["t1"], 'column "status" does not exist'),
    );
    expect(outcome.verdict).toBe("invalid");
  });
});
