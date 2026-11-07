import { describe, expect, test } from "bun:test";
import { COVERAGE_GATE_BP, COVERAGE_GATE_MIN_ELEMENTS, coverageGateUnmet } from "#src/coverage.ts";
import { percent, sensitivityBodySchema, zoneOf, type SensitivityBody } from "#src/sensitivity.ts";

function body(coverage: SensitivityBody["coverage"]): SensitivityBody {
  return sensitivityBodySchema.parse({
    target: "formbricks",
    suite: "apps/web unit",
    declared: {
      elements: 254,
      tables: 53,
      tablesWithTransitions: 51,
      byTable: [{ table: "Survey", mutations: 19, reachedBy: 0 }],
    },
    states: { declared: 48, anchorTables: 25, reachable: 0, elementsCovered: 12 },
    tests: {
      executed: 100,
      outOfDomain: 40,
      stateCapable: 60,
      failed: 0,
      flaky: 0,
      unstableWriteSets: 0,
      runs: 3,
      mockedDataLayer: null,
    },
    writes: {
      wroteSomething: 30,
      crossedDeclaredBoundary: null,
      unattributable: 2,
      unexpressible: 0,
    },
    mutations: {
      planned: 200,
      applied: 100,
      invalid: 0,
      killed: 20,
      escaped: 30,
      unreached: 40,
      anomalous: 0,
    },
    effects: { http: null, queue: null, filesystem: null },
    coverage,
    notes: [],
  });
}

const withRelational = (used: number, inVocabulary = 127) =>
  body({
    byClass: [
      { class: "columnar", inVocabulary: 102, used: 28 },
      { class: "relational", inVocabulary, used },
      { class: "invariant", inVocabulary: 2, used: 2 },
    ],
  });

describe("R5's coverage gate", () => {
  test("the constants match the pre-registration", () => {
    expect(COVERAGE_GATE_BP).toBe(1000);
    expect(COVERAGE_GATE_MIN_ELEMENTS).toBe(5);
  });

  test("relational coverage under 10% makes the run uninterpretable", () => {
    // 12 of 127 is 9.45% — under the gate on the rate alone.
    const reading = zoneOf(withRelational(12));
    expect(reading.zone).toBe("uninterpretable");
    expect(reading.withheld.some((r) => r.includes("relational coverage"))).toBe(true);
  });

  test("fewer than 5 relational elements used makes it uninterpretable even at 100%", () => {
    // 4 of 4 is 100% — under the gate on the floor alone.
    const reading = zoneOf(withRelational(4, 4));
    expect(reading.zone).toBe("uninterpretable");
    expect(reading.withheld.some((r) => r.includes("relational coverage"))).toBe(true);
  });

  test("the gate passes at exactly the floor — 10% and 5 elements", () => {
    // 5 of 50 is exactly 10%, 5 elements used — both arms met.
    expect(zoneOf(withRelational(5, 50)).zone).not.toBe("uninterpretable");
  });

  test("a pooled figure would not have caught what the per-class one does", () => {
    // Pooled: 42 of 231 is 18.2% — comfortably over any pooled gate. Per class,
    // relational is 12 of 127 — under R5's. This is the 1.6% inside the 13.9%.
    const pooled = withRelational(12);
    const pooledCoverage = pooled.coverage;
    if (pooledCoverage === null) throw new Error("unreachable");
    const pooledTotal =
      pooledCoverage.byClass.reduce((sum, cls) => sum + cls.used, 0) /
      pooledCoverage.byClass.reduce((sum, cls) => sum + cls.inVocabulary, 0);
    expect(pooledTotal).toBeGreaterThan(0.1);
    expect(zoneOf(pooled).zone).toBe("uninterpretable");
  });

  test("coverage not measured withholds on its own reason, not the gate's", () => {
    const reading = zoneOf(body(null));
    expect(reading.zone).toBe("uninterpretable");
    expect(reading.withheld).toContain("coverage was not measured in this run (R5)");
  });

  test("the gate reads the relational class only", () => {
    // Columnar at 100% cannot carry a run whose relational arm is unmet.
    const reading = zoneOf(
      body({
        byClass: [
          { class: "columnar", inVocabulary: 102, used: 102 },
          { class: "relational", inVocabulary: 127, used: 2 },
          { class: "invariant", inVocabulary: 2, used: 2 },
        ],
      }),
    );
    expect(reading.zone).toBe("uninterpretable");
  });

  test("coverageGateUnmet returns null when coverage was not measured", () => {
    expect(coverageGateUnmet(null)).toBeNull();
    expect(coverageGateUnmet(withRelational(13).coverage)).toBe(false);
    expect(coverageGateUnmet(withRelational(12).coverage)).toBe(true);
  });

  test("a coverage block with no relational row is a different null than unmeasured", () => {
    const missing = body({
      byClass: [
        { class: "columnar", inVocabulary: 102, used: 28 },
        { class: "invariant", inVocabulary: 2, used: 2 },
      ],
    });
    expect(coverageGateUnmet(missing.coverage)).toBeNull();
    // The zone sentence must say the row is missing, not that nobody measured.
    const reading = zoneOf(missing);
    expect(reading.zone).toBe("uninterpretable");
    expect(reading.withheld).toContain(
      "coverage was measured but reports no relational class (R5)",
    );
    expect(reading.withheld).not.toContain("coverage was not measured in this run (R5)");
  });

  test("used may not exceed inVocabulary — the schema rejects a parser defect", () => {
    expect(() =>
      body({
        byClass: [
          { class: "columnar", inVocabulary: 102, used: 28 },
          { class: "relational", inVocabulary: 127, used: 200 },
          { class: "invariant", inVocabulary: 2, used: 2 },
        ],
      }),
    ).toThrow();
  });

  test("duplicate relational entries are judged by the worst, not the first", () => {
    const duplicated = body({
      byClass: [
        { class: "columnar", inVocabulary: 102, used: 28 },
        { class: "relational", inVocabulary: 127, used: 20 },
        { class: "relational", inVocabulary: 127, used: 2 },
        { class: "invariant", inVocabulary: 2, used: 2 },
      ],
    });
    // 20 of 127 passes the gate; 2 of 127 does not. The gate must see the 2.
    expect(coverageGateUnmet(duplicated.coverage)).toBe(true);
    expect(zoneOf(duplicated).zone).toBe("uninterpretable");
  });

  test("percent renders the gate's numbers without floating-point arithmetic", () => {
    expect(percent(COVERAGE_GATE_BP)).toBe("10.00%");
  });
});
