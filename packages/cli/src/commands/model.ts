import { readEnv } from "@qarth/core";
import {
  createOllamaBackend,
  createOpenRouterBackend,
  OLLAMA_DEFAULT_HOST,
  probeBackend,
  ProviderError,
  type ModelBackend,
} from "@qarth/model";

/**
 * `qarth model list` · `qarth model check [model]`
 *
 * A printer. The probe itself lives in @qarth/model, because prompts belong
 * with whoever owns generation.
 */

interface Options {
  readonly sub: string;
  readonly model: string | null;
  readonly provider: "ollama" | "openrouter";
  readonly host: string | null;
  readonly apiKey: string | null;
}

const DEFAULT_MODEL = {
  ollama: "llama3.2:latest",
  openrouter: "meta-llama/llama-3.3-70b-instruct",
};

function parse(argv: readonly string[]): Options {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg !== undefined && arg.startsWith("--")) {
      flags.set(arg.slice(2), argv[i + 1] ?? "");
      i += 1;
    } else if (arg !== undefined) {
      positional.push(arg);
    }
  }
  const provider = flags.get("provider") === "openrouter" ? "openrouter" : "ollama";
  return {
    sub: positional[0] ?? "list",
    model: positional[1] ?? null,
    provider,
    host: flags.get("host") ?? null,
    apiKey: flags.get("api-key") ?? readEnv("OPENROUTER_API_KEY"),
  };
}

function backendFor(options: Options): ModelBackend {
  if (options.provider === "openrouter") {
    if (options.apiKey === null) {
      throw new ProviderError("openrouter needs a key. Set OPENROUTER_API_KEY or pass --api-key.");
    }
    return createOpenRouterBackend({
      apiKey: options.apiKey,
      ...(options.host === null ? {} : { host: options.host }),
    });
  }
  return createOllamaBackend({ host: options.host ?? OLLAMA_DEFAULT_HOST });
}

async function list(backend: ModelBackend, provider: string): Promise<number> {
  const models = await backend.list();
  if (models.length === 0) {
    console.log("no models available.");
    return 0;
  }
  // OpenRouter lists hundreds; the local list is the one worth printing whole.
  const shown = provider === "openrouter" ? models.slice(0, 40) : models;
  for (const m of shown) {
    const size = (m.parameterSize ?? "—").padStart(7);
    const pin = m.digest === null ? "unpinned" : m.digest.slice(0, 12);
    console.log(`  ${m.name.padEnd(44)} ${size}  ${pin}`);
  }
  if (shown.length < models.length) {
    console.log(`  … ${String(models.length - shown.length)} more`);
  }
  return 0;
}

async function check(backend: ModelBackend, model: string): Promise<number> {
  const probe = await probeBackend(backend, model);
  if (probe === null) {
    console.error(`model "${model}" is not available from this provider.`);
    return 1;
  }

  const { identity } = probe;
  const size = identity.parameterSize === null ? "" : `  ${identity.parameterSize}`;
  console.log(`model       ${identity.name}${size} ${identity.quantization ?? ""}`.trimEnd());
  console.log(`recorded as ${probe.modelId}`);
  console.log(`promptHash  ${probe.promptHash.slice(0, 26)}…`);
  console.log(`round-trip  ok — asked ${String(probe.asked)}, returned ${String(probe.returned)}`);

  if (probe.pinned) {
    console.log("pinning     by digest — a result here is reproducible from its identity");
  } else {
    console.log("pinning     NONE — hosted weights can change between calls");
    console.log("            any result recorded against this model is weaker for it");
  }

  if (probe.noiseFloorClean) {
    console.log("noise floor clean — same seed twice is byte-identical");
    console.log("            a stability measurement here resolves to the model's own choices");
  } else {
    console.log("noise floor DIRTY — same seed twice differed");
    console.log("            no stability measurement on this provider resolves below this");
  }
  return 0;
}

export async function modelCommand(argv: readonly string[]): Promise<number> {
  const options = parse(argv);

  try {
    const backend = backendFor(options);
    switch (options.sub) {
      case "list":
        return await list(backend, options.provider);
      case "check":
        return await check(backend, options.model ?? DEFAULT_MODEL[options.provider]);
      default:
        console.error(`qarth model: unknown subcommand "${options.sub}"`);
        console.error(
          "usage: qarth model [list|check] [model] [--provider ollama|openrouter] [--host <url>] [--api-key <key>]",
        );
        return 64;
    }
  } catch (error) {
    if (error instanceof ProviderError) {
      console.error(error.message);
      return 1;
    }
    throw error;
  }
}
