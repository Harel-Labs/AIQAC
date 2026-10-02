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
import { byteCompare } from "@qarth/core";
import { anchorTableOf } from "@qarth/states";
import { planMutations, verdictOf, type MutationOutcome } from "@qarth/mutation";
import { renderSensitivity, sensitivityBodySchema } from "@qarth/report";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  cleanRunOf,
  failedAgainst,
  loadPass,
  OUTPUT_DIR as OUT,
  psql,
  runPass,
  TARGET_CONFIG,
  TARGET_NAME,
} from "./e3-pilot-pass.ts";
import type { UnexpressibleEntry } from "./e3-pilot-writes.ts";

const ROOT = join(import.meta.dir, "..");
const SUITE = TARGET_CONFIG.suite;

interface AlphabetBody {
  readonly columnar: readonly never[];
  readonly relational: readonly never[];
  readonly invariant: readonly never[];
  readonly census: { readonly tables: number };
}

function alphabetBody(): AlphabetBody {
  return JSON.parse(
    readFileSync(join(ROOT, `experimental/runs/${TARGET_NAME}/alphabet.json`), "utf8"),
  ).body;
}

function alphabetElements(): ReturnType<typeof planMutations> {
  const body = alphabetBody();
  return planMutations([...body.columnar, ...body.relational, ...body.invariant]);
}

/**
 * Tests whose data layer is a fake, read out of the target's own configuration
 * rather than inferred from the absence of writes.
 *
 * The unit config loads one setup file for every test file it runs, so a mock
 * of the database module there applies to the whole suite. Returns null when no
 * such mock is declared — then "did not write" has not been explained and must
 * not be reported as though it had.
 */
function mockedDataLayerCount(executed: number): number | null {
  const setup = join(ROOT, TARGET_CONFIG.cwd, "vitestSetup.ts");
  if (!existsSync(setup)) {
    return null;
  }
  const source = readFileSync(setup, "utf8");
  return /vi\.mock\(\s*"@formbricks\/database/.test(source) ? executed : null;
}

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
  report();
} else {
  console.error(
    "usage: e3-pilot.ts run <label> | clean <R> | mutate <n> | mutate-one <id> | report",
  );
  process.exit(1);
}

function report(): void {
  const passes = [1, 2, 3]
    .filter((i) => existsSync(join(OUT, `clean-${String(i)}.pass.json`)))
    .map((i) => loadPass(`clean-${String(i)}`));
  const first = passes[0];
  if (first === undefined) {
    throw new Error("no clean pass on disk — run `clean` first");
  }
  const clean = cleanRunOf(passes);
  const plan = alphabetElements();
  const census = alphabetBody();
  const elementCount = census.columnar.length + census.relational.length + census.invariant.length;
  const censusTables = census.census.tables;
  const mockedTests = mockedDataLayerCount(first.tests.length);
  const mutationFile = join(OUT, "mutations.json");
  const mutations: { outcomes: MutationOutcome[] } = existsSync(mutationFile)
    ? JSON.parse(readFileSync(mutationFile, "utf8"))
    : { outcomes: [] };
  const count = (verdict: string): number =>
    mutations.outcomes.filter((o) => o.verdict === verdict).length;
  const wrote = new Set(passes.flatMap((p) => p.writesByTest.map((w) => w.testId)));

  // R4, unioned across the clean passes. A pass without the field predates the
  // list being produced: harmless only when nothing wrote, otherwise the list
  // was not produced in this run and the number must be withheld, not zeroed.
  const lists = passes.map((p): UnexpressibleEntry[] | undefined => p.unexpressible);
  let unexpressible: UnexpressibleEntry[] | null;
  if (lists.some((list) => list === undefined)) {
    unexpressible = wrote.size === 0 ? [] : null;
  } else {
    const merged = new Map<string, UnexpressibleEntry>();
    for (const entry of lists.flatMap((list) => list ?? [])) {
      const key = `${entry.table} ${entry.column} ${entry.verb}`;
      const seen = merged.get(key);
      merged.set(key, seen === undefined || entry.tests > seen.tests ? entry : seen);
    }
    unexpressible = [...merged.values()].sort(
      (a, b) =>
        byteCompare(a.table, b.table) ||
        byteCompare(a.column, b.column) ||
        byteCompare(a.verb, b.verb),
    );
  }

  // Declared surface: what could break, from the alphabet alone.
  const byTable = new Map<string, number>();
  for (const mutation of plan.mutations) {
    byTable.set(mutation.table, (byTable.get(mutation.table) ?? 0) + 1);
  }
  const reachedPerTable = new Map<string, Set<string>>();
  for (const pass of passes) {
    for (const write of pass.writesByTest) {
      for (const table of write.tables) {
        const tests = reachedPerTable.get(table) ?? new Set<string>();
        tests.add(write.testId);
        reachedPerTable.set(table, tests);
      }
    }
  }
  const declaredByTable = [...byTable]
    .map(([table, mutations]) => ({
      table,
      mutations,
      reachedBy: reachedPerTable.get(table)?.size ?? 0,
    }))
    .sort((a, b) => b.mutations - a.mutations || byteCompare(a.table, b.table));

  // The declared states, when a grounded selection exists for this target. A
  // state is reachable by this suite only if some test body wrote to the table
  // it is anchored on — which is a necessary condition, not a sufficient one,
  // and is therefore an upper bound.
  const statesPath = join(
    ROOT,
    `experimental/runs/${TARGET_NAME}/states-${TARGET_NAME}-seed1.json`,
  );
  let statesBlock: { declared: number; anchorTables: number; reachable: number } | null = null;
  if (existsSync(statesPath)) {
    const selection = JSON.parse(readFileSync(statesPath, "utf8")).body;
    const anchors = selection.states.map((state: { valuations: { element: string }[] }) => {
      for (const valuation of state.valuations) {
        const anchor = anchorTableOf(valuation.element);
        if (anchor !== null) {
          return anchor;
        }
      }
      return null;
    });
    statesBlock = {
      declared: selection.states.length,
      anchorTables: new Set(anchors.filter((a: string | null) => a !== null)).size,
      reachable: anchors.filter(
        (a: string | null) => a !== null && (reachedPerTable.get(a)?.size ?? 0) > 0,
      ).length,
    };
  }

  const body = sensitivityBodySchema.parse({
    target: TARGET_NAME,
    suite: SUITE,
    declared: {
      elements: elementCount,
      tables: censusTables,
      tablesWithTransitions: byTable.size,
      byTable: declaredByTable,
    },
    states: statesBlock,
    tests: {
      executed: first.tests.length,
      // Not derived from what wrote: that would make the share below 100% by
      // construction. Layer 1 measured reachability in a scratch census that is
      // not yet reproducible from this repository, so it is not claimed here.
      outOfDomain: null,
      stateCapable: null,
      mockedDataLayer: mockedTests,
      failed: first.tests.filter((t) => t.state === "fail").length,
      flaky: clean.flaky.size,
      unstableWriteSets: 0,
      runs: Math.max(passes.length, 1),
    },
    writes: {
      wroteSomething: wrote.size,
      // Determined rather than unmeasured when nothing wrote: a test that
      // produced no write crossed no boundary, whatever the state graph says.
      crossedDeclaredBoundary: wrote.size === 0 ? 0 : null,
      unattributable: first.unattributable,
      unexpressible: unexpressible === null ? null : unexpressible.length,
    },
    mutations: {
      planned: plan.mutations.length,
      applied: mutations.outcomes.length,
      invalid: count("invalid"),
      killed: count("killed"),
      escaped: count("escaped"),
      unreached: count("unreached") + (plan.mutations.length - mutations.outcomes.length),
    },
    effects: { http: null, queue: null, filesystem: null },
    // Only what was established for this target. A note carried over from
    // another target is a claim about a run that did not happen.
    notes: [
      `state-capability was not measured in this round: layer 1's census is not yet reproducible from this repository, so the share above is taken over every executed test.`,
      ...(mockedTests !== null
        ? [
            `every executed test runs under a setup that mocks the data layer — declared in the target's own configuration, not inferred from the absence of writes.`,
          ]
        : wrote.size === 0
          ? [
              `no data-layer mock was found in the suite's setup, so "wrote nothing" is unexplained.`,
            ]
          : []),
      ...TARGET_CONFIG.established,
      ...((first.unattributableTables ?? []).length > 0
        ? [
            `unattributable writes touched ${(first.unattributableTables ?? []).join(", ")} — outside every test span, so owned by no test.`,
          ]
        : []),
      ...(unexpressible !== null && unexpressible.length > 0
        ? [
            `${String(unexpressible.length)} written columns are described by no element; the list, with how many tests wrote each, is in unexpressible.json.`,
          ]
        : []),
      `${String(plan.inapplicable.length)} elements carry no operator; the list, with a reason for each, is in mutation-plan.json.`,
    ],
  });
  if (unexpressible !== null) {
    writeFileSync(join(OUT, "unexpressible.json"), `${JSON.stringify(unexpressible, null, 2)}\n`);
  }
  // The plan is written whether or not any of it ran: the elements no operator
  // attacks are part of the result, and a note that points at a file which does
  // not exist is worse than no note.
  writeFileSync(
    join(OUT, "mutation-plan.json"),
    `${JSON.stringify({ mutations: plan.mutations.map((m) => ({ id: m.id, operator: m.operator, table: m.table })), inapplicable: plan.inapplicable }, null, 2)}\n`,
  );
  writeFileSync(
    join(OUT, `suite-sensitivity.${TARGET_NAME}.json`),
    `${JSON.stringify(body, null, 2)}\n`,
  );
  const page = renderSensitivity(body);
  writeFileSync(join(OUT, `suite-sensitivity.${TARGET_NAME}.txt`), page);
  console.log(page);
}
