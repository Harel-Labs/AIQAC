/**
 * Note what is NOT exported: `generatorFor`, `registerBackend`, and any way to
 * send an arbitrary string to a model. Generation is reachable only through
 * `run()`, against a registered prompt whose input type the prompt declares.
 */

export {
  generateParamsSchema,
  GREEDY,
  isPinned,
  pinnedModelId,
  ProviderError,
  type GenerateParams,
  type ModelBackend,
  type ModelIdentity,
} from "#src/provider.ts";

export { createOllamaBackend, OLLAMA_DEFAULT_HOST, type OllamaOptions } from "#src/ollama.ts";

export {
  createOpenRouterBackend,
  OPENROUTER_DEFAULT_HOST,
  type OpenRouterOptions,
} from "#src/openrouter.ts";

export { definePrompt, promptHash, type PromptDefinition } from "#src/registry.ts";

export { probeBackend, type ProbeResult } from "#src/probe.ts";

export { ModelOutputError, run, type RunOptions, type RunResult } from "#src/run.ts";
