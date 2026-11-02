import type { Element } from "@qarth/alphabet";
import { byteCompare } from "@qarth/core";
import { divertFor, operatorFor, type Inapplicable, type Mutation } from "#src/operators.ts";

/**
 * The alphabet, turned into a list of things to break.
 *
 * Deterministic: the same alphabet yields the same plan, byte for byte, which
 * is what lets two runs of the same target be compared at all. Nothing here
 * reads the code, the suite, or a previous result — a plan that adapted to what
 * the suite covers would measure the suite's opinion of itself.
 */

export interface MutationPlan {
  /** sort key: id, byte-wise. */
  readonly mutations: readonly Mutation[];
  /**
   * Elements no operator attacks, with the reason.
   *
   * Never dropped: an escape rate whose denominator quietly excluded whatever
   * was hard to mutate would flatter the suite, and the list is how a reader
   * sees the shape of what the instrument could not reach.
   *
   * sort key: element then operator, byte-wise.
   */
  readonly inapplicable: readonly Inapplicable[];
}

export function planMutations(elements: readonly Element[]): MutationPlan {
  const mutations: Mutation[] = [];
  const inapplicable: Inapplicable[] = [];

  for (const element of elements) {
    const result = operatorFor(element);
    if (result.mutation !== null) {
      mutations.push(result.mutation);
    }
    inapplicable.push(...result.inapplicable);
    const divert = divertFor(element);
    if (divert !== null) {
      mutations.push(divert);
    }
  }

  return {
    mutations: mutations.sort((a, b) => byteCompare(a.id, b.id)),
    inapplicable: inapplicable.sort(
      (a, b) => byteCompare(a.element, b.element) || byteCompare(a.operator, b.operator),
    ),
  };
}

export const MUTATION_VERDICTS = [
  "killed",
  "escaped",
  "unreached",
  "invalid",
  "anomalous",
] as const;
export type MutationVerdict = (typeof MUTATION_VERDICTS)[number];

/**
 * Why a mutation was unreached — structured, because the reasons are different
 * findings and a caller counts them rather than reading them.
 */
export const UNREACHED_REASONS = [
  "never-fired",
  "fixtures-only",
  "outside-spans-only",
  "failing-or-flaky-only",
] as const;
export type UnreachedReason = (typeof UNREACHED_REASONS)[number];

export interface CleanRun {
  /** Test ids that passed on the unmutated run. Only these can decide a kill. */
  readonly passed: ReadonlySet<string>;
  /** Test ids whose outcome differed across the R identical runs. Excluded from kill decisions. */
  readonly flaky: ReadonlySet<string>;
  /**
   * Test ids whose body wrote each table. A candidate prefilter only — a
   * mutation on a table no test wrote cannot fire, so it need not be run. It
   * decides no verdict: writing a table is not the same as firing a trigger on
   * it (E3 round 03).
   */
  readonly wroteTable: ReadonlyMap<string, ReadonlySet<string>>;
}

/** Where the trigger fired effectively — altered a row — during the mutant run. */
export interface Fired {
  /** Tests in whose body span it fired. */
  readonly body: ReadonlySet<string>;
  /** Tests in whose setup or teardown span it fired. */
  readonly fixture: ReadonlySet<string>;
  /** Fires outside every span — a `beforeAll`, a background job. */
  readonly outside: number;
}

export interface MutantRun {
  readonly mutation: string;
  /** Tests that passed clean and did not pass under the mutation, vanished ones included. */
  readonly failed: ReadonlySet<string>;
  readonly fired: Fired;
  /** Set when applying the mutation itself raised — the operator was invalid, not the suite alert. */
  readonly applyError?: string;
}

export interface MutationOutcome {
  readonly mutation: string;
  readonly verdict: MutationVerdict;
  /** The tests that turned the verdict, sorted. Empty unless killed. */
  readonly killedBy: readonly string[];
  /** Set exactly when the verdict is `unreached`. */
  readonly unreachedBecause?: UnreachedReason;
  readonly reason: string;
}

/**
 * The verdict, in the order E3 round 03 pre-registered.
 *
 * Reach is firing, not a written table. The round-02 rule asked whether any
 * test wrote the mutated table, so a `BEFORE UPDATE` trigger on a table the
 * suite only inserted into never ran, could not be noticed, and scored
 * `escaped` — biased toward the thesis. Now a mutation is reached only when its
 * trigger altered a row inside the body span of a clean test.
 *
 *   1 invalid    the trigger did not install
 *   2 killed     it fired anywhere, and a clean test failed or vanished
 *   3 anomalous  a clean test failed, and it never fired — not caused by it
 *   4 escaped    it fired in the body of a clean test, and nothing failed
 *   5 unreached  everything else, with the reason
 *
 * `unreached` and `escaped` are never folded together: "your tests do not check
 * this" and "your tests never go near this" are different findings.
 */
export function verdictOf(mutation: Mutation, clean: CleanRun, mutant: MutantRun): MutationOutcome {
  if (mutant.applyError !== undefined) {
    return {
      mutation: mutation.id,
      verdict: "invalid",
      killedBy: [],
      reason: `the operator did not apply: ${mutant.applyError}`,
    };
  }

  const cleanTest = (test: string): boolean => clean.passed.has(test) && !clean.flaky.has(test);
  const { fired } = mutant;
  const firedAnywhere = fired.body.size > 0 || fired.fixture.size > 0 || fired.outside > 0;
  // Any clean test that fails is a detector — not only one that wrote the
  // table. A test that reads a frozen column and asserts on it never writes.
  const failedClean = [...clean.passed]
    .filter((test) => cleanTest(test) && mutant.failed.has(test))
    .sort(byteCompare);

  if (failedClean.length > 0 && firedAnywhere) {
    return {
      mutation: mutation.id,
      verdict: "killed",
      killedBy: failedClean,
      reason: `fired, and ${String(failedClean.length)} previously-passing tests failed`,
    };
  }
  if (failedClean.length > 0) {
    return {
      mutation: mutation.id,
      verdict: "anomalous",
      killedBy: [],
      reason: `${String(failedClean.length)} previously-passing tests failed, but the trigger never altered a row`,
    };
  }

  const bodyClean = [...fired.body].filter(cleanTest);
  if (bodyClean.length > 0) {
    return {
      mutation: mutation.id,
      verdict: "escaped",
      killedBy: [],
      reason: `fired in the body of ${String(bodyClean.length)} passing tests, and the whole suite stayed green`,
    };
  }

  const because: UnreachedReason = !firedAnywhere
    ? "never-fired"
    : fired.body.size > 0
      ? "failing-or-flaky-only"
      : fired.fixture.size > 0
        ? "fixtures-only"
        : "outside-spans-only";
  return {
    mutation: mutation.id,
    verdict: "unreached",
    killedBy: [],
    unreachedBecause: because,
    reason: `unreached: ${because}`,
  };
}
