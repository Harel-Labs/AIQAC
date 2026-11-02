/**
 * What recorded passes say, judged — pure functions of evidence already on
 * disk, so a corrected rule can be re-applied without running anything.
 */
import type { CleanRun, Fired } from "@qarth/mutation";
import type { PassResult } from "./e3-pilot-pass.ts";

/**
 * Where one mutation fired in a pass, as the verdict reads it. Null when the
 * pass predates fired reporting: reach cannot be decided, and pretending it was
 * "never fired" would turn every old verdict into `unreached`.
 */
export function firedFor(pass: PassResult, mutationId: string): Fired | null {
  if (pass.fired === undefined) {
    return null;
  }
  const mine = pass.fired.filter((f) => f.mutation === mutationId);
  return {
    body: new Set(
      mine.filter((f) => f.span === "body" && f.testId !== null).map((f) => f.testId ?? ""),
    ),
    fixture: new Set(
      mine
        .filter((f) => f.span !== null && f.span !== "body" && f.testId !== null)
        .map((f) => f.testId ?? ""),
    ),
    outside: mine.filter((f) => f.testId === null).length,
  };
}

/**
 * Clean-passing tests that did not pass this time.
 *
 * `scope` is the set of tests the pass was asked to run, when it ran fewer than
 * the clean passes did: a store-arm mutation pass runs only the files that
 * built the store, and a test it never ran did not fail. A test inside the
 * scope that is missing from the pass did.
 */
export function failedAgainst(
  clean: CleanRun,
  pass: PassResult,
  scope: ReadonlySet<string> | null = null,
): Set<string> {
  const passed = new Set(pass.tests.filter((t) => t.state === "pass").map((t) => t.id));
  return new Set(
    [...clean.passed].filter((id) => (scope === null || scope.has(id)) && !passed.has(id)),
  );
}

/**
 * What several identical passes say together: who passed every time, whose
 * outcome moved, and which tables each test wrote.
 */
export function cleanRunOf(passes: readonly PassResult[]): CleanRun & { flaky: Set<string> } {
  const states = new Map<string, Set<string>>();
  const writeSets = new Map<string, Set<string>>();
  for (const pass of passes) {
    for (const test of pass.tests) {
      const seen = states.get(test.id) ?? new Set<string>();
      seen.add(test.state);
      states.set(test.id, seen);
    }
    for (const write of pass.writesByTest) {
      const seen = writeSets.get(write.testId) ?? new Set<string>();
      seen.add(`${write.tables.join(",")}|${String(write.bodyRows)}`);
      writeSets.set(write.testId, seen);
    }
  }
  const flaky = new Set([...states].filter(([, seen]) => seen.size > 1).map(([id]) => id));
  const passed = new Set(
    [...states].filter(([, seen]) => seen.size === 1 && seen.has("pass")).map(([id]) => id),
  );
  const wroteTable = new Map<string, Set<string>>();
  for (const pass of passes) {
    for (const write of pass.writesByTest) {
      for (const table of write.tables) {
        const tests = wroteTable.get(table) ?? new Set<string>();
        tests.add(write.testId);
        wroteTable.set(table, tests);
      }
    }
  }
  return { passed, flaky, wroteTable };
}
