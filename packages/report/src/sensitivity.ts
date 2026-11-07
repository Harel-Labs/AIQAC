import { basisPoints } from "@qarth/core";
import { z } from "zod";

import {
  COVERAGE_GATE_BP,
  COVERAGE_GATE_MIN_ELEMENTS,
  coverageGateUnmet,
  coverageSchema,
  relationalCoverage,
} from "#src/coverage.ts";

/**
 * `suite-sensitivity.<target>.json` — the artifact the report is rendered from.
 *
 * The headline it exists to carry: of the declared state transitions this suite
 * actually reaches, what fraction can be broken without a single test failing?
 *
 * Every field that could flatter the suite by being absent is required. A run
 * that could not count something records `null` and says why, because zero and
 * "nobody looked" are different claims and only one of them belongs in a
 * denominator.
 */

export const SENSITIVITY_ARTIFACT = "qarth.dev/suite-sensitivity/1";

/**
 * What the target declared, before any test ran.
 *
 * The report was once rendered without this and it read as an empty page: every
 * measured line was zero and nothing said what the zeroes were zero *of*. A
 * suite that reaches nothing is only legible beside the surface it did not
 * reach — which is the map the design promises, and it comes from the alphabet
 * rather than from the run.
 */
export const declaredSchema = z.strictObject({
  elements: z.number().int().nonnegative(),
  tables: z.number().int().nonnegative(),
  /** Tables carrying at least one mutable transition. */
  tablesWithTransitions: z.number().int().nonnegative(),
  /** sort key: mutations descending, then table byte-wise. */
  byTable: z.array(
    z.strictObject({
      table: z.string().min(1),
      mutations: z.number().int().positive(),
      /** Tests whose body wrote to this table. The whole point of printing the two together. */
      reachedBy: z.number().int().nonnegative(),
    }),
  ),
});

/**
 * The declared states, when a selection exists for this target.
 *
 * Null rather than zero when none was produced: "this system has no states" and
 * "nobody has selected them yet" are different claims, and only one of them is
 * about the product.
 */
export const statesSchema = z.strictObject({
  declared: z.number().int().nonnegative(),
  /** Distinct tables the states are anchored on. */
  anchorTables: z.number().int().nonnegative(),
  /** States whose anchor table at least one test body wrote to. */
  reachable: z.number().int().nonnegative(),
  /**
   * E3-4 / risk 07: how many of the alphabet's elements the selected states
   * cover — the distinct elements in the selection's valuations. Under-coverage
   * inflates every downstream number in the flattering direction, so the page
   * prints the denominator beside the counts. Null when the run did not compute
   * it: "covers none of the alphabet" and "nobody measured the coverage" are
   * different claims.
   */
  elementsCovered: z.number().int().nonnegative().nullable(),
});

export const testsSchema = z.strictObject({
  /** The unmodified suite, as executed (R8). */
  executed: z.number().int().nonnegative(),
  /**
   * No observable state effect — this lens makes no claim about them, in either
   * direction.
   *
   * Null where the run did not measure reachability. It must never be derived
   * from what was observed to write: "state-capable" would then mean "wrote",
   * the share below would be 100% by construction, and the number would be
   * re-derived from the same observation it is supposed to be judged against.
   */
  outOfDomain: z.number().int().nonnegative().nullable(),
  /** The denominator for everything below, when it was measured. */
  stateCapable: z.number().int().nonnegative().nullable(),
  /** R8: a failing test stays in the denominator. A failing test that wrote still crossed a boundary. */
  failed: z.number().int().nonnegative(),
  /** Outcome differed across the identical runs. Excluded from kill decisions, counted here. */
  flaky: z.number().int().nonnegative(),
  /** Same test, same run count, different decoded writes. No test runner reports this. */
  unstableWriteSets: z.number().int().nonnegative(),
  /** R — how many identical runs the flakiness bound was taken over. */
  runs: z.number().int().positive(),
  /**
   * Tests that reach the data layer and replace it with a fake.
   *
   * Its own bucket, because the design's §01 correction separates three causes
   * that "did not write" conflates: a test that mocks the data layer, a test
   * with no state semantics at all, and a test that failed silently to reach
   * the database. Only the second is out of domain. Null where the run did not
   * establish which.
   */
  mockedDataLayer: z.number().int().nonnegative().nullable(),
});

export const writesSchema = z.strictObject({
  /** Of stateCapable — layer 2. */
  wroteSomething: z.number().int().nonnegative(),
  /** Needs the state graph, gated by R5. Null when the graph was not available. */
  crossedDeclaredBoundary: z.number().int().nonnegative().nullable(),
  /** Real writes with no honest owner: background jobs, pool reuse. Never assigned to a test. */
  unattributable: z.number().int().nonnegative(),
  /**
   * R4's list, produced in the same run. Null means it was not produced — and
   * then the sensitivity number is withheld rather than printed beside a gap.
   */
  unexpressible: z.number().int().nonnegative().nullable(),
});

export const mutationsSchema = z.strictObject({
  planned: z.number().int().nonnegative(),
  applied: z.number().int().nonnegative(),
  /** The operator raised. Not a kill: the database refused, the suite did not notice. */
  invalid: z.number().int().nonnegative(),
  killed: z.number().int().nonnegative(),
  escaped: z.number().int().nonnegative(),
  /** The trigger never altered a row in a clean test's body. Reported apart, never folded into escaped. */
  unreached: z.number().int().nonnegative(),
  /**
   * A clean test failed while the trigger never altered a row — so the failure
   * was not caused by the mutation. Counted and listed, and excluded from both
   * sides of the rate (E3 round 03).
   */
  anomalous: z.number().int().nonnegative(),
});

/**
 * Channels this instrument cannot see.
 *
 * `null` is the honest value where no observer existed — a database-only oracle
 * is blind to an outbound webhook by construction, and printing 0 would state
 * there were none. Counted and named, never folded into a ratio.
 */
export const effectsSchema = z.strictObject({
  http: z.number().int().nonnegative().nullable(),
  queue: z.number().int().nonnegative().nullable(),
  filesystem: z.number().int().nonnegative().nullable(),
});

export const sensitivityBodySchema = z.strictObject({
  target: z.string().min(1),
  /** Which suite ran — a target has several, and they are not the same claim. */
  suite: z.string().min(1),
  declared: declaredSchema,
  states: statesSchema.nullable(),
  tests: testsSchema,
  writes: writesSchema,
  mutations: mutationsSchema,
  effects: effectsSchema,
  /**
   * R5's per-class coverage, as E2 review 01 §00 defines it. Null when no
   * selection was produced — "covered nothing" and "not measured" are
   * different claims, and only one of them can unmeet a gate.
   */
  coverage: coverageSchema.nullable(),
  /** Everything a reader needs to not over-read the numbers. sort key: none — written order is argument order. */
  notes: z.array(z.string().min(1)),
});
export type SensitivityBody = z.infer<typeof sensitivityBodySchema>;

export const ZONES = ["thesis-holds", "mixed", "thesis-weakened", "uninterpretable"] as const;
export type Zone = (typeof ZONES)[number];

export interface ZoneReading {
  readonly zone: Zone;
  /** Basis points: 1779 is 17.79%. Null when the headline is withheld. */
  readonly escapeRate: number | null;
  /** The mutations the rate is over — killed plus escaped. Unreached is not in it. */
  readonly denominator: number;
  /** Why it is uninterpretable, in the order the design lists the conditions. */
  readonly withheld: readonly string[];
}

const FLAKY_LIMIT_BP = 1000; // 10%
const UNREACHED_LIMIT_BP = 5000; // 50%
const MINIMUM_VALID_MUTATIONS = 20;

/**
 * The zones, written before any data — and the fourth row is the load-bearing one.
 *
 * A suite that never reaches a boundary produces a perfect escape rate, and that
 * outcome must have somewhere to go other than the headline. Every withholding
 * condition is checked before the rate is computed, and they accumulate: a
 * reader is owed all of the reasons, not the first one.
 */
export function zoneOf(body: SensitivityBody): ZoneReading {
  const { mutations, tests, writes } = body;
  const reached = mutations.killed + mutations.escaped;
  // Anomalous mutations applied cleanly but decided nothing, so they are not
  // valid evidence either way.
  const valid = mutations.applied - mutations.invalid - mutations.anomalous;
  const withheld: string[] = [];

  if (tests.executed > 0 && basisPoints(tests.flaky, tests.executed) > FLAKY_LIMIT_BP) {
    withheld.push(
      `flaky rate is ${percent(basisPoints(tests.flaky, tests.executed))}, over the 10% bound`,
    );
  }
  // Over every mutation considered, not over the applied ones. An unreached
  // mutation is by definition one that was never applied, so dividing it by the
  // applied count compares a set with its own complement and can exceed 100%.
  // Every mutation that reached a decision about the suite. Not `valid +
  // unreached`: since round 03 an applied mutation that never fired is
  // unreached, so it sits in both and was counted twice.
  const considered = mutations.killed + mutations.escaped + mutations.unreached;
  if (considered > 0 && basisPoints(mutations.unreached, considered) > UNREACHED_LIMIT_BP) {
    withheld.push(
      `${String(mutations.unreached)} of ${String(considered)} mutations were unreached (${percent(basisPoints(mutations.unreached, considered))}), over the 50% bound`,
    );
  }
  if (valid < MINIMUM_VALID_MUTATIONS) {
    withheld.push(
      `${String(valid)} valid mutations applied, under the floor of ${String(MINIMUM_VALID_MUTATIONS)}`,
    );
  }
  if (writes.unexpressible === null) {
    withheld.push("the unexpressible list was not produced in this run (R4)");
  }

  // R5's gate, checked before the rate like every other withholding condition.
  // Unmeasured coverage withholds on its own reason; unmeasured-and-unmet is
  // not a claim the gate is allowed to make.
  const gate = coverageGateUnmet(body.coverage);
  if (gate === null) {
    // Two different nulls, two different sentences: "nobody measured" and
    // "measured, but no relational row" are not the same claim.
    withheld.push(
      body.coverage === null
        ? "coverage was not measured in this run (R5)"
        : "coverage was measured but reports no relational class (R5)",
    );
  } else if (gate) {
    const relational = relationalCoverage(body.coverage);
    withheld.push(
      `relational coverage is ${percent(relational?.coverage ?? 0)} with ${String(relational?.used ?? 0)} elements used, under the gate of ${percent(COVERAGE_GATE_BP)} and ${String(COVERAGE_GATE_MIN_ELEMENTS)} elements`,
    );
  }

  if (reached === 0) {
    // Stated even when other conditions already withhold the number: it is the
    // one a reader most needs, because a suite that reached nothing is not a
    // suite that detected nothing.
    withheld.push("no mutation was reached, so there is no denominator");
  }
  if (withheld.length > 0) {
    return { zone: "uninterpretable", escapeRate: null, denominator: reached, withheld };
  }

  const rate = basisPoints(mutations.escaped, reached);
  return {
    zone: rate >= 6000 ? "thesis-holds" : rate >= 3000 ? "mixed" : "thesis-weakened",
    escapeRate: rate,
    denominator: reached,
    withheld: [],
  };
}

/** Basis points back to a percentage string, two decimals, no float arithmetic on the way in. */
export function percent(bp: number): string {
  const whole = Math.trunc(bp / 100);
  const fraction = Math.abs(bp % 100);
  return `${String(whole)}.${fraction.toString().padStart(2, "0")}%`;
}
