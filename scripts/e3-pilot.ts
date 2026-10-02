#!/usr/bin/env bun
/**
 * E3's pilot harness: how many passes to take, and what they mean together.
 *
 * Layers 2 and 4 of the design come out of this — write density per test, and
 * the flakiness bound taken over R identical runs. Layer 3 uses it twice: once
 * clean, once per mutation.
 *
 *   bun run scripts/e3-pilot.ts run <label>       one pass, artifacts under .qarth/e3/
 *   bun run scripts/e3-pilot.ts clean <R>         R identical passes, then the flakiness bound
 *   bun run scripts/e3-pilot.ts mutate <n>        n mutations, each a pass, against the clean baseline
 *   bun run scripts/e3-pilot.ts mutate-one <id>  one mutation by id, to re-check a verdict
 *   bun run scripts/e3-pilot.ts report            render suite-sensitivity from what is on disk
 *
 * Reading the declared alphabet lives in e3-alphabet.ts, comparing passes
 * already on disk lives in e3-pass-analysis.ts, and rendering the final report
 * lives in e3-report.ts — this file only decides which passes to take.
 */
import { verdictOf, type MutationOutcome } from "@qarth/mutation";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { alphabetElements } from "./e3-alphabet.ts";
import { cleanRunOf, failedAgainst, loadPass } from "./e3-pass-analysis.ts";
import { OUTPUT_DIR as OUT, psql, runPass } from "./e3-pilot-pass.ts";
import { renderReport } from "./e3-report.ts";

const [command, argument] = process.argv.slice(2);

if (command === "run") {
  await runPass(argument ?? "once");
} else if (command === "clean") {
  const runs = Number(argument ?? "3");
  for (let i = 1; i <= runs; i += 1) {
    await runPass(`clean-${String(i)}`);
  }
  const passes = Array.from({ length: runs }, (_, i) => loadPass(`clean-${String(i + 1)}`));
  const clean = cleanRunOf(passes);
  console.log(
    `\nflaky across ${String(runs)} runs: ${String(clean.flaky.size)} of ${String(passes[0]?.tests.length ?? 0)}`,
  );
  console.log(`tables written by any test: ${String(clean.wroteTable.size)}`);
} else if (command === "mutate") {
  const limit = Number(argument ?? "0");
  const plan = alphabetElements();
  const passes = [loadPass("clean-1")];
  const clean = cleanRunOf(passes);
  const reachable = plan.mutations.filter((m) => (clean.wroteTable.get(m.table)?.size ?? 0) > 0);
  const chosen = limit > 0 ? reachable.slice(0, limit) : reachable;
  console.log(
    `${String(plan.mutations.length)} planned · ${String(reachable.length)} reach a table some test wrote · applying ${String(chosen.length)}`,
  );

  const outcomes: MutationOutcome[] = [];
  for (const [index, mutation] of chosen.entries()) {
    let applyError: string | undefined;
    try {
      await psql(mutation.install);
    } catch (error) {
      applyError = error instanceof Error ? error.message.slice(0, 200) : String(error);
    }
    const label = `mut-${String(index + 1)}`;
    const pass = applyError === undefined ? await runPass(label) : null;
    try {
      await psql(mutation.remove);
    } catch {
      /* removal of something that never applied */
    }
    const failed = pass === null ? new Set<string>() : failedAgainst(clean, pass);
    outcomes.push(
      verdictOf(
        mutation,
        clean,
        applyError === undefined
          ? { mutation: mutation.id, failed }
          : { mutation: mutation.id, failed, applyError },
      ),
    );
    console.log(`  ${mutation.id} → ${outcomes[outcomes.length - 1]?.verdict ?? ""}`);
  }
  writeFileSync(
    join(OUT, "mutations.json"),
    `${JSON.stringify({ planned: plan.mutations.length, inapplicable: plan.inapplicable.length, outcomes }, null, 2)}\n`,
  );
} else if (command === "mutate-one") {
  // One mutation by id, under its own label — for re-checking a single verdict
  // after the harness changed, without rerunning the whole loop.
  const mutation = alphabetElements().mutations.find((m) => m.id === argument);
  if (mutation === undefined) {
    throw new Error(`no planned mutation ${argument ?? "(none given)"}`);
  }
  await psql(mutation.install);
  try {
    const pass = await runPass(`recheck-${mutation.operator}`);
    const clean = cleanRunOf([1, 2, 3].map((i) => loadPass(`clean-${String(i)}`)));
    const outcome = verdictOf(mutation, clean, {
      mutation: mutation.id,
      failed: failedAgainst(clean, pass),
    });
    console.log(
      `${mutation.id} → ${outcome.verdict} · ${String(outcome.killedBy.length)} killers · ${String(pass.brokenMarkers.length)} broken markers`,
    );
  } finally {
    await psql(mutation.remove);
  }
} else if (command === "report") {
  renderReport();
} else {
  console.error(
    "usage: e3-pilot.ts run <label> | clean <R> | mutate <n> | mutate-one <id> | report",
  );
  process.exit(1);
}
