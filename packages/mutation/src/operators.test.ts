import type { ColumnarElement, Element, RelationalElement } from "@qarth/alphabet";
import { describe, expect, test } from "bun:test";
import { divertFor, operatorFor } from "#src/operators.ts";
import { planMutations, verdictOf, type CleanRun, type MutantRun } from "#src/plan.ts";
import { triggerName } from "#src/sql.ts";

function columnar(overrides: Partial<ColumnarElement> & Pick<ColumnarElement, "subkind">): ColumnarElement {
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
    expect(operatorFor(columnar({ subkind: "boolean", values: ["false", "true"] })).mutation?.operator).toBe("freeze");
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
    const arms = [...(divertFor(element)?.install.matchAll(/THEN '([^']+)'/g) ?? [])].map((m) => m[1]);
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
    const { mutation } = operatorFor(columnar({ subkind: "nullable_fk", column: "createdBy", table: "Chart" }));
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
    const result = operatorFor(relational({ subkind: "fk_existence", derivedFrom: "rel:x:cardinality" }));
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
    columnar({ subkind: "boolean", id: "col:Survey.isDraft", column: "isDraft", values: ["false", "true"] }),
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

describe("every mutation carries a structured spec (round 04)", () => {
  // The in-memory arm cannot run SQL; it needs to know what to break as data.
  test("a columnar operator names its table, column and declared values, physically", () => {
    const element = columnar({ subkind: "enum" });
    expect(operatorFor(element).mutation?.spec).toEqual({
      operator: "freeze",
      table: "Survey",
      column: "status",
      values: ["draft", "inProgress", "paused"],
    });
    expect(divertFor(element)?.spec.operator).toBe("divert");
  });

  test("drop names the child table and the foreign key column, not the parent", () => {
    expect(operatorFor(relational()).mutation?.spec).toEqual({
      operator: "drop",
      table: "Response",
      column: "surveyId",
      values: ["zero", "one", "many"],
    });
  });

  test("the spec agrees with the trigger it describes", () => {
    for (const element of [columnar({ subkind: "enum" }), relational(), columnar({ subkind: "nullable_fk", column: "createdBy", table: "Chart" })]) {
      const m = operatorFor(element).mutation;
      expect(m?.spec.table).toBe(m?.table ?? "");
      expect(m?.install).toContain(`"${m?.spec.column ?? ""}"`);
    }
  });
});

describe("firing is reported only where the row changes (round 03)", () => {
  const fires = (install: string | undefined, id: string): boolean =>
    install?.includes(`pg_logical_emit_message(false, 'qarth.fired', '${id}')`) ?? false;

  test("freeze reports inside the guard that the application tried to move the value", () => {
    const m = operatorFor(columnar({ subkind: "enum" })).mutation;
    expect(fires(m?.install, "freeze:col:Survey.status")).toBe(true);
    const guard = m?.install.indexOf('IF NEW."status" IS DISTINCT FROM OLD."status" THEN') ?? -1;
    const report = m?.install.indexOf("pg_logical_emit_message") ?? -1;
    expect(guard).toBeGreaterThan(-1);
    expect(report).toBeGreaterThan(guard);
  });

  test("divert acts on INSERT, and on UPDATE only when this column is changing", () => {
    const install = divertFor(columnar({ subkind: "enum" }))?.install ?? "";
    expect(install).toContain(`IF NEW."status"::text IN ('draft', 'inProgress', 'paused') THEN`);
    expect(install).toContain("IF TG_OP = 'INSERT' THEN");
    expect(install).toContain('ELSIF NEW."status" IS DISTINCT FROM OLD."status" THEN');
    // no unconditional rotation outside the guards
    expect(install.split("\n").find((l) => l.startsWith('  NEW."status" :='))).toBeUndefined();
  });

  test("orphan and drop report only when the key is not already null", () => {
    const orphan = operatorFor(columnar({ subkind: "nullable_fk", column: "createdBy", table: "Chart" })).mutation;
    expect(orphan?.install).toMatch(/IF NEW\."createdBy" IS NOT NULL THEN\n\s+PERFORM pg_logical_emit_message/);
    const drop = operatorFor(relational()).mutation;
    expect(drop?.install).toMatch(/IF NEW\."surveyId" IS NOT NULL THEN\n\s+PERFORM pg_logical_emit_message/);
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
  const firedInBody = (tests: string[]): MutantRun["fired"] => ({ body: new Set(tests), fixture: new Set(), outside: 0 });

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
