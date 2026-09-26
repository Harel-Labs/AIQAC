import { z } from "zod";
import {
  pinnedModelId,
  ProviderError,
  registerBackend,
  type GenerateRequest,
  type GenerateResult,
  type ModelBackend,
  type ModelIdentity,
} from "#src/provider.ts";

/**
 * Ollama provider.
 *
 * No environment reads: the host is passed explicitly, because an untracked
 * input is the thing the artifact contract exists to prevent. The CLI supplies
 * it and owns the default.
 */

export const OLLAMA_DEFAULT_HOST = "http://localhost:11434";

const tagsSchema = z.object({
  models: z.array(
    z.object({
      name: z.string(),
      digest: z.string(),
      details: z
        .object({
          parameter_size: z.string().nullish(),
          quantization_level: z.string().nullish(),
        })
        .nullish(),
    }),
  ),
});

const generateSchema = z.object({ response: z.string() });

export interface OllamaOptions {
  readonly host?: string;
  /** A cold model load is slow. This is not a fast path and should not pretend to be. */
  readonly timeoutMs?: number;
}

export function createOllamaBackend(options: OllamaOptions = {}): ModelBackend {
  const host = (options.host ?? OLLAMA_DEFAULT_HOST).replace(/\/$/, "");
  const timeoutMs = options.timeoutMs ?? 600_000;

  async function call(path: string, body?: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${host}${path}`, {
        method: body === undefined ? "GET" : "POST",
        ...(body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new ProviderError(
        `ollama unreachable at ${host} (${error instanceof Error ? error.message : "unknown"}). ` +
          `Is the daemon running?`,
      );
    }
    if (!response.ok) {
      throw new ProviderError(`ollama ${path} returned ${String(response.status)}`);
    }
    return response.json();
  }

  async function list(): Promise<readonly ModelIdentity[]> {
    const parsed = tagsSchema.safeParse(await call("/api/tags"));
    if (!parsed.success) {
      throw new ProviderError("ollama /api/tags returned an unexpected shape");
    }
    return parsed.data.models.map((m) => ({
      name: m.name,
      digest: m.digest,
      parameterSize: m.details?.parameter_size ?? null,
      quantization: m.details?.quantization_level ?? null,
    }));
  }

  async function identify(model: string): Promise<ModelIdentity | null> {
    const models = await list();
    return models.find((m) => m.name === model) ?? null;
  }

  async function generate(request: GenerateRequest): Promise<GenerateResult> {
    const identity = await identify(request.model);
    if (identity === null) {
      throw new ProviderError(
        `model "${request.model}" is not installed. Run: ollama pull ${request.model}`,
      );
    }

    const raw = await call("/api/generate", {
      model: request.model,
      prompt: request.prompt,
      stream: false,
      ...(request.params.format === "json" ? { format: "json" } : {}),
      options: {
        seed: request.params.seed,
        temperature: request.params.temperatureMilli / 1000,
      },
    });

    const parsed = generateSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ProviderError("ollama /api/generate returned an unexpected shape");
    }
    return { text: parsed.data.response, modelId: pinnedModelId("ollama", identity) };
  }

  return registerBackend({ name: "ollama", identify, list }, generate);
}
