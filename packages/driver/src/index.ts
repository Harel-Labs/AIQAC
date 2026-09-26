/**
 * The driver seam — interface only, by decision.
 *
 * The approach that replaces scripted browser automation is undecided, so this
 * package deliberately contains no implementation. What it does contain is the
 * shape of the boundary, and the boundary is the point: nothing platform-shaped
 * may appear in any other package.
 *
 *   "Click the checkout button" is a driver concern.
 *   "Reaches checkout state"    is a graph concern.
 *
 * An unreferenced interface package is a comment. @qarth/cli registers
 * NotImplementedDriver at startup so `goal -> trace` is type-exercised on every
 * run and the absence of browser vocabulary elsewhere is provable rather than
 * asserted.
 *
 * The one question that will reshape this file: does the chosen approach
 * produce a replayable deterministic artifact from an exploratory run? The
 * nondeterministic-authoring / deterministic-execution split in the governing
 * design document rests on the answer being yes.
 */

/** A plain-English objective. Never a selector, a URL or a DOM query. */
export interface Goal {
  readonly id: string;
  readonly description: string;
}

export interface TraceStep {
  /** Driver-defined and opaque to every other package. */
  readonly action: string;
  readonly outcome: "ok" | "blocked" | "failed";
  readonly note: string | null;
}

/**
 * The deliverable of one exploratory attempt.
 *
 * `replayable` is the load-bearing field: an authoring run that cannot be
 * frozen into a deterministic replay leaves the regression loop with nothing to
 * execute, which collapses the split the architecture depends on.
 */
export interface Trace {
  readonly goalId: string;
  readonly completed: boolean;
  readonly steps: readonly TraceStep[];
  readonly replayable: boolean;
}

export interface Driver {
  readonly name: string;
  pursue(goal: Goal): Promise<Trace>;
}

export class DriverNotImplementedError extends Error {
  constructor(goalId: string) {
    super(
      `No driver is implemented in v0.0.01 (goal "${goalId}"). ` +
        `The black-box stage is deferred; see Plans/Tech/Bootstrap §08.`,
    );
    this.name = "DriverNotImplementedError";
  }
}

export const NotImplementedDriver: Driver = {
  name: "not-implemented",
  pursue(goal: Goal): Promise<Trace> {
    return Promise.reject(new DriverNotImplementedError(goal.id));
  },
};
