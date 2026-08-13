import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { byteCompare, toRepoRelative, type InputRecorder } from "@qarth/core";
import { type SchemaFacts } from "#src/facts.ts";
import { parsePrismaSchema } from "#src/prisma.ts";
import { replayMigrations, withMigrationConstraints, type MigrationFile } from "#src/sql.ts";

/**
 * Discovery — finding the schema on disk.
 *
 * This belongs to @qarth/detect once that exists at M01; it lives here for now
 * so the alphabet can be measured before the detector is built. When it moves,
 * the input-recording contract moves with it: every path stat-ed or read is an
 * input, because a file whose mere presence flips a decision still determines
 * the output.
 */

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "target",
  "zig-out",
  "coverage",
  ".next",
  ".turbo",
  ".qarth",
]);

const MAX_DEPTH = 5;

async function findFiles(root: string, name: string, depth = 0): Promise<string[]> {
  if (depth > MAX_DEPTH) {
    return [];
  }
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) {
        continue;
      }
      found.push(...(await findFiles(join(root, entry.name), name, depth + 1)));
    } else if (entry.name === name) {
      found.push(join(root, entry.name));
    }
  }
  return found;
}

async function readMigrations(
  dir: string,
  repoRoot: string,
  recorder: InputRecorder,
): Promise<MigrationFile[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: MigrationFile[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const path = join(dir, entry.name, "migration.sql");
    try {
      const text = await readFile(path, "utf8");
      recorder.recordRead(path, text);
      files.push({ path: toRepoRelative(repoRoot, path), text });
    } catch {
      recorder.recordStat(path);
    }
  }
  return files.sort((a, b) => byteCompare(a.path, b.path));
}

export interface LoadResult {
  readonly facts: SchemaFacts;
  /** Repo-relative path of the schema that produced these facts. */
  readonly schemaPath: string;
  readonly migrationCount: number;
}

/**
 * The target is not there at all.
 *
 * Distinct from `loadFromRepo` returning null, and the distinction is the whole
 * point: null means *we scanned and found no schema we can read*, which is a
 * finding about the repository. A missing path is a finding about the command
 * line, and reporting it as the former is how a typo becomes a measurement.
 */
export class RepoNotFoundError extends Error {
  readonly path: string;

  constructor(path: string) {
    super(`no such directory: ${path}`);
    this.name = "RepoNotFoundError";
    this.path = path;
  }
}

/**
 * Load schema facts from a repository on disk.
 *
 * Returns null when no supported schema is present. That is a legitimate answer,
 * not a failure: a library whose database is a test fixture for its own driver
 * declares no domain model, and its alphabet is empty by construction.
 */
export async function loadFromRepo(
  repoRoot: string,
  recorder: InputRecorder,
): Promise<LoadResult | null> {
  // Validate the target before scanning. A directory that does not exist has no
  // schema for trivially uninteresting reasons, and letting that fall through
  // to the null path would make a typo indistinguishable from a real result.
  try {
    if (!(await stat(repoRoot)).isDirectory()) {
      throw new RepoNotFoundError(repoRoot);
    }
  } catch (error) {
    if (error instanceof RepoNotFoundError) {
      throw error;
    }
    throw new RepoNotFoundError(repoRoot);
  }

  const candidates = (await findFiles(repoRoot, "schema.prisma")).sort(byteCompare);
  const schemaPath = candidates[0];
  if (schemaPath === undefined) {
    return null;
  }
  for (const extra of candidates) {
    recorder.recordStat(extra);
  }

  const text = await readFile(schemaPath, "utf8");
  recorder.recordRead(schemaPath, text);
  const relative = toRepoRelative(repoRoot, schemaPath);
  const base = parsePrismaSchema(text, relative);

  const migrationsDir = join(schemaPath, "..", "migrations");
  let migrations: MigrationFile[] = [];
  try {
    if ((await stat(migrationsDir)).isDirectory()) {
      migrations = await readMigrations(migrationsDir, repoRoot, recorder);
    }
  } catch {
    recorder.recordStat(migrationsDir);
  }

  const facts =
    migrations.length > 0 ? withMigrationConstraints(base, replayMigrations(migrations)) : base;

  return { facts, schemaPath: relative, migrationCount: migrations.length };
}
