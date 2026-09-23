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

export const MUTATION_VERDICTS = ["killed", "escaped", "unreached", "invalid"] as const;
export type MutationVerdict = (typeof MUTATION_VERDICTS)[number];

export interface CleanRun {
  /** Test ids that passed on the unmutated run. Only these can decide a kill. */
  readonly passed: ReadonlySet<string>;
  /** Test ids whose outcome differed across the R identical runs. Excluded from kill decisions. */
  readonly flaky: ReadonlySet<string>;
  /** Test ids whose body wrote to the mutated element's table, by table name. */
  readonly wroteTable: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface MutantRun {
  readonly mutation: string;
  /** Test ids that failed while the mutation was installed. */
  readonly failed: ReadonlySet<string>;
  /** Set when applying the mutation itself raised — the operator was invalid, not the suite alert. */
  readonly applyError?: string;
}

export interface MutationOutcome {
  readonly mutation: string;
  readonly verdict: MutationVerdict;
  /** The tests that turned the verdict, sorted. Empty unless killed. */
  readonly killedBy: readonly string[];
  readonly reason: string;
}

/**
 * The verdict, in the order the design fixed.
 *
 * `unreached` is decided before `escaped` and never folded into it: "your tests
 * do not check this" and "your tests never go near this" are different
 * findings, and collapsing them is how an instrument ends up measuring coverage
 * while claiming to measure detection.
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

  const reached = clean.wroteTable.get(mutation.table) ?? new Set<string>();
  const eligible = [...reached].filter((test) => clean.passed.has(test) && !clean.flaky.has(test));
  if (eligible.length === 0) {
    return {
      mutation: mutation.id,
      verdict: "unreached",
      killedBy: [],
      reason:
        reached.size === 0
          ? `no test's body wrote to ${mutation.table}`
          : `every test that wrote to ${mutation.table} was already failing or flaky`,
    };
  }

  // Any test that passed clean and now fails is a kill — not only one that
  // wrote to the mutated table. Writing decides `unreached`; detecting does
  // not require having written. A test that reads a frozen column and asserts
  // on it never appears in the write set, and restricting kills to writers
  // would count its failure as an escape.
  const killedBy = [...clean.passed]
    .filter((test) => !clean.flaky.has(test) && mutant.failed.has(test))
    .sort(byteCompare);
  return killedBy.length > 0
    ? {
        mutation: mutation.id,
        verdict: "killed",
        killedBy,
        reason: `${String(killedBy.length)} previously-passing tests failed; ${String(eligible.length)} write to ${mutation.table}`,
      }
    : {
        mutation: mutation.id,
        verdict: "escaped",
        killedBy: [],
        reason: `${String(eligible.length)} tests wrote to ${mutation.table} and the whole suite stayed green`,
      };
}
