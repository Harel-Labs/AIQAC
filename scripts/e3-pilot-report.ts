/**
 * The suite-sensitivity report for one target, built from what is on disk.
 *
 * Split from the command file so the harness that takes passes and the code
 * that decides what they mean together can each be read whole.
 */
import { byteCompare } from "@qarth/core";
import { anchorTableOf } from "@qarth/states";
import { planMutations, type MutationOutcome } from "@qarth/mutation";
import { renderSensitivity, sensitivityBodySchema } from "@qarth/report";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanRunOf, loadPass, OUTPUT_DIR as OUT } from "./e3-pilot-pass.ts";
import { TARGET_CONFIG, TARGET_NAME } from "./e3-targets.ts";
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
    readFileSync(join(ROOT, `experimental/runs/${TARGET_CONFIG.alphabet}/alphabet.json`), "utf8"),
  ).body;
}

export function alphabetElements(): ReturnType<typeof planMutations> {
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

export function report(): void {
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
    `experimental/runs/${TARGET_CONFIG.alphabet}/states-${TARGET_CONFIG.alphabet}-seed1.json`,
  );
  let statesBlock: {
    declared: number;
    anchorTables: number;
    reachable: number;
    elementsCovered: number;
  } | null = null;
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
    // E3-4 / risk 07: the distinct alphabet elements the selection's valuations
    // touch — the denominator the page must show beside the counts, because
    // under-coverage inflates the numbers below in the flattering direction.
    const elementsCovered = new Set(
      selection.states.flatMap((state: { valuations: { element: string }[] }) =>
        state.valuations.map((valuation: { element: string }) => valuation.element),
      ),
    ).size;
    statesBlock = {
      declared: selection.states.length,
      anchorTables: new Set(anchors.filter((a: string | null) => a !== null)).size,
      reachable: anchors.filter(
        (a: string | null) => a !== null && (reachedPerTable.get(a)?.size ?? 0) > 0,
      ).length,
      elementsCovered,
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
      anomalous: count("anomalous"),
    },
    effects: { http: null, queue: null, filesystem: null },
    // No coverage measurement is wired into this pipeline yet, so null is the
    // honest value: "not measured", not zero. The zone rendering withholds on
    // R5 with its own reason when this is null.
    coverage: null,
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
      ...unreachedNote(mutations.outcomes, plan.mutations.length - mutations.outcomes.length),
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

/** Why the unreached were unreached — different findings, counted apart (round 03). */
function unreachedNote(outcomes: readonly MutationOutcome[], notRun: number): string[] {
  const counts = new Map<string, number>();
  for (const o of outcomes) {
    if (o.unreachedBecause !== undefined) {
      counts.set(o.unreachedBecause, (counts.get(o.unreachedBecause) ?? 0) + 1);
    }
  }
  if (counts.size === 0) {
    return [];
  }
  const parts = [...counts].map(([reason, n]) => `${String(n)} ${reason}`);
  return [
    `unreached, by reason: ${String(notRun)} on a table no test wrote · ${parts.join(" · ")}.`,
  ];
}
