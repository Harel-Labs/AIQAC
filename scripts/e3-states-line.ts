#!/usr/bin/env bun
/**
 * E3-4: the states-used-of-vocabulary line is on every E3 page.
 *
 * Risk 07 (implementation-status): under-coverage inflates E3 in the
 * flattering direction. The page must show the denominator the selected states
 * actually cover — and when no selection exists, it must say so rather than
 * stay silent, which is the same flattering direction.
 *
 * The E3 page is rendered text, never stored as a file, so the check verifies
 * the mechanism at its source: the renderer must emit the line for both the
 * measured and the withheld form, and the producer must carry the number.
 * A regression that drops the line fails here before it reaches a page.
 */
import { renderSensitivity, sensitivityBodySchema } from "@qarth/report";

export interface Violation {
  readonly rule: string;
  readonly where: string;
  readonly message: string;
}

export function checkE3StatesLine(
  fail: (where: string, rule: string, message: string) => void,
): void {
  const where = "packages/report/src/render.ts";

  const measured = sensitivityBodySchema.parse({
    target: "check",
    suite: "check",
    declared: {
      elements: 254,
      tables: 53,
      tablesWithTransitions: 51,
      byTable: [{ table: "Survey", mutations: 19, reachedBy: 0 }],
    },
    states: { declared: 48, anchorTables: 25, reachable: 0, elementsCovered: 12 },
    tests: {
      executed: 42,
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
      unreached: 50,
      anomalous: 0,
    },
    coverage: null,
    effects: { http: null, queue: null, filesystem: null },
    notes: [],
  });
  const measuredPage = renderSensitivity(measured);
  if (!/states cover\s+12 of 254\s+\/\/ alphabet elements/.test(measuredPage)) {
    fail(where, "e3-states-line", "the E3 page does not print the states-used-of-vocabulary line");
  }

  const withheld = sensitivityBodySchema.parse({ ...measured, states: null });
  const withheldPage = renderSensitivity(withheld);
  if (!/states cover\s+—\s+\/\/ not measured — needs a state selection/.test(withheldPage)) {
    fail(
      where,
      "e3-states-line",
      "a page with no state selection does not print the withheld form",
    );
  }
}
