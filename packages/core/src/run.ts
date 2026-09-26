import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { canonicalize } from "#src/canonical.ts";

/**
 * Run identity and the clock live here, and nowhere else.
 *
 * `writeArtifact()` accepts neither, so the only way a timestamp or a run id can
 * reach disk is through this module — which writes to runs/NNNN/manifest.json,
 * never into an artifact body.
 */

export const manifestEntrySchema = z.strictObject({
  stage: z.string().min(1),
  schema: z.string().nullable(),
  /** Repo-relative path of the artifact this stage produced, if any. */
  path: z.string().nullable(),
  durationMs: z.number().int().nonnegative(),
  outcome: z.enum(["ok", "failed", "skipped"]),
});

export type ManifestEntry = z.infer<typeof manifestEntrySchema>;

export const manifestSchema = z.strictObject({
  runId: z.string().regex(/^\d{4}$/),
  qarthVersion: z.string().min(1),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  entries: z.array(manifestEntrySchema),
});

export type Manifest = z.infer<typeof manifestSchema>;

export interface RunContext {
  readonly id: string;
  readonly dir: string;
  readonly startedAt: string;
  record(entry: ManifestEntry): void;
  close(): Promise<string>;
}

const MAX_ALLOCATION_ATTEMPTS = 64;

/**
 * Allocates the next run directory atomically.
 *
 * `mkdir` without `recursive` fails with EEXIST if the directory is already
 * there, which is the cheapest available compare-and-swap. Two concurrent runs
 * therefore never collide on an id; the loser retries with the next number.
 */
export async function openRun(qarthDir: string, qarthVersion: string): Promise<RunContext> {
  const runsDir = join(qarthDir, "runs");
  await mkdir(runsDir, { recursive: true });

  let next = (await highestRunNumber(runsDir)) + 1;
  for (let attempt = 0; attempt < MAX_ALLOCATION_ATTEMPTS; attempt += 1) {
    const id = String(next).padStart(4, "0");
    const dir = join(runsDir, id);
    try {
      await mkdir(dir);
      return makeContext(id, dir, qarthVersion);
    } catch (error) {
      if (isEexist(error)) {
        next += 1;
        continue;
      }
      throw error;
    }
  }
  throw new Error(
    `could not allocate a run directory under ${runsDir} after ${String(MAX_ALLOCATION_ATTEMPTS)} attempts`,
  );
}

function makeContext(id: string, dir: string, qarthVersion: string): RunContext {
  const startedAt = new Date().toISOString();
  const entries: ManifestEntry[] = [];

  return {
    id,
    dir,
    startedAt,
    record(entry: ManifestEntry): void {
      entries.push(manifestEntrySchema.parse(entry));
    },
    async close(): Promise<string> {
      const manifest: Manifest = {
        runId: id,
        qarthVersion,
        startedAt,
        finishedAt: new Date().toISOString(),
        entries,
      };
      const path = join(dir, "manifest.json");
      await writeFile(path, canonicalize(manifestSchema.parse(manifest)), "utf8");
      return path;
    },
  };
}

async function highestRunNumber(runsDir: string): Promise<number> {
  let highest = 0;
  const existing = await readdir(runsDir, { withFileTypes: true });
  for (const entry of existing) {
    if (!entry.isDirectory() || !/^\d{4}$/.test(entry.name)) {
      continue;
    }
    const value = Number.parseInt(entry.name, 10);
    if (value > highest) {
      highest = value;
    }
  }
  return highest;
}

function isEexist(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "EEXIST"
  );
}
