import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  canonicalize,
  gitStamp,
  InputRecorder,
  QARTH_VERSION,
  sha256,
  writeArtifact,
  type Artifact,
} from "@qarth/core";
import {
  groundStates,
  groundingPasses,
  statesBodySchema,
  STATES_ARTIFACT,
  type ElementView,
  type StatesBody,
} from "@qarth/states";

/**
 * Parse an external model's reply into `states.json`, grounded.
 *
 * The reply arrives from outside `@qarth/model`, so the provenance must say so.
 * `external-cli/...@unpinned` is not a cosmetic label: a run generated through
 * someone's terminal cannot be reproduced from its identity, and a modelId that
 * implied otherwise would make the dataset claim a reproducibility it does not
 * have.
 */

export interface IngestManifest {
  readonly corpus: string;
  readonly promptId: string;
  readonly promptHash: string;
  readonly inputHash: string;
  readonly decoyIds: readonly string[];
  readonly elements: readonly ElementView[];
}

/** A model asked for JSON often returns it fenced, or prefaced. Recover the object. */
export function extractJson(raw: string): string {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(raw);
  const candidate = (fenced?.[1] ?? raw).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) {
    return candidate;
  }
  return candidate.slice(start, end + 1);
}

export interface IngestResult {
  readonly artifactPath: string;
  readonly body: StatesBody;
  readonly grounding: ReturnType<typeof groundStates>;
  readonly passes: boolean;
}

export async function ingestStates(options: {
  readonly manifestPath: string;
  readonly responsePath: string;
  readonly outPath: string;
  readonly modelId: string;
  readonly seed: number;
  readonly repoRoot: string;
}): Promise<IngestResult> {
  const recorder = new InputRecorder(options.repoRoot);
  const manifestText = await readFile(options.manifestPath, "utf8");
  recorder.recordRead(options.manifestPath, manifestText);
  const manifest = JSON.parse(manifestText) as IngestManifest;

  const responseText = await readFile(options.responsePath, "utf8");
  recorder.recordRead(options.responsePath, responseText);

  const body = statesBodySchema.parse(JSON.parse(extractJson(responseText)));
  const grounding = groundStates(body, manifest.elements, manifest.decoyIds);

  // There is no params hash to take: the generation happened in a terminal we
  // did not drive. Hashing a declared record of that is honest; inventing
  // `{temperature: 0}` would claim a setting nobody set.
  const paramsHash = sha256(
    canonicalize({ provider: "external-cli", params: "not-controlled", seed: options.seed }),
  );

  const artifact: Artifact<StatesBody> = {
    schema: STATES_ARTIFACT,
    producer: `@qarth/cli@${QARTH_VERSION}`,
    body,
    inputs: recorder.seal(await gitStamp(options.repoRoot)),
    provenance: {
      kind: "model",
      promptId: manifest.promptId,
      promptHash: manifest.promptHash,
      modelId: options.modelId,
      paramsHash,
      inputHash: manifest.inputHash,
    },
  };

  // writeArtifact returns the canonical content, not the path it wrote to.
  await writeArtifact(options.outPath, artifact, { repoRoot: options.repoRoot });
  return { artifactPath: options.outPath, body, grounding, passes: groundingPasses(grounding) };
}

export function statesOutPath(dir: string, corpus: string, seed: number, renamed: boolean): string {
  const suffix = renamed ? "-renamed" : "";
  return join(dir, `states-${corpus}${suffix}-seed${String(seed)}.json`);
}
