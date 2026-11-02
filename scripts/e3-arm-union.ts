#!/usr/bin/env bun
/**
 * Per declared element, which arm observed a transition on it being exercised:
 * the Postgres arm, the in-memory store arm, both, or neither (E3 round 04 §07).
 *
 * "Neither" is the only honest meaning of "never exercised". Round 03 printed
 * "the suite exercises 8%" from one arm alone; this is what replaces it. The
 * two arms' escape rates are never merged — different suites against different
 * stores — only their reach is unioned, element by element.
 *
 *   bun run scripts/e3-arm-union.ts <wal-run-dir> <store-run-dir>
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

interface Outcome {
  readonly mutation: string;
  readonly verdict: string;
}

const [walDir, storeDir] = process.argv.slice(2);
if (walDir === undefined || storeDir === undefined) {
  console.error("usage: e3-arm-union.ts <wal-run-dir> <store-run-dir>");
  process.exit(1);
}

/** The element a mutation attacks: everything after the operator. */
const elementOf = (mutationId: string): string => mutationId.slice(mutationId.indexOf(":") + 1);

const plan: { id: string }[] = JSON.parse(
  readFileSync(join(walDir, "mutation-plan.json"), "utf8"),
).mutations;
const elements = [...new Set(plan.map((m) => elementOf(m.id)))].sort();

const reachedIn = (dir: string): Set<string> => {
  const outcomes: Outcome[] = JSON.parse(
    readFileSync(join(dir, "mutations.json"), "utf8"),
  ).outcomes;
  return new Set(
    outcomes
      .filter((o) => o.verdict === "killed" || o.verdict === "escaped")
      .map((o) => elementOf(o.mutation)),
  );
};
const wal = reachedIn(walDir);
const store = reachedIn(storeDir);

const both = elements.filter((e) => wal.has(e) && store.has(e));
const walOnly = elements.filter((e) => wal.has(e) && !store.has(e));
const storeOnly = elements.filter((e) => store.has(e) && !wal.has(e));
const neither = elements.filter((e) => !wal.has(e) && !store.has(e));
const pct = (n: number): string => `${((n / elements.length) * 100).toFixed(2)}%`;

console.log(`${String(elements.length)} declared elements carrying a mutation`);
console.log(`  both arms     ${String(both.length).padStart(4)}  ${pct(both.length)}`);
console.log(`  Postgres only ${String(walOnly.length).padStart(4)}  ${pct(walOnly.length)}`);
console.log(`  store only    ${String(storeOnly.length).padStart(4)}  ${pct(storeOnly.length)}`);
console.log(
  `  neither       ${String(neither.length).padStart(4)}  ${pct(neither.length)}   ← never exercised, by either arm`,
);
console.log(
  `\nobserved by the store arm and not by Postgres:\n  ${storeOnly.join("\n  ") || "(none)"}`,
);
