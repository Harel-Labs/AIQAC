import { byteCompare } from "@qarth/core";
import type { ElementValuation, Transition } from "@qarth/capture";
import type { StateView } from "#src/views.ts";

/**
 * Projecting element-level transitions onto states.
 *
 * A state is a predicate: it holds on a side of a transition when every one of
 * its valuations matches that side. Entered is false-before, true-after; exited
 * the reverse. States overlap, so one transition can enter several and exit
 * several — there is no assignment of an instance to a single state.
 *
 * Three outcomes per state, never two. A state whose elements are all absent
 * from the transition is about some other table and is skipped. A state with
 * only some of them present cannot be decided — an element was unreadable, or
 * the state spans tables — and is reported `unevaluable` rather than quietly
 * treated as not holding.
 */

export interface Projection {
  /** sort key: state key, byte-wise. */
  readonly entered: readonly string[];
  readonly exited: readonly string[];
  readonly unevaluable: readonly string[];
}

export function projectTransition(
  transition: { readonly valuations: readonly ElementValuation[] },
  states: readonly StateView[],
): Projection {
  const byElement = new Map(transition.valuations.map((v) => [v.element, v]));
  const entered: string[] = [];
  const exited: string[] = [];
  const unevaluable: string[] = [];

  for (const state of states) {
    const present = state.valuations.filter((v) => byElement.has(v.element)).length;
    if (present === 0) {
      continue;
    }
    if (present < state.valuations.length) {
      unevaluable.push(state.key);
      continue;
    }
    const holds = (side: "before" | "after"): boolean =>
      state.valuations.every((v) => byElement.get(v.element)?.[side] === v.value);
    const before = holds("before");
    const after = holds("after");
    if (!before && after) {
      entered.push(state.key);
    } else if (before && !after) {
      exited.push(state.key);
    }
  }

  return {
    entered: entered.sort(byteCompare),
    exited: exited.sort(byteCompare),
    unevaluable: unevaluable.sort(byteCompare),
  };
}

export interface ObservedEdge {
  readonly anchorTable: string;
  readonly exited: readonly string[];
  readonly entered: readonly string[];
  readonly count: number;
}

export function compareEdges(a: ObservedEdge, b: ObservedEdge): number {
  return (
    byteCompare(a.anchorTable, b.anchorTable) ||
    byteCompare(JSON.stringify(a.exited), JSON.stringify(b.exited)) ||
    byteCompare(JSON.stringify(a.entered), JSON.stringify(b.entered))
  );
}

/**
 * The observed state graph: every body-span transition that crossed a state
 * boundary, grouped by what it left and what it reached. Setup and teardown
 * build and dismantle the world; the edges are what test bodies did.
 */
export function observedEdges(
  transitions: readonly Transition[],
  states: readonly StateView[],
): ObservedEdge[] {
  const edges = new Map<
    string,
    { anchorTable: string; exited: readonly string[]; entered: readonly string[]; count: number }
  >();
  for (const transition of transitions) {
    if (transition.span !== "body") {
      continue;
    }
    const { entered, exited } = projectTransition(transition, states);
    if (entered.length === 0 && exited.length === 0) {
      continue;
    }
    const key = JSON.stringify([transition.anchorTable, exited, entered]);
    const existing = edges.get(key);
    if (existing === undefined) {
      edges.set(key, { anchorTable: transition.anchorTable, exited, entered, count: 1 });
    } else {
      existing.count += 1;
    }
  }
  return [...edges.values()].sort(compareEdges);
}
