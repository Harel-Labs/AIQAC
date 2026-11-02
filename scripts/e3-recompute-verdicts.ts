#!/usr/bin/env bun
/**
 * Recompute mutation verdicts from passes already on disk.
 *
 * A verdict is a function of three recorded things — the clean passes, the
 * mutant pass, and the rule — and only the rule is code. When the rule is
 * corrected, the suite does not need to run again: every mutant pass kept the
 * full outcome of every test, so the verdicts can be re-derived from evidence
 * that was captured before anyone knew which way the correction would cut.
 *
 * That ordering is the point. The first rule restricted kills to tests that had
 * written to the mutated table, which biased the result toward `escaped`; the
 * correction was made while the loop was still running, and applied here to
 * all of it at once rather than to whichever mutations happened to come after.
 *
 *   QARTH_TARGET=calcom bun run scripts/e3-recompute-verdicts.ts
 */
import { planMutations, verdictOf, type MutationOutcome } from "@qarth/mutation";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  cleanRunOf,
  failedAgainst,
  firedFor,
  loadPass,
  OUTPUT_DIR as OUT,
} from "./e3-pilot-pass.ts";
import { TARGET_CONFIG } from "./e3-targets.ts";
import { storeScope } from "./e3-pilot-store.ts";

const ROOT = join(import.meta.dir, "..");

const alphabet = JSON.parse(
  readFileSync(join(ROOT, `experimental/runs/${TARGET_CONFIG.alphabet}/alphabet.json`), "utf8"),
).body;
const plan = planMutations([...alphabet.columnar, ...alphabet.relational, ...alphabet.invariant]);

const cleanPasses = [1, 2, 3]
  .filter((i) => existsSync(join(OUT, `clean-${String(i)}.pass.json`)))
  .map((i) => loadPass(`clean-${String(i)}`));
const clean = cleanRunOf(cleanPasses);

// The loop chose mutations from clean-1 alone, in plan order; this reproduces
// that choice exactly, so mut-N is matched to the mutation that produced it.
const firstClean = cleanRunOf([loadPass("clean-1")]);
const chosen = plan.mutations.filter((m) => (firstClean.wroteTable.get(m.table)?.size ?? 0) > 0);

const outcomes: MutationOutcome[] = [];
let missing = 0;
for (const [index, mutation] of chosen.entries()) {
  const label = `mut-${String(index + 1)}`;
  if (!existsSync(join(OUT, `${label}.pass.json`))) {
    missing += 1;
    continue;
  }
  const pass = loadPass(label);
  const fired = firedFor(pass, mutation.id);
  if (fired === null) {
    // Round 03: reach is firing, and a pass recorded before triggers reported
    // firing carries no such signal. Treating its absence as "never fired"
    // would turn every old verdict into `unreached` — a result, invented.
    console.error(
      `${label} predates fired reporting; its verdicts cannot be recomputed under the round-03 rule — rerun the mutations`,
    );
    process.exit(1);
  }
  outcomes.push(
    verdictOf(mutation, clean, {
      mutation: mutation.id,
      failed: failedAgainst(clean, pass, TARGET_CONFIG.arm === "store" ? storeScope(OUT) : null),
      fired,
    }),
  );
}

const previous = existsSync(join(OUT, "mutations.json"))
  ? (
      JSON.parse(readFileSync(join(OUT, "mutations.json"), "utf8")) as {
        outcomes: MutationOutcome[];
      }
    ).outcomes
  : [];
const before = new Map(previous.map((o) => [o.mutation, o.verdict]));
const changed = outcomes.filter(
  (o) => before.has(o.mutation) && before.get(o.mutation) !== o.verdict,
);

writeFileSync(
  join(OUT, "mutations.json"),
  `${JSON.stringify({ planned: plan.mutations.length, inapplicable: plan.inapplicable.length, outcomes }, null, 2)}\n`,
);

const count = (v: string): number => outcomes.filter((o) => o.verdict === v).length;
console.log(
  `${String(outcomes.length)} verdicts recomputed · ${String(missing)} mutant passes missing`,
);
console.log(
  `killed ${String(count("killed"))} · escaped ${String(count("escaped"))} · unreached ${String(count("unreached"))} · invalid ${String(count("invalid"))}`,
);
console.log(`${String(changed.length)} verdicts changed by the corrected rule`);
for (const o of changed.slice(0, 20)) {
  console.log(`  ${o.mutation}: ${before.get(o.mutation) ?? "?"} → ${o.verdict}`);
}
