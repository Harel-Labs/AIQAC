import { byteCompare } from "@qarth/core";
import type { CaptureElement, Transition } from "@qarth/capture";
import { z } from "zod";
import { pairArms } from "#src/arms.ts";
import { compareCandidates, enumerateCandidates } from "#src/candidates.ts";
import { TEST_VERDICTS, writeDensity } from "#src/density.ts";
import { compareEdges, observedEdges } from "#src/project.ts";
import type { StateView, TestRecord } from "#src/views.ts";

/**
 * `graph.json` — the diff the specification calls the deliverable.
 *
 * Density and verdicts need only transitions and the test list. Observed edges
 * need states, and are empty without them. The arms need the vocabulary. Every
 * number here is computed from those artifacts deterministically; nothing on
 * this path reaches a model.
 */

export const GRAPH_ARTIFACT = "qarth.dev/graph/1";

const count = z.number().int().nonnegative();
const positive = z.number().int().positive();

const candidateSchema = z.strictObject({
  element: z.string().min(1),
  before: z.string().nullable(),
  after: z.string().nullable(),
});

/** Strictly ascending: a repeated entry is as wrong as a misplaced one. */
function strictlySorted<T>(items: readonly T[], compare: (a: T, b: T) => number): boolean {
  for (let i = 1; i < items.length; i += 1) {
    const previous = items[i - 1];
    const current = items[i];
    if (previous !== undefined && current !== undefined && compare(previous, current) >= 0) {
      return false;
    }
  }
  return true;
}

export const graphBodySchema = z
  .strictObject({
    density: z.strictObject({
      tests: count,
      wrote: count,
      changedValuation: count,
      crossedState: count.nullable(),
      inferredOnly: count,
      wroteRatio: count,
      changedValuationRatio: count,
      crossedStateRatio: count.nullable(),
    }),
    /** sort key: testId, byte-wise. */
    tests: z.array(
      z.strictObject({
        testId: z.string().min(1),
        verdict: z.enum(TEST_VERDICTS),
        inferredOnly: z.boolean(),
      }),
    ),
    /** sort key: anchorTable, then exited, then entered — byte-wise over their JSON. */
    observedEdges: z.array(
      z.strictObject({
        anchorTable: z.string().min(1),
        exited: z.array(z.string()),
        entered: z.array(z.string()),
        count: positive,
      }),
    ),
    arms: z.strictObject({
      /** sort key: candidate. */
      produced: z.array(z.strictObject({ candidate: candidateSchema, count: positive })),
      /** sort key: candidate. */
      hypothesisedOnly: z.array(candidateSchema),
      /** sort key: candidate. Empty by construction while hypotheses are schema candidates. */
      observedOnly: z.array(candidateSchema),
    }),
  })
  .superRefine((body, ctx) => {
    const checks: [boolean, string][] = [
      [strictlySorted(body.tests, (a, b) => byteCompare(a.testId, b.testId)), "tests"],
      [strictlySorted(body.observedEdges, compareEdges), "observedEdges"],
      [
        strictlySorted(body.arms.produced, (a, b) => compareCandidates(a.candidate, b.candidate)),
        "arms.produced",
      ],
      [strictlySorted(body.arms.hypothesisedOnly, compareCandidates), "arms.hypothesisedOnly"],
      [strictlySorted(body.arms.observedOnly, compareCandidates), "arms.observedOnly"],
    ];
    for (const [sorted, field] of checks) {
      if (!sorted) {
        ctx.addIssue({
          code: "custom",
          message: `${field} must be unique and in its declared sort order`,
        });
      }
    }
  });
export type GraphBody = z.infer<typeof graphBodySchema>;

export interface GraphInput {
  readonly tests: readonly TestRecord[];
  readonly transitions: readonly Transition[];
  readonly elements: readonly CaptureElement[];
  /** Null when no states.json exists yet. Density and verdicts do not wait for it. */
  readonly states: readonly StateView[] | null;
}

export function assembleGraph(input: GraphInput): GraphBody {
  const density = writeDensity(input.tests, input.transitions, input.states);
  return graphBodySchema.parse({
    density: density.counts,
    tests: density.perTest,
    observedEdges: input.states === null ? [] : observedEdges(input.transitions, input.states),
    arms: pairArms(input.transitions, enumerateCandidates(input.elements)),
  });
}
