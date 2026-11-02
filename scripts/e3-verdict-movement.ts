#!/usr/bin/env bun
/**
 * Verdict movement between two rounds of one target, and the operator claim's
 * fate under the rule E3 round 03 pre-registered.
 *
 *   bun run scripts/e3-verdict-movement.ts <before-dir> <after-dir>
 *
 * The rule (e3-round-03-plan §06), fixed and pushed before the rerun:
 *   over reached mutations only (killed + escaped),
 *   value = freeze + divert + stale, row = drop + orphan;
 *   stands       value >= 15 and row >= 10 reached, and the row kill rate
 *                exceeds the value kill rate by 20 points or more
 *   unsupported  either floor not met
 *   withdrawn    both floors met, gap under 20 points
 *
 * It is evaluated here by code, not read off a table, so the verdict on the
 * claim is as mechanical as the verdicts it is made of.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

interface Outcome {
  readonly mutation: string;
  readonly verdict: string;
  readonly unreachedBecause?: string;
}

const [beforeDir, afterDir] = process.argv.slice(2);
if (beforeDir === undefined || afterDir === undefined) {
  console.error("usage: e3-verdict-movement.ts <before-dir> <after-dir>");
  process.exit(1);
}

const load = (dir: string): Outcome[] =>
  JSON.parse(readFileSync(join(dir, "mutations.json"), "utf8")).outcomes;
const before = new Map(load(beforeDir).map((o) => [o.mutation, o]));
const after = load(afterDir);
const operatorOf = (id: string): string => id.split(":")[0] ?? "?";
const label = (o: Outcome | undefined): string =>
  o === undefined
    ? "absent"
    : o.unreachedBecause === undefined
      ? o.verdict
      : `${o.verdict} (${o.unreachedBecause})`;

console.log("verdict movement, round 02 → round 03\n");
const operators = [...new Set(after.map((o) => operatorOf(o.mutation)))].sort();
for (const op of operators) {
  const moves = new Map<string, number>();
  for (const o of after.filter((x) => operatorOf(x.mutation) === op)) {
    const key = `${before.get(o.mutation)?.verdict ?? "absent"} → ${o.verdict}`;
    moves.set(key, (moves.get(key) ?? 0) + 1);
  }
  const parts = [...moves].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${String(n)}`);
  console.log(`  ${op.padEnd(7)} ${parts.join(" · ")}`);
}

const moved = after.filter((o) => before.get(o.mutation)?.verdict !== o.verdict);
console.log(`\n${String(moved.length)} of ${String(after.length)} verdicts moved`);
for (const o of moved) {
  console.log(`  ${o.mutation}: ${label(before.get(o.mutation))} → ${label(o)}`);
}

// The operator claim, by the pre-registered rule.
const reached = after.filter((o) => o.verdict === "killed" || o.verdict === "escaped");
const group = (ops: readonly string[]): { reached: number; killed: number } => {
  const mine = reached.filter((o) => ops.includes(operatorOf(o.mutation)));
  return { reached: mine.length, killed: mine.filter((o) => o.verdict === "killed").length };
};
const value = group(["freeze", "divert", "stale"]);
const row = group(["drop", "orphan"]);
const rate = (g: { reached: number; killed: number }): number =>
  g.reached === 0 ? 0 : (g.killed / g.reached) * 100;
const gap = rate(row) - rate(value);
const floors = value.reached >= 15 && row.reached >= 10;
const verdict = !floors ? "unsupported" : gap >= 20 ? "stands" : "withdrawn";

console.log('\n"catches missing rows, not wrong values" — e3-round-03-plan §06');
console.log(
  `  value mutations reached ${String(value.reached)} (floor 15) · killed ${String(value.killed)} · kill rate ${rate(value).toFixed(1)}%`,
);
console.log(
  `  row mutations reached   ${String(row.reached)} (floor 10) · killed ${String(row.killed)} · kill rate ${rate(row).toFixed(1)}%`,
);
console.log(`  gap ${gap.toFixed(1)} points (needs 20) → ${verdict}`);
for (const op of ["freeze", "divert", "stale", "drop", "orphan"]) {
  const g = group([op]);
  if (g.reached > 0) {
    console.log(
      `    ${op.padEnd(7)} reached ${String(g.reached).padStart(3)} · killed ${String(g.killed).padStart(3)} · ${rate(g).toFixed(1)}%`,
    );
  }
}
