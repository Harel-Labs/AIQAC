import type { ColumnarElement, Element, RelationalElement } from "@qarth/alphabet";
import { describe, expect, test } from "bun:test";
import { divertFor, operatorFor } from "#src/operators.ts";
import { planMutations, verdictOf, type CleanRun, type MutantRun } from "#src/plan.ts";
import { triggerName } from "#src/sql.ts";

function columnar(
  overrides: Partial<ColumnarElement> & Pick<ColumnarElement, "subkind">,
): ColumnarElement {
  return {
    id: `col:${overrides.table ?? "Survey"}.${overrides.column ?? "status"}`,
    source: "schema.prisma",
    derivedFrom: null,
    kind: "columnar",
    table: "Survey",
    column: "status",
    values: ["draft", "inProgress", "paused"],
    thresholdProvenance: "none",
    thresholdRef: null,
    ...overrides,
  };
}

function relational(overrides: Partial<RelationalElement> = {}): RelationalElement {
  return {
    id: "rel:Survey.id<-Response.surveyId:cardinality",
    source: "schema.prisma",
    derivedFrom: null,
    kind: "relational",
    subkind: "fk_cardinality",
    childTable: "Response",
    childColumn: "surveyId",
    parentTable: "Survey",
    parentColumn: "id",
    values: ["zero", "one", "many"],
    ...overrides,
  };
}

describe("freeze", () => {
  test("pins an enum to its prior value on update, and nothing else", () => {
    const { mutation } = operatorFor(columnar({ subkind: "enum" }));
    expect(mutation?.operator).toBe("freeze");
    expect(mutation?.install).toContain('NEW."status" := OLD."status";');
    expect(mutation?.install).toContain('BEFORE UPDATE ON "Survey" FOR EACH ROW');
    expect(mutation?.install).not.toContain("BEFORE INSERT");
  });

  test("attacks a boolean the same way, because a flag that stops flipping is the same defect", () => {
    expect(
      operatorFor(columnar({ subkind: "boolean", values: ["false", "true"] })).mutation?.operator,
    ).toBe("freeze");
  });

  test("names a numeric pin `stale`, because the report says a different thing about it", () => {
    expect(operatorFor(columnar({ subkind: "numeric" })).mutation?.operator).toBe("stale");
  });
});

describe("divert", () => {
  test("rotates through the declared values in declaration order, wrapping", () => {
    const mutation = divertFor(columnar({ subkind: "enum" }));
    expect(mutation?.install).toContain("WHEN 'draft' THEN 'inProgress'");
    expect(mutation?.install).toContain("WHEN 'inProgress' THEN 'paused'");
    expect(mutation?.install).toContain("WHEN 'paused' THEN 'draft'");
  });

  test("stays inside the domain — every arm is a value the schema declared", () => {
    const element = columnar({ subkind: "enum" });
    const arms = [...(divertFor(element)?.install.matchAll(/THEN '([^']+)'/g) ?? [])].map(
      (m) => m[1],
    );
    expect(new Set(arms)).toEqual(new Set(element.values));
  });

  test("leaves a value it has never heard of alone rather than nulling it", () => {
    expect(divertFor(columnar({ subkind: "enum" }))?.install).toContain('ELSE NEW."status"::text');
  });

  test("has nothing to rotate on a boolean or a one-value enum", () => {
    expect(divertFor(columnar({ subkind: "boolean" }))).toBeNull();
    expect(divertFor(columnar({ subkind: "enum", values: ["only"] }))).toBeNull();
  });
});

describe("orphan and drop", () => {
  test("orphan nulls a foreign key the schema already says may be null", () => {
    const { mutation } = operatorFor(
      columnar({ subkind: "nullable_fk", column: "createdBy", table: "Chart" }),
    );
    expect(mutation?.operator).toBe("orphan");
    expect(mutation?.install).toContain('NEW."createdBy" := NULL;');
    expect(mutation?.install).toContain('BEFORE INSERT ON "Chart"');
  });

  test("drop suppresses only the insert that carries the edge", () => {
    const { mutation } = operatorFor(relational());
    expect(mutation?.operator).toBe("drop");
    expect(mutation?.table).toBe("Response");
    expect(mutation?.install).toContain('IF NEW."surveyId" IS NOT NULL THEN');
    expect(mutation?.install).toContain("RETURN NULL;");
  });
});

describe("what gets no operator, and says so", () => {
  test("a derived element, because mutating both counts one transition twice", () => {
    const result = operatorFor(
      relational({ subkind: "fk_existence", derivedFrom: "rel:x:cardinality" }),
    );
    expect(result.mutation).toBeNull();
    expect(result.inapplicable[0]?.reason).toContain("derived from");
  });

  test("an enum_set member, which has no next declared value", () => {
    const result = operatorFor(columnar({ subkind: "enum_set", values: ["absent", "present"] }));
    expect(result.mutation).toBeNull();
    expect(result.inapplicable[0]?.reason).toContain("enum_set");
  });

  test("an invariant, which is a rule across columns rather than a value", () => {
    const invariant: Element = {
      id: "inv:Survey.check_xor",
      source: "schema.prisma",
      derivedFrom: null,
      kind: "invariant",
      subkind: "check_xor",
      table: "Survey",
      columns: ["a", "b"],
      expression: "num_nonnulls(a, b) = 1",
      values: ["a", "b"],
    };
    expect(operatorFor(invariant).mutation).toBeNull();
    expect(operatorFor(invariant).inapplicable[0]?.reason).toContain("has not designed");
  });
});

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
