import { canonicalize, sha256 } from "@qarth/core";
import type { z } from "zod";

/**
 * The prompt registry.
 *
 * A prompt is a versioned, hashed artifact in its own right. `template` is what
 * gets hashed; `render` interpolates the input into it. Keeping those separate
 * is what lets a prompt change and an input change be told apart in the
 * provenance — hash the rendered text and the two are conflated forever.
 */

export interface PromptDefinition<TInput, TOutput> {
  readonly id: string;
  readonly version: number;
  /** Hashed. Change this and every artifact produced by it is visibly stale. */
  readonly template: string;
  readonly render: (input: TInput) => string;
  readonly output: z.ZodType<TOutput>;
}

export function definePrompt<TInput, TOutput>(
  definition: PromptDefinition<TInput, TOutput>,
): PromptDefinition<TInput, TOutput> {
  return definition;
}

/**
 * Content-derived: id, version and template only. No input, no timestamp.
 *
 * The parameter is the hashed subset rather than the whole definition, so the
 * signature states what contributes to the hash instead of leaving it to the
 * body — and `render` stays out of it, where a function's identity has no
 * business being.
 */
export function promptHash(definition: {
  readonly id: string;
  readonly version: number;
  readonly template: string;
}): string {
  return sha256(
    canonicalize({
      id: definition.id,
      version: definition.version,
      template: definition.template,
    }),
  );
}
