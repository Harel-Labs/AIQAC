import { deltasOf, type Transition } from "@qarth/capture";
import { candidateKey, compareCandidates, type Candidate } from "#src/candidates.ts";

/**
 * Pairing what was hypothesised against what test bodies produced.
 *
 * Element-level, over body-span deltas of either provenance: these arms are
 * targeting output — which legal changes no test reached — not the headline
 * number, so an inferred row still says something happened.
 *
 * The signature-diverges arm from R1 is not here. Schema candidates carry no
 * effect signature, so it is unreachable until something hypothesises one.
 */

export interface ProducedCandidate {
  readonly candidate: Candidate;
  /** How many body-span transitions carried this change. */
  readonly count: number;
}

export interface Arms {
  /** sort key: candidate. */
  readonly produced: readonly ProducedCandidate[];
  /** sort key: candidate. Legal changes no test body produced. */
  readonly hypothesisedOnly: readonly Candidate[];
  /** sort key: candidate. Empty by construction under schema candidates. */
  readonly observedOnly: readonly Candidate[];
}

export function pairArms(
  transitions: readonly Transition[],
  candidates: readonly Candidate[],
): Arms {
  const counts = new Map<string, number>();
  const observed = new Map<string, Candidate>();
  for (const transition of transitions) {
    if (transition.span !== "body") {
      continue;
    }
    for (const delta of deltasOf(transition)) {
      const change: Candidate = {
        element: delta.element,
        before: delta.before,
        after: delta.after,
      };
      const key = candidateKey(change);
      observed.set(key, change);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }

  const hypothesised = new Map(candidates.map((candidate) => [candidateKey(candidate), candidate]));
  const produced: ProducedCandidate[] = [];
  const hypothesisedOnly: Candidate[] = [];
  for (const [key, candidate] of hypothesised) {
    const count = counts.get(key);
    if (count === undefined) {
      hypothesisedOnly.push(candidate);
    } else {
      produced.push({ candidate, count });
    }
  }
  const observedOnly = [...observed]
    .filter(([key]) => !hypothesised.has(key))
    .map(([, change]) => change);

  return {
    produced: produced.sort((a, b) => compareCandidates(a.candidate, b.candidate)),
    hypothesisedOnly: hypothesisedOnly.sort(compareCandidates),
    observedOnly: observedOnly.sort(compareCandidates),
  };
}
