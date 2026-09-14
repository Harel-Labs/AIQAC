import { byteCompare } from "@qarth/core";
import type { CaptureElement } from "@qarth/capture";

/**
 * The hypothesised arm, from the schema alone.
 *
 * The specification's hypothesised transitions come "from schema, routes and
 * naming", and its standing pattern is "enumerate mechanically first". Routes
 * are not extracted yet, so this is the schema part: every value change an
 * element's declaration permits, plus the row appearing and disappearing. An
 * over-approximation, which the experimentation protocol calls the safe
 * direction.
 *
 * The limit, stated here rather than discovered later: candidates come from the
 * same alphabet capture reads, so no legal observed change can fall outside
 * them. `observedOnly` is empty by construction; a non-empty one is an
 * enumeration bug or vocabulary drift, not a finding about the code. What is
 * informative is the other direction — legal changes no test body produced.
 * Narrowing candidates to what a route can actually reach belongs to a route
 * reachability package, once routes exist.
 *
 * Invariants only appear and disappear with their row. Postgres refuses a write
 * that would change a committed row's CHECK outcome, so a value-to-value
 * candidate there would be a transition the database forbids.
 */

export const CANDIDATE_ORIGIN = "schema-candidate";

export interface Candidate {
  readonly element: string;
  /** Null: no row on that side. */
  readonly before: string | null;
  readonly after: string | null;
}

export function candidateKey(candidate: Candidate): string {
  return JSON.stringify([candidate.element, candidate.before, candidate.after]);
}

export function compareCandidates(a: Candidate, b: Candidate): number {
  return (
    byteCompare(a.element, b.element) ||
    byteCompare(JSON.stringify(a.before), JSON.stringify(b.before)) ||
    byteCompare(JSON.stringify(a.after), JSON.stringify(b.after))
  );
}

export function enumerateCandidates(elements: readonly CaptureElement[]): Candidate[] {
  const out = new Map<string, Candidate>();
  const add = (element: string, before: string | null, after: string | null): void => {
    const candidate = { element, before, after };
    out.set(candidateKey(candidate), candidate);
  };

  for (const element of elements) {
    // Unevaluated by capture, so no observation could ever meet a candidate.
    if (element.kind === "columnar" && element.subkind === "numeric") {
      continue;
    }
    for (const value of element.values) {
      add(element.id, null, value);
      add(element.id, value, null);
    }
    if (element.kind === "invariant") {
      continue;
    }
    for (const before of element.values) {
      for (const after of element.values) {
        if (before !== after) {
          add(element.id, before, after);
        }
      }
    }
  }
  return [...out.values()].sort(compareCandidates);
}
