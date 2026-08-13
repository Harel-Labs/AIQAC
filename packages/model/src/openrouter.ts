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
 * OpenRouter — BYOK, hosted.
 *
 * Three ways this is weaker than the local backend, all of them recorded rather
 * than hidden:
 *
 *   1. **Unpinnable.** There is no content digest. `identity.digest` is null and
 *      the model id carries `@unpinned`, so an artifact produced here is
 *      visibly less reproducible than one produced against Ollama.
 *   2. **Routing.** The same model id can be served by different upstream
 *      providers between calls. The response reports what actually served it,
 *      and that is what goes into provenance — not what was asked for.
 *   3. **Seeds are advisory.** Most upstreams do not honour them, so the noise
 *      floor will likely be dirty. `qarth model check` measures it rather than
 *      assuming, which is exactly why that command exists.
 *
 * The key is passed in, never read from the environment here — @qarth/core owns
 * the only door to untracked input.
 */

export const OPENROUTER_DEFAULT_HOST = "https://openrouter.ai/api/v1";

const modelsSchema = z.object({
  data: z.array(z.object({ id: z.string(), name: z.string().nullish() })),
});

const completionSchema = z.object({
  /** What actually served the request, which may differ from what was asked. */
  model: z.string().nullish(),
  choices: z
    .array(z.object({ message: z.object({ content: z.string().nullish() }).nullish() }))
    .min(1),
});

export interface OpenRouterOptions {
  readonly apiKey: string;
  readonly host?: string;
  readonly timeoutMs?: number;
  /** Sent as X-Title. Cosmetic, appears in the OpenRouter dashboard. */
  readonly appName?: string;
}

export function createOpenRouterBackend(options: OpenRouterOptions): ModelBackend {
  if (options.apiKey.trim() === "") {
    throw new ProviderError("openrouter requires an API key");
  }
  const host = (options.host ?? OPENROUTER_DEFAULT_HOST).replace(/\/$/, "");
  const timeoutMs = options.timeoutMs ?? 300_000;

  async function call(path: string, body?: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${host}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          "x-title": options.appName ?? "qarth",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new ProviderError(
        `openrouter unreachable at ${host} (${error instanceof Error ? error.message : "unknown"})`,
      );
    }
    if (response.status === 401) {
      throw new ProviderError("openrouter rejected the API key (401)");
    }
    if (!response.ok) {
      // The body may carry a useful message, but it may also echo the request.
      // Take the status only — an error path is a bad place to start logging
      // things that might contain a key.
      throw new ProviderError(`openrouter ${path} returned ${String(response.status)}`);
    }
    return response.json();
  }

  async function list(): Promise<readonly ModelIdentity[]> {
    const parsed = modelsSchema.safeParse(await call("/models"));
    if (!parsed.success) {
      throw new ProviderError("openrouter /models returned an unexpected shape");
    }
    return parsed.data.data.map((m) => ({
      name: m.id,
      digest: null,
      parameterSize: null,
      quantization: null,
    }));
  }

  async function identify(model: string): Promise<ModelIdentity | null> {
    const models = await list();
    return models.find((m) => m.name === model) ?? null;
  }

  async function generate(request: GenerateRequest): Promise<GenerateResult> {
    const raw = await call("/chat/completions", {
      model: request.model,
      messages: [{ role: "user", content: request.prompt }],
      ...(request.params.format === "json" ? { response_format: { type: "json_object" } } : {}),
      temperature: request.params.temperatureMilli / 1000,
      seed: request.params.seed,
    });

    const parsed = completionSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ProviderError("openrouter /chat/completions returned an unexpected shape");
    }
    const text = parsed.data.choices[0]?.message?.content;
    if (text === undefined || text === null) {
      throw new ProviderError("openrouter returned a completion with no content");
    }

    // Provenance records what served the request, not what was requested.
    const served = parsed.data.model ?? request.model;
    return {
      text,
      modelId: pinnedModelId("openrouter", {
        name: served,
        digest: null,
        parameterSize: null,
        quantization: null,
      }),
    };
  }

  return registerBackend({ name: "openrouter", identify, list }, generate);
}
