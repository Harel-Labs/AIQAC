import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { canonicalize } from "#src/canonical.ts";
import { inputSetSchema, type InputSet } from "#src/inputs.ts";
import { provenanceSchema, type Provenance } from "#src/provenance.ts";

/** `qarth.dev/<name>/<version>` — versioned per artifact, never globally. */
export const SCHEMA_ID = /^qarth\.dev\/[a-z][a-z0-9-]*\/[1-9]\d*$/;

export interface Artifact<B> {
  readonly schema: string;
  /** Includes parser versions: a TS bump changes output for identical inputs. */
  readonly producer: string;
  readonly inputs: InputSet;
  readonly provenance: Provenance;
  readonly body: B;
}

export const envelopeSchema = z.strictObject({
  schema: z.string().regex(SCHEMA_ID, "expected qarth.dev/<name>/<version>"),
  producer: z.string().min(1),
  inputs: inputSetSchema,
  provenance: provenanceSchema,
  body: z.unknown(),
});

export class ArtifactError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArtifactError";
  }
}

export interface WriteArtifactOptions {
  /** Absolute repo root, used to reject machine-specific paths in the body. */
  readonly repoRoot: string;
}

/**
 * The single artifact writer.
 *
 * Note the signature: no clock and no run id. Run-scoped metadata lives only in
 * runs/NNNN/manifest.json, and there is deliberately no parameter through which
 * a timestamp could arrive — which is what keeps byte-identity a property of the
 * type rather than of everyone's discipline.
 */
export async function writeArtifact(
  destPath: string,
  artifact: Artifact<unknown>,
  opts: WriteArtifactOptions,
): Promise<string> {
  const parsed = envelopeSchema.safeParse(artifact);
  if (!parsed.success) {
    throw new ArtifactError(
      `invalid artifact envelope for ${artifact.schema}: ${parsed.error.message}`,
    );
  }

  // Key order here is irrelevant — canonicalize sorts. It is written in reading
  // order anyway so the source matches the file.
  const content = canonicalize(
    {
      schema: artifact.schema,
      producer: artifact.producer,
      inputs: artifact.inputs,
      provenance: artifact.provenance,
      body: artifact.body,
    },
    { repoRoot: opts.repoRoot },
  );

  await mkdir(dirname(destPath), { recursive: true });
  await writeFile(destPath, content, "utf8");
  return content;
}

/**
 * Reads and validates an envelope, rejecting any schema id that is not exactly
 * the one expected.
 *
 * Disk-as-canonical is only safe if a stale reader fails loudly — best-effort
 * parsing of a future artifact is how a committed dataset silently rots.
 *
 * This returns `body` as `unknown` on purpose. A generic `readArtifact<T>()`
 * would let the caller choose the type, which for branded evidence is free
 * forgery; branded readers live beside their schemas and parse before minting.
 */
export async function readEnvelope(
  path: string,
  expectedSchema: string,
): Promise<Artifact<unknown>> {
  const raw: unknown = JSON.parse(await readFile(path, "utf8"));
  const parsed = envelopeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ArtifactError(`${path} is not a valid qarth artifact: ${parsed.error.message}`);
  }
  if (parsed.data.schema !== expectedSchema) {
    throw new ArtifactError(
      `${path} declares schema ${parsed.data.schema}, expected ${expectedSchema}. ` +
        `Run 'qarth migrate' — this reader does not best-effort parse.`,
    );
  }
  return parsed.data;
}
