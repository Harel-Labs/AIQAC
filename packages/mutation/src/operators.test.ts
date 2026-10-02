import type { Element } from "@qarth/alphabet";
import { describe, expect, test } from "bun:test";
import { columnar, relational } from "#src/elements.test-support.ts";
import { divertFor, operatorFor } from "#src/operators.ts";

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
