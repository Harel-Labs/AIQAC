import { basisPoints, byteCompare } from "@qarth/core";
import { deltasOf, type Transition } from "@qarth/capture";
import { projectTransition } from "#src/project.ts";
import type { StateView, TestRecord } from "#src/views.ts";

/**
 * Write density — E3's N, M and K — and a verdict per test.
 *
 * Four verdicts, never collapsed. The experimentation protocol draws the line
 * that matters: "a test that produced no effect at all is decorative. A test
 * that produced an effect without a valuation change is a separate, weaker
 * category." Collapsing them would overstate the headline number.
 *
 * Only body-span transitions count (E3 R7: setup builds the world, the body is
 * the test). Only `bounded` rows count toward M and K — bootstrap §04 draws the
 * headline number from bounded rows alone. A test whose only effects were
 * attributed by heuristic is counted apart and never folded in.
 *
 * States are optional on purpose. The decorative verdict needs nothing from
 * states.json (bootstrap M04) and must never wait on the model stage. Without
 * states, `state-crossed` is unreachable and K over the graph is null — unknown,
 * not zero.
 */

export const TEST_VERDICTS = [
  "no-effect",
  "effect-without-valuation-change",
  "valuation-change",
  "state-crossed",
] as const;
export type TestVerdict = (typeof TEST_VERDICTS)[number];

export class UnknownTestError extends Error {
  constructor(testId: string) {
    super(
      `a transition is attributed to "${testId}", which the runner never reported — attribution and runner disagree`,
    );
    this.name = "UnknownTestError";
  }
}

export interface TestDensity {
  readonly testId: string;
  readonly verdict: TestVerdict;
  /** Effects only in inferred rows. Excluded from every count; reported so it is not silently lost. */
  readonly inferredOnly: boolean;
}

export interface DensityCounts {
  /** N — tests the runner reported. */
  readonly tests: number;
  /** M — tests with a bounded body write. */
  readonly wrote: number;
  /** K over the alphabet — tests with a bounded body valuation change. */
  readonly changedValuation: number;
  /** K over the graph — tests with a bounded body transition that crossed a state. Null without states. */
  readonly crossedState: number | null;
  readonly inferredOnly: number;
  /** Basis points of N. */
  readonly wroteRatio: number;
  readonly changedValuationRatio: number;
  readonly crossedStateRatio: number | null;
}

export interface WriteDensity {
  readonly counts: DensityCounts;
  /** sort key: testId, byte-wise. */
  readonly perTest: readonly TestDensity[];
}

function hasEffect(transition: Transition): boolean {
  return transition.writes.length > 0 || deltasOf(transition).length > 0;
}

export function writeDensity(
  tests: readonly TestRecord[],
  transitions: readonly Transition[],
  states: readonly StateView[] | null,
): WriteDensity {
  const ids = new Set<string>();
  for (const test of tests) {
    if (ids.has(test.testId)) {
      throw new Error(
        `the runner reported "${test.testId}" twice — a denominator with duplicates is not N`,
      );
    }
    ids.add(test.testId);
  }

  const bodies = new Map<string, Transition[]>();
  for (const transition of transitions) {
    const testId = transition.attribution.testId;
    if (!ids.has(testId)) {
      throw new UnknownTestError(testId);
    }
    if (transition.span === "body") {
      bodies.set(testId, [...(bodies.get(testId) ?? []), transition]);
    }
  }

  let wroteCount = 0;
  let changedCount = 0;
  let crossedCount = 0;
  let inferredOnlyCount = 0;

  const perTest = [...ids].sort(byteCompare).map((testId): TestDensity => {
    const body = bodies.get(testId) ?? [];
    const bounded = body.filter((t) => t.attribution.provenance === "bounded");
    const wrote = bounded.some((t) => t.writes.length > 0);
    const changed = bounded.some((t) => deltasOf(t).length > 0);
    const crossed =
      states !== null &&
      bounded.some((t) => {
        const projection = projectTransition(t, states);
        return projection.entered.length > 0 || projection.exited.length > 0;
      });
    const inferredOnly =
      !wrote &&
      !changed &&
      body.some((t) => t.attribution.provenance === "inferred" && hasEffect(t));

    wroteCount += wrote ? 1 : 0;
    changedCount += changed ? 1 : 0;
    crossedCount += crossed ? 1 : 0;
    inferredOnlyCount += inferredOnly ? 1 : 0;

    let verdict: TestVerdict = "no-effect";
    if (crossed) {
      verdict = "state-crossed";
    } else if (changed) {
      verdict = "valuation-change";
    } else if (wrote) {
      verdict = "effect-without-valuation-change";
    }
    return { testId, verdict, inferredOnly };
  });

  const n = ids.size;
  return {
    counts: {
      tests: n,
      wrote: wroteCount,
      changedValuation: changedCount,
      crossedState: states === null ? null : crossedCount,
      inferredOnly: inferredOnlyCount,
      wroteRatio: basisPoints(wroteCount, n),
      changedValuationRatio: basisPoints(changedCount, n),
      crossedStateRatio: states === null ? null : basisPoints(crossedCount, n),
    },
    perTest,
  };
}
