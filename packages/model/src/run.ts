import { canonicalize, sha256, type Provenance } from "@qarth/core";
import { promptHash, type PromptDefinition } from "#src/registry.ts";
import { generatorFor, GREEDY, type GenerateParams, type ModelBackend } from "#src/provider.ts";

/**
 * The only way to reach a model.
 *
 * There is deliberately no `complete(prompt: string)` in this package's index.
 * A `string` parameter launders every nominal type at the call site, and the
 * evidence wall cannot survive that — the branded evidence types in
 * @qarth/core are only as strong as the absence of a stringly-typed door.
 *
 * So a caller must go through a registered prompt, whose input type is declared
 * by the prompt itself.
 */

export interface RunOptions {
  readonly backend: ModelBackend;
  readonly model: string;
  readonly params?: GenerateParams;
}

export interface RunResult<TOutput> {
  readonly value: TOutput;
  /** Content-derived only. No latency, no token counts, by construction. */
  readonly provenance: Provenance;
  /** Kept for runs/NNNN/, never for the canonical artifact body. */
  readonly raw: string;
  readonly renderedPrompt: string;
}

export class ModelOutputError extends Error {
  readonly raw: string;

  constructor(message: string, raw: string) {
    super(message);
    this.name = "ModelOutputError";
    this.raw = raw;
  }
}

function paramsHash(params: GenerateParams): string {
  return sha256(canonicalize(params));
}

export async function run<TInput, TOutput>(
  prompt: PromptDefinition<TInput, TOutput>,
  input: TInput,
  options: RunOptions,
): Promise<RunResult<TOutput>> {
  const params = options.params ?? GREEDY;
  const renderedPrompt = prompt.render(input);

  const generate = generatorFor(options.backend);
  const result = await generate({
    model: options.model,
    prompt: renderedPrompt,
    params,
  });

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(result.text);
  } catch {
    throw new ModelOutputError(
      `${prompt.id} did not return valid JSON. This is a finding, not a crash — ` +
        `record it and check the model size before blaming the prompt.`,
      result.text,
    );
  }

  const parsed = prompt.output.safeParse(parsedJson);
  if (!parsed.success) {
    throw new ModelOutputError(
      `${prompt.id} returned JSON that does not satisfy its output schema: ${parsed.error.message}`,
      result.text,
    );
  }

  return {
    value: parsed.data,
    provenance: {
      kind: "model",
      promptId: prompt.id,
      promptHash: promptHash(prompt),
      modelId: result.modelId,
      paramsHash: paramsHash(params),
      inputHash: sha256(canonicalize(input)),
    },
    raw: result.text,
    renderedPrompt,
  };
}
