import { describe, expect, test } from "bun:test";
import { renderSensitivity } from "#src/render.ts";
import { percent, sensitivityBodySchema, zoneOf, type SensitivityBody } from "#src/sensitivity.ts";

function body(
  overrides: {
    tests?: Partial<SensitivityBody["tests"]>;
    writes?: Partial<SensitivityBody["writes"]>;
    mutations?: Partial<SensitivityBody["mutations"]>;
    coverage?: SensitivityBody["coverage"];
    states?: SensitivityBody["states"];
  } = {},
): SensitivityBody {
  return sensitivityBodySchema.parse({
    target: "formbricks",
    suite: "apps/web unit",
    declared: {
      elements: 254,
      tables: 53,
      tablesWithTransitions: 51,
      byTable: [{ table: "Survey", mutations: 19, reachedBy: 0 }],
    },
    states:
      overrides.states !== undefined
        ? overrides.states
        : { declared: 48, anchorTables: 25, reachable: 0, elementsCovered: 12 },
    tests: {
      executed: 100,
      outOfDomain: 40,
      stateCapable: 60,
      failed: 0,
      flaky: 0,
      unstableWriteSets: 0,
      runs: 3,
      mockedDataLayer: null,
      ...overrides.tests,
    },
    writes: {
      wroteSomething: 30,
      crossedDeclaredBoundary: null,
      unattributable: 2,
      unexpressible: 0,
      ...overrides.writes,
    },
    mutations: {
      planned: 200,
      applied: 100,
      invalid: 0,
      killed: 20,
      escaped: 30,
      unreached: 50,
      anomalous: 0,
      ...overrides.mutations,
    },
    coverage:
      overrides.coverage !== undefined
        ? overrides.coverage
        : {
            byClass: [
              { class: "columnar", inVocabulary: 102, used: 28 },
              { class: "relational", inVocabulary: 127, used: 13 },
              { class: "invariant", inVocabulary: 2, used: 2 },
            ],
          },
    effects: { http: null, queue: null, filesystem: null },
    notes: [],
  });
}

describe("the escape rate's denominator", () => {
  test("is the mutations that were reached — unreached is not in it", () => {
    const reading = zoneOf(body({ mutations: { killed: 20, escaped: 30, unreached: 40 } }));
    expect(reading.denominator).toBe(50);
    expect(percent(reading.escapeRate ?? 0)).toBe("60.00%");
  });

  test("a suite that reached nothing gets no rate at all, however green it was", () => {
    const reading = zoneOf(body({ mutations: { killed: 0, escaped: 0, unreached: 100 } }));
    expect(reading.escapeRate).toBeNull();
    expect(reading.zone).toBe("uninterpretable");
  });
});

describe("the zones, at their edges", () => {
  const rateOf = (escaped: number, killed: number): string =>
    zoneOf(body({ mutations: { killed, escaped, unreached: 0, applied: 100, invalid: 0 } })).zone;

  test("60% holds hard, a hair under is mixed", () => {
    expect(rateOf(60, 40)).toBe("thesis-holds");
    expect(rateOf(5999, 4001)).toBe("mixed");
  });

  test("30% is mixed, a hair under weakens the thesis", () => {
    expect(rateOf(30, 70)).toBe("mixed");
    expect(rateOf(2999, 7001)).toBe("thesis-weakened");
  });
});

describe("what withholds the headline", () => {
  test("a flaky rate over 10% — then nothing has been measured except noise", () => {
    const reading = zoneOf(body({ tests: { flaky: 11 } }));
    expect(reading.zone).toBe("uninterpretable");
    expect(reading.withheld[0]).toContain("flaky rate is 11.00%");
    expect(zoneOf(body({ tests: { flaky: 10 } })).zone).not.toBe("uninterpretable");
  });

  test("more than half of all mutations unreached — the instrument measured coverage", () => {
    const reading = zoneOf(
      body({ mutations: { applied: 49, invalid: 0, killed: 20, escaped: 29, unreached: 51 } }),
    );
    expect(reading.withheld.some((r) => r.includes("unreached"))).toBe(true);
  });

  test("the unreached share is taken over every mutation, not over the applied ones", () => {
    // 40 unreached against 60 applied is 40% of the 100 considered — under the
    // bound. Divided by the applied count it would read 66% and withhold a
    // headline the design says is publishable.
    const reading = zoneOf(
      body({ mutations: { applied: 60, invalid: 0, killed: 30, escaped: 30, unreached: 40 } }),
    );
    expect(reading.withheld).toEqual([]);
    expect(reading.escapeRate).toBe(5000);
  });

  test("an applied mutation that never fired is unreached once, not twice", () => {
    // Round 03: 152 applied, 108 of them never fired; 371 more never applied.
    // Considered is 29 + 13 + 479 = 521, not (152 - 2) + 479 = 629.
    const reading = zoneOf(
      body({
        mutations: {
          planned: 523,
          applied: 152,
          invalid: 0,
          anomalous: 2,
          killed: 29,
          escaped: 13,
          unreached: 479,
        },
      }),
    );
    expect(
      reading.withheld.some((r) => r.includes("479 of 521 mutations were unreached (91.94%)")),
    ).toBe(true);
  });

  test("fewer than 20 valid mutations", () => {
    const reading = zoneOf(
      body({ mutations: { applied: 25, invalid: 6, killed: 10, escaped: 9, unreached: 0 } }),
    );
    expect(reading.withheld[0]).toContain("19 valid mutations");
  });

  test("no unexpressible list — R4 says the same run or no number", () => {
    const reading = zoneOf(body({ writes: { unexpressible: null } }));
    expect(reading.zone).toBe("uninterpretable");
    expect(reading.withheld.some((r) => r.includes("R4"))).toBe(true);
  });

  test("every reason is given, not the first one found", () => {
    const reading = zoneOf(
      body({
        tests: { flaky: 50 },
        writes: { unexpressible: null },
        mutations: { applied: 10, invalid: 0, killed: 1, escaped: 1, unreached: 30 },
      }),
    );
    expect(reading.withheld).toHaveLength(4);
  });
});

describe("the declared surface", () => {
  test("says what the zeroes are zero of, beside what reached them", () => {
    const page = renderSensitivity(body());
    expect(page).toContain("declared surface");
    expect(page).toContain("alphabet elements");
    expect(page).toContain("Survey");
    // transitions and tests-reaching on one line is the map the design promises
    expect(page).toMatch(/Survey\s+19\s+0/);
  });

  test("prints the states beside how many the suite can reach", () => {
    const page = renderSensitivity(body());
    expect(page).toContain("declared states");
    expect(page).toContain("anchored on 25 tables");
    expect(page).toContain("states the suite can reach");
  });

  test("prints how many of the alphabet's elements the selected states cover (E3-4)", () => {
    const page = renderSensitivity(
      body({ states: { declared: 48, anchorTables: 25, reachable: 0, elementsCovered: 12 } }),
    );
    expect(page).toContain("states cover");
    expect(page).toMatch(/states cover\s+12 of 254\s+\/\/ alphabet elements/);
  });

  test("a page with no state selection prints the withheld form, not a fabricated count (E3-4)", () => {
    const page = renderSensitivity(body({ states: null }));
    expect(page).toMatch(/states cover\s+—\s+\/\/ not measured — needs a state selection/);
  });

  test("names the mocked bucket rather than folding it into out-of-domain", () => {
    const page = renderSensitivity(body({ tests: { mockedDataLayer: 100 } }));
    expect(page).toContain("data layer mocked");
    expect(page).toContain("replace it with a fake");
  });
});

describe("the page", () => {
  test("says a capable set was not measured rather than deriving it from what wrote", () => {
    const page = renderSensitivity(body({ tests: { outOfDomain: null, stateCapable: null } }));
    expect(page).toContain("not measured — needs layer 1");
    expect(page).toContain("layer 2 — of all executed");
  });

  test("prints out-of-domain above the denominator, never inside it", () => {
    const page = renderSensitivity(body());
    expect(page.indexOf("out of domain")).toBeLessThan(page.indexOf("state-capable"));
    expect(page).toContain("no claim made");
  });

  test("never prints the escape rate without unreached beside it", () => {
    const page = renderSensitivity(
      body({ mutations: { killed: 20, escaped: 30, unreached: 10, applied: 60 } }),
    );
    const rateLine = page.split("\n").findIndex((l) => l.startsWith("ESCAPE RATE:"));
    expect(page.split("\n")[rateLine + 1]).toContain("unreached");
  });

  test("withholds the number, with its reasons, rather than printing it beside a gap", () => {
    const page = renderSensitivity(body({ writes: { unexpressible: null } }));
    expect(page).toContain("ESCAPE RATE: withheld");
    expect(page).toContain("R4");
    expect(page).not.toMatch(/ESCAPE RATE: \d/);
  });

  test("a withheld headline still shows the reached-set rate, labelled and beside unreached", () => {
    const page = renderSensitivity(
      body({
        mutations: {
          planned: 523,
          applied: 152,
          invalid: 0,
          killed: 28,
          escaped: 124,
          unreached: 371,
        },
      }),
    );
    expect(page).toContain("ESCAPE RATE: withheld");
    expect(page).toContain(
      "among reached only — not a headline: 81.58% (124 of 152 escaped), beside 371 unreached",
    );
  });

  test("an unobserved channel prints as unobserved, never as zero", () => {
    const page = renderSensitivity(body());
    expect(page).toContain("no observer in this run");
    expect(page).not.toMatch(/http\s+0/);
  });

  test("renders the same bytes from the same artifact", () => {
    expect(renderSensitivity(body())).toBe(renderSensitivity(body()));
  });
});

describe("percent", () => {
  test("renders basis points without floating-point arithmetic", () => {
    expect(percent(1779)).toBe("17.79%");
    expect(percent(10000)).toBe("100.00%");
    expect(percent(5)).toBe("0.05%");
    expect(percent(0)).toBe("0.00%");
  });
});
