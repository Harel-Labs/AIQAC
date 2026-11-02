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
 */
import { verdictOf, type MutationOutcome } from "@qarth/mutation";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  cleanRunOf,
  failedAgainst,
  firedFor,
  loadPass,
  OUTPUT_DIR as OUT,
  psql,
  runPass,
  type PassResult,
} from "./e3-pilot-pass.ts";
import { TARGET_CONFIG } from "./e3-targets.ts";
import { alphabetElements, report } from "./e3-pilot-report.ts";
import { storeScope } from "./e3-pilot-store.ts";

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
  // Every clean pass, not only the first: a test flaky across runs 2 and 3
  // must not decide a kill here either. Round 02's loop read clean-1 alone.
  const clean = allClean();
  const candidates = plan.mutations.filter((m) => (clean.wroteTable.get(m.table)?.size ?? 0) > 0);
  const chosen = limit > 0 ? candidates.slice(0, limit) : candidates;
  console.log(
    `${String(plan.mutations.length)} planned · ${String(candidates.length)} candidates on a written table · applying ${String(chosen.length)}`,
  );

  const outcomes: MutationOutcome[] = [];
  for (const [index, mutation] of chosen.entries()) {
    const label = `mut-${String(index + 1)}`;
    // Resumable: a pass already on disk for this exact mutation is reused. A
    // kill mid-loop once discarded 122 good passes, because verdicts were only
    // written at the end. The sidecar names the mutation, so a pass is never
    // reused for a different one if the candidate list moved.
    const idFile = join(OUT, `${label}.mutation`);
    if (existsSync(join(OUT, `${label}.pass.json`)) && existsSync(idFile)) {
      if (readFileSync(idFile, "utf8").trim() !== mutation.id) {
        throw new Error(
          `${label} on disk belongs to another mutation — refusing to resume over it`,
        );
      }
      const outcome = judge(mutation, clean, loadPass(label), undefined);
      outcomes.push(outcome);
      console.log(`  ${mutation.id} → ${outcome.verdict} (from disk)`);
      continue;
    }
    const { pass, applyError } = await applyAndRun(mutation, label);
    writeFileSync(idFile, `${mutation.id}\n`);
    const outcome = judge(mutation, clean, pass, applyError);
    outcomes.push(outcome);
    console.log(
      `  ${mutation.id} → ${outcome.verdict}${outcome.unreachedBecause === undefined ? "" : ` (${outcome.unreachedBecause})`}`,
    );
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
  const { pass, applyError } = await applyAndRun(mutation, `recheck-${mutation.operator}`);
  if (pass === null) {
    console.log(`${mutation.id} → invalid · ${applyError ?? ""}`);
  } else {
    const outcome = judge(mutation, allClean(), pass, undefined);
    console.log(
      `${mutation.id} → ${outcome.verdict}${outcome.unreachedBecause === undefined ? "" : ` (${outcome.unreachedBecause})`} · ` +
        `${String(outcome.killedBy.length)} killers · ${String(pass.fired?.filter((f) => f.mutation === mutation.id).length ?? 0)} fires · ` +
        `${String(pass.brokenMarkers.length)} broken markers`,
    );
  }
} else if (command === "report") {
  report();
} else {
  console.error(
    "usage: e3-pilot.ts run <label> | clean <R> | mutate <n> | mutate-one <id> | report",
  );
  process.exit(1);
}

function allClean(): ReturnType<typeof cleanRunOf> {
  return cleanRunOf(
    [1, 2, 3]
      .filter((i) => existsSync(join(OUT, `clean-${String(i)}.pass.json`)))
      .map((i) => loadPass(`clean-${String(i)}`)),
  );
}

function judge(
  mutation: ReturnType<typeof alphabetElements>["mutations"][number],
  clean: ReturnType<typeof cleanRunOf>,
  pass: PassResult | null,
  applyError: string | undefined,
): MutationOutcome {
  const none = { body: new Set<string>(), fixture: new Set<string>(), outside: 0 };
  if (pass === null) {
    return verdictOf(mutation, clean, {
      mutation: mutation.id,
      failed: new Set(),
      fired: none,
      applyError: applyError ?? "no pass",
    });
  }
  const fired = firedFor(pass, mutation.id);
  if (fired === null) {
    throw new Error(
      `${pass.label} has no fired record — it predates round 03 and cannot decide reach`,
    );
  }
  return verdictOf(mutation, clean, {
    mutation: mutation.id,
    failed: failedAgainst(clean, pass, TARGET_CONFIG.arm === "store" ? storeScope(OUT) : null),
    fired,
  });
}

/**
 * Apply one mutation, take one pass, and leave nothing behind — per arm.
 *
 * wal:   a trigger installed in the sandbox, refused if one is already there
 *        (a kill cannot be caught, so a trigger can outlive its run), and
 *        removed even when the pass throws.
 * store: nothing to install; the spec travels to the store shim in the pass's
 *        environment and dies with the process. Only the files that built the
 *        store in clean-1 run — the rule e3-round-04-plan §02 fixed in advance.
 */
async function applyAndRun(
  mutation: ReturnType<typeof alphabetElements>["mutations"][number],
  label: string,
): Promise<{ pass: PassResult | null; applyError: string | undefined }> {
  if (TARGET_CONFIG.arm === "store") {
    const files = loadPass("clean-1").store?.files ?? [];
    if (files.length === 0) {
      throw new Error(
        "clean-1 records no file that built the store — nothing a store mutation could affect",
      );
    }
    const env = { QARTH_STORE_MUTATION: JSON.stringify({ id: mutation.id, spec: mutation.spec }) };
    return { pass: await runPass(label, files, env), applyError: undefined };
  }
  const leftover = await psql(
    `SELECT string_agg(tgname, ', ') FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'qarth_mut_%'`,
  );
  if (leftover !== "") {
    throw new Error(
      `a mutation trigger is still installed (${leftover}) — remove it before resuming`,
    );
  }
  try {
    await psql(mutation.install);
  } catch (error) {
    return {
      pass: null,
      applyError: error instanceof Error ? error.message.slice(0, 200) : String(error),
    };
  }
  try {
    return { pass: await runPass(label), applyError: undefined };
  } finally {
    await psql(mutation.remove);
  }
}
