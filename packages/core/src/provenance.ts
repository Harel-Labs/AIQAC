import { z } from "zod";

/**
 * Provenance is content-derived only.
 *
 * The temptation is to spread the model SDK's response object in here — it
 * carries a response id, latency and token counts, and they are right there.
 * Doing so kills byte-identity for every model artifact. `strictObject` makes
 * that a parse error rather than a slow discovery.
 *
 * Anything temporal belongs in runs/NNNN/manifest.json.
 */
export const provenanceSchema = z.discriminatedUnion("kind", [
  /** Observed directly, no inference. */
  z.strictObject({ kind: z.literal("direct") }),

  /** Bounded by a deterministic marker — e.g. a write inside one test's span. */
  z.strictObject({ kind: z.literal("bounded") }),

  /** Attributed by a heuristic. Never counts toward a headline number. */
  z.strictObject({ kind: z.literal("inferred") }),

  /** Written by reading the implementation. Counts against the node's score. */
  z.strictObject({ kind: z.literal("derived-from-code") }),

  /** Written from intent that predates the code. The strong case. */
  z.strictObject({ kind: z.literal("derived-from-ticket") }),

  z.strictObject({
    kind: z.literal("model"),
    promptId: z.string().min(1),
    promptHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    modelId: z.string().min(1),
    paramsHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    inputHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  }),
]);

export type Provenance = z.infer<typeof provenanceSchema>;

/** Schemas whose artifacts must be byte-identical given identical inputs. */
const DETERMINISTIC_KINDS = new Set<Provenance["kind"]>([
  "direct",
  "bounded",
  "inferred",
  "derived-from-code",
  "derived-from-ticket",
]);

/**
 * Model artifacts drift even at temperature zero. A determinism gate that does
 * not exclude them fails on the first profile run, gets disabled, and takes the
 * real check down with it.
 */
export function isDeterministic(provenance: Provenance): boolean {
  return DETERMINISTIC_KINDS.has(provenance.kind);
}
