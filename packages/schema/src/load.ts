import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { byteCompare, toRepoRelative, type InputRecorder } from "@qarth/core";
import { emptyFacts, type Fidelity, type SchemaFacts } from "#src/facts.ts";
import { collectPrismaNames, parsePrismaSchema } from "#src/prisma.ts";
import { replayMigrations, withMigrationConstraints, type MigrationFile } from "#src/sql.ts";
import { extractTypeOrm } from "#src/typeorm.ts";
import { findEntityFiles } from "#src/typeorm-program.ts";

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

/**
 * Every `.prisma` file, not a file called `schema.prisma`.
 *
 * Prisma supports a split schema — Formbricks declares 53 models across
 * `main.prisma` and `workflows.prisma`, and there is no `schema.prisma` at all.
 * Matching on the filename made the whole repository invisible, which is the
 * discovery path having been fitted to the first target's layout.
 */
async function findPrismaSchemas(root: string, depth = 0): Promise<string[]> {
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
      found.push(...(await findPrismaSchemas(join(root, entry.name), depth + 1)));
    } else if (entry.name.endsWith(".prisma")) {
      found.push(join(root, entry.name));
    }
  }
  return found;
}

/**
 * The migration directory, which is not reliably named or placed.
 *
 * documenso: `packages/prisma/migrations/` beside the schema.
 * Formbricks: `packages/database/migration/` — singular, and one level up from
 * `packages/database/schema/`.
 */
async function findMigrationsDir(schemaDir: string): Promise<string | null> {
  const candidates = [
    join(schemaDir, "migrations"),
    join(schemaDir, "migration"),
    join(schemaDir, "..", "migrations"),
    join(schemaDir, "..", "migration"),
  ];
  for (const candidate of candidates) {
    try {
      if ((await stat(candidate)).isDirectory()) {
        return candidate;
      }
    } catch {
      /* not this one */
    }
  }
  return null;
}

/** Fold several parsed schema files into one fact set. */
function mergeFacts(parts: readonly SchemaFacts[]): SchemaFacts {
  const base = parts[0];
  if (base === undefined) {
    return emptyFacts("prisma");
  }
  const byTableName = (a: { table: string; name: string }, b: { table: string; name: string }) =>
    byteCompare(a.table, b.table) || byteCompare(a.name, b.name);
  return {
    ...base,
    tables: parts.flatMap((p) => p.tables).sort((a, b) => byteCompare(a.name, b.name)),
    columns: parts.flatMap((p) => p.columns).sort(byTableName),
    enums: parts.flatMap((p) => p.enums).sort((a, b) => byteCompare(a.name, b.name)),
    constraints: parts.flatMap((p) => p.constraints).sort(byTableName),
    unparsed: parts
      .flatMap((p) => p.unparsed)
      .sort((a, b) => byteCompare(a.source, b.source) || a.line - b.line),
  };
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
 * TypeORM: entities are found by content, not by filename convention, because
 * no convention is reliable across repositories.
 *
 * Fidelity depends on the target's dependencies being installed. Without them
 * the checker cannot resolve imported base classes, and mixin-inherited columns
 * degrade — a real cost of the static path, and the reason `unparsed` carries
 * the count rather than the caller assuming completeness.
 */
async function loadTypeOrm(repoRoot: string, recorder: InputRecorder): Promise<LoadResult | null> {
  const files = await findEntityFiles(repoRoot);
  if (files.length === 0) {
    return null;
  }
  for (const file of files) {
    recorder.recordRead(file, await readFile(file, "utf8"));
  }

  // Without the target's dependencies the checker cannot resolve imported base
  // classes, so inherited members go missing — silently, unless it is recorded.
  // n8n's createdAt and updatedAt vanish for exactly this reason.
  const modulesDir = join(repoRoot, "node_modules");
  let fidelity: Fidelity = "degraded";
  try {
    if ((await stat(modulesDir)).isDirectory()) {
      fidelity = "full";
    }
  } catch {
    recorder.recordStat(modulesDir);
  }

  const { facts, entityCount } = extractTypeOrm(files, repoRoot, fidelity);
  if (entityCount === 0) {
    return null;
  }
  const first = files[0];
  return {
    facts,
    schemaPath: first === undefined ? "" : toRepoRelative(repoRoot, first),
    migrationCount: 0,
  };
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

  const schemas = (await findPrismaSchemas(repoRoot)).sort(byteCompare);
  const primary = schemas[0];
  if (primary === undefined) {
    return loadTypeOrm(repoRoot, recorder);
  }

  // Every schema file contributes. A split schema is one schema — which means
  // names must be unioned BEFORE any file is parsed, or every cross-file
  // relation resolves against a model table that has not heard of its target.
  const texts: { path: string; text: string }[] = [];
  for (const path of schemas) {
    const text = await readFile(path, "utf8");
    recorder.recordRead(path, text);
    texts.push({ path, text });
  }
  const enumNames = new Set<string>();
  const modelNames = new Set<string>();
  for (const { text } of texts) {
    const names = collectPrismaNames(text);
    for (const name of names.enumNames) {
      enumNames.add(name);
    }
    for (const name of names.modelNames) {
      modelNames.add(name);
    }
  }
  const scope = { enumNames, modelNames };

  const parts: SchemaFacts[] = texts.map(({ path, text }) =>
    parsePrismaSchema(text, toRepoRelative(repoRoot, path), scope),
  );
  const base = mergeFacts(parts);

  const migrationsDir = await findMigrationsDir(join(primary, ".."));
  const migrations: MigrationFile[] =
    migrationsDir === null ? [] : await readMigrations(migrationsDir, repoRoot, recorder);

  const facts =
    migrations.length > 0
      ? withMigrationConstraints(base, replayMigrations(migrations), migrations.length)
      : base;

  return {
    facts,
    schemaPath: toRepoRelative(repoRoot, primary),
    migrationCount: migrations.length,
  };
}
