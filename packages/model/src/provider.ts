import { z } from "zod";

/**
 * The model boundary.
 *
 * Inference is served locally from Ollama. That is stronger than the BYOK story
 * the user-flow document assumed: `local is not offline` was listed there as a
 * claim that would cost credibility the first time it was tested, and for this
 * stage it is now simply true — no prompt leaves the machine.
 *
 * Two properties this buys that a hosted API cannot:
 *
 *   1. `seed` is honoured, so the same seed twice establishes a NOISE FLOOR.
 *      Selection instability can then be separated from infrastructure
 *      nondeterminism, which is not separable when a provider batches.
 *   2. Models are cheap to swap, so an experiment can sweep model sizes rather
 *      than reporting one model's result as the mechanism's result.
 */

/**
 * Temperature in thousandths: 0 is greedy, 700 is 0.7.
 *
 * Not a float, because params are hashed with the canonical writer and artifact
 * bodies carry no floats. The constraint produces a better API than it costs.
 */
export const generateParamsSchema = z.strictObject({
  seed: z.number().int().nonnegative(),
  temperatureMilli: z.number().int().min(0).max(2000),
  /** `json` asks for structurally valid JSON. It does NOT constrain values. */
  format: z.enum(["json", "text"]),
});

export type GenerateParams = z.infer<typeof generateParamsSchema>;

export const GREEDY: GenerateParams = { seed: 0, temperatureMilli: 0, format: "json" };

/**
 * A model is pinned by digest, not by tag.
 *
 * Tags move. `llama3.2:latest` on two machines is not necessarily the same
 * weights, and an experiment whose model identity drifts underneath it is not
 * reproducible — the discipline the corpus already applies to commit SHAs.
 */
export interface ModelIdentity {
  readonly name: string;
  /**
   * Content digest, or **null for a hosted model**.
   *
   * This asymmetry is real and should not be smoothed over. A local model is
   * a file with a hash. `anthropic/claude-sonnet-4` is a name pointing at
   * weights that can change underneath you between two calls, and a routed
   * request may not even reach the same provider twice. A result produced
   * against an unpinnable model is less reproducible than one produced
   * locally, and the artifact has to say so.
   */
  readonly digest: string | null;
  readonly parameterSize: string | null;
  readonly quantization: string | null;
}

/**
 * `ollama/llama3.2:latest@a80c4f17acd5` — pinned.
 * `openrouter/anthropic/claude-sonnet-4@unpinned` — not, and greppably so.
 */
export function pinnedModelId(provider: string, identity: ModelIdentity): string {
  const pin = identity.digest === null ? "unpinned" : identity.digest.slice(0, 12);
  return `${provider}/${identity.name}@${pin}`;
}

/** Whether a result from this model can be reproduced from its identity alone. */
export function isPinned(identity: ModelIdentity): boolean {
  return identity.digest !== null;
}

/**
 * The public handle. Note what is absent: there is no way to generate from it.
 *
 * CLAUDE.md marks the no-raw-`complete(prompt: string)` rule as load-bearing,
 * because a `string` parameter launders every nominal type at the call site and
 * the evidence wall does not survive that. Exporting a provider whose
 * `generate` is public would re-open exactly that door, so generation lives in
 * a module-private table keyed on the handle and is reachable only through
 * `run()`.
 */
export interface ModelBackend {
  readonly name: string;
  identify(model: string): Promise<ModelIdentity | null>;
  list(): Promise<readonly ModelIdentity[]>;
}

export interface GenerateRequest {
  readonly model: string;
  readonly prompt: string;
  readonly params: GenerateParams;
}

export interface GenerateResult {
  readonly text: string;
  readonly modelId: string;
}

export type GenerateFn = (request: GenerateRequest) => Promise<GenerateResult>;

const GENERATORS = new WeakMap<ModelBackend, GenerateFn>();

/** Providers call this. It is not exported from the package index. */
export function registerBackend<T extends ModelBackend>(handle: T, generate: GenerateFn): T {
  GENERATORS.set(handle, generate);
  return handle;
}

/** `run()` calls this. Also not exported from the package index. */
export function generatorFor(handle: ModelBackend): GenerateFn {
  const generate = GENERATORS.get(handle);
  if (generate === undefined) {
    throw new ProviderError(
      "backend was not created by a provider factory in @qarth/model — " +
        "generation is reachable only through run()",
    );
  }
  return generate;
}

export class ProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderError";
  }
}
