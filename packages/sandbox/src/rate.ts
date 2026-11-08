import type { BootOutcome } from "#src/outcome.ts";

export interface BootRun {
  readonly target: string;
  readonly outcome: BootOutcome;
}

export interface BootRate {
  readonly ready: number;
  /** The denominator: every run except the instrument's own failures. */
  readonly counted: number;
  /** Null when nothing was counted — an all-outage sweep has no rate, not a rate of zero. */
  readonly rate: number | null;
  /** sort key: target name, ascending. Listed beside the rate, never inside it. */
  readonly infrastructureLost: readonly string[];
}

/**
 * The boot-success rate. `infrastructure-lost` runs say nothing about the
 * corpus, so counting them as failures would read our own unreliability as the
 * corpus being hard; they leave the denominator and are named beside it.
 */
export function bootRate(runs: readonly BootRun[]): BootRate {
  const lost = runs.filter((r) => r.outcome === "infrastructure-lost");
  const counted = runs.length - lost.length;
  const ready = runs.filter((r) => r.outcome === "ready").length;
  return {
    ready,
    counted,
    rate: counted === 0 ? null : ready / counted,
    infrastructureLost: lost.map((r) => r.target).sort(),
  };
}
