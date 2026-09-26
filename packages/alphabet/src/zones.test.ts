import { describe, expect, test } from "bun:test";
import type { Census } from "#src/elements.ts";
import { elementCountZone, extractionDiagnostics, survivalZone } from "#src/zones.ts";

function census(overrides: Partial<Census> = {}): Census {
  return {
    tables: 10,
    columns: 100,
    enumTypes: 5,
    enumColumns: 5,
    booleanColumns: 5,
    foreignKeyColumns: 0,
    nullableForeignKeyColumns: 0,
    numericColumns: 0,
    listColumns: 0,
    numericWithDeclaredThreshold: 0,
    migrationsRead: 1,
    survivingColumns: 10,
    survivingColumnRatio: 1000,
    columnarElements: 10,
    relationalElements: 20,
    invariantElements: 1,
    totalElements: 31,
    independentElements: 31,
    checkConstraints: 0,
    checkConstraintsThatAreThresholds: 0,
    unreadableNotes: 0,
    observationNotes: 0,
    ...overrides,
  };
}

describe("zones", () => {
  test("survival bands are the ones written before the data", () => {
    expect(survivalZone(999).verdict).toBe("good");
    expect(survivalZone(1000).verdict).toBe("mid");
    expect(survivalZone(1779).verdict).toBe("mid"); // documenso
    expect(survivalZone(2500).verdict).toBe("mid");
    expect(survivalZone(2501).verdict).toBe("bad");
  });

  test("element-count bands likewise", () => {
    expect(elementCountZone(229).verdict).toBe("good"); // documenso
    expect(elementCountZone(399).verdict).toBe("good");
    expect(elementCountZone(400).verdict).toBe("mid");
    expect(elementCountZone(1500).verdict).toBe("mid");
    expect(elementCountZone(1501).verdict).toBe("bad");
  });
});

describe("extractionDiagnostics", () => {
  test("flags the flat alphabet — the n8n signature", () => {
    // 58 surviving columns, 58 total elements, nothing relational. Both metrics
    // equal means every surviving column yielded exactly one element, which is
    // what an extractor with 151 unresolved relations looks like.
    const found = extractionDiagnostics(
      census({
        survivingColumns: 58,
        columnarElements: 58,
        relationalElements: 0,
        invariantElements: 0,
        totalElements: 58,
        independentElements: 58,
      }),
    );
    expect(found.map((d) => d.code)).toContain("flat-alphabet");
  });

  test("does not flag a healthy alphabet", () => {
    // documenso: 87 surviving columns, 229 elements.
    const found = extractionDiagnostics(
      census({
        survivingColumns: 87,
        columnarElements: 101,
        relationalElements: 126,
        invariantElements: 2,
        totalElements: 229,
        independentElements: 165,
      }),
    );
    expect(found.map((d) => d.code)).not.toContain("flat-alphabet");
  });

  test("flags foreign keys that produced no relational elements", () => {
    const found = extractionDiagnostics(census({ foreignKeyColumns: 63, relationalElements: 0 }));
    expect(found.map((d) => d.code)).toContain("unresolved-relations");
  });

  test("flags numerics with no declared boundary — only when we looked", () => {
    const found = extractionDiagnostics(
      census({ numericColumns: 79, checkConstraintsThatAreThresholds: 0, migrationsRead: 163 }),
    );
    expect(found.map((d) => d.code)).toContain("no-declared-thresholds");
  });

  test("says `unchecked`, not `none`, when no migrations were read", () => {
    // n8n fired `no-declared-thresholds` for 81 numeric columns while its
    // TypeScript migrations were never parsed at all. A gap in our reading was
    // being reported as a property of the target — the empty-versus-unreadable
    // confusion, inside a check written to catch that class of mistake.
    const found = extractionDiagnostics(
      census({ numericColumns: 81, checkConstraintsThatAreThresholds: 0, migrationsRead: 0 }),
    );
    expect(found.map((d) => d.code)).toContain("thresholds-unchecked");
    expect(found.map((d) => d.code)).not.toContain("no-declared-thresholds");
  });

  test("stays silent on an empty alphabet rather than crying flat", () => {
    // Zero elements is a different finding and has its own reporting path.
    const found = extractionDiagnostics(
      census({
        survivingColumns: 0,
        columnarElements: 0,
        relationalElements: 0,
        invariantElements: 0,
        totalElements: 0,
        independentElements: 0,
      }),
    );
    expect(found.map((d) => d.code)).not.toContain("flat-alphabet");
  });
});
