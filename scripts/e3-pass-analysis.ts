#!/usr/bin/env bun
/**
 * What several pass results already on disk say together: who passed every
 * time, whose outcome moved under a mutation, and which tables each test
 * wrote. Reads back what `runPass` (e3-pilot-pass.ts) already recorded —
 * nothing here touches docker, postgres, or the target's suite.
 */
import type { CleanRun } from "@qarth/mutation";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OUTPUT_DIR as OUT, type PassResult } from "./e3-pilot-pass.ts";

export function loadPass(label: string): PassResult {
  return JSON.parse(readFileSync(join(OUT, `${label}.pass.json`), "utf8"));
}

/**
 * Tests that passed clean and do not pass under the mutation — including the
 * ones that vanished.
 *
 * A mutation that breaks a `beforeAll` takes its whole file down, and those
 * tests never reach the outcome log. Counting only logged failures scored such
 * a mutation `escaped` while CI was red. The clean runs are deterministic (the
 * same tests, every time), so a test missing from a mutant pass is missing
 * because of the mutation.
 */
export function failedAgainst(clean: CleanRun, pass: PassResult): Set<string> {
  const passed = new Set(pass.tests.filter((t) => t.state === "pass").map((t) => t.id));
  return new Set([...clean.passed].filter((id) => !passed.has(id)));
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
