import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { byteCompare } from "@qarth/core";
import { PsqlError, psqlScript } from "#src/psql.ts";

/**
 * Applying a target's own migration SQL, without its migration tool.
 *
 * E4 is decoupled from install (E4 protocol §01), so nothing of the target's
 * runs here: every `migration.sql` goes to psql in timestamp order, as one
 * stdin stream with a marker before each file. A directory holding a
 * `migration.ts` instead is not applied — it is listed, and the census gate
 * after this decides whether skipping it cost a table.
 *
 * psql runs each statement in its own transaction. Prisma sends a file as one
 * multi-statement query, so this is the more permissive of the two; a file that
 * only applies under psql would still show up in the census.
 */

export const MIGRATION_DIR = /^\d{14}_/;

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".turbo",
  ".qarth",
  "coverage",
]);
const MAX_DEPTH = 6;

export interface MigrationPlan {
  /** Repo-relative. */
  readonly directory: string;
  /** Byte order of directory name, which for these names is timestamp order. */
  readonly sql: readonly { readonly name: string; readonly path: string }[];
  /** Directory names holding `migration.ts` and no `migration.sql`. */
  readonly typeScript: readonly string[];
}

export class MigrationPlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MigrationPlanError";
  }
}

interface Group {
  readonly directory: string;
  readonly sql: { name: string; path: string }[];
  readonly typeScript: string[];
}

async function inspect(directory: string): Promise<Group> {
  const group: Group = { directory, sql: [], typeScript: [] };
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !MIGRATION_DIR.test(entry.name)) {
      continue;
    }
    const inner = await readdir(join(directory, entry.name)).catch((): string[] => []);
    if (inner.includes("migration.sql")) {
      group.sql.push({ name: entry.name, path: join(directory, entry.name, "migration.sql") });
    } else if (inner.includes("migration.ts")) {
      group.typeScript.push(entry.name);
    }
  }
  return group;
}

async function findGroups(root: string, directory: string, depth: number): Promise<Group[]> {
  if (depth > MAX_DEPTH) {
    return [];
  }
  const group = await inspect(directory);
  const found = group.sql.length + group.typeScript.length > 0 ? [group] : [];
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isDirectory() && !SKIP_DIRS.has(entry.name) && !MIGRATION_DIR.test(entry.name)) {
      found.push(...(await findGroups(root, join(directory, entry.name), depth + 1)));
    }
  }
  return found;
}

export async function planMigrations(root: string): Promise<MigrationPlan> {
  const groups = await findGroups(root, root, 0);
  const only = groups[0];
  if (only === undefined) {
    throw new MigrationPlanError("no directory of timestamped migrations found");
  }
  if (groups.length > 1) {
    const names = groups.map((g) => relative(root, g.directory)).sort(byteCompare);
    throw new MigrationPlanError(
      `more than one migrations directory, refusing to guess: ${names.join(", ")}`,
    );
  }
  return {
    directory: relative(root, only.directory),
    sql: [...only.sql].sort((a, b) => byteCompare(a.name, b.name)),
    typeScript: [...only.typeScript].sort(byteCompare),
  };
}

export interface RenderedScript {
  readonly text: string;
  /** First script line of each file's own text, 1-based, ascending. */
  readonly starts: readonly { readonly name: string; readonly line: number }[];
}

export function renderMigrationScript(
  files: readonly { readonly name: string; readonly text: string }[],
): RenderedScript {
  const parts: string[] = [];
  const starts: { name: string; line: number }[] = [];
  let line = 1;
  for (const file of files) {
    parts.push(`\\echo qarth-migration ${file.name}\n`);
    line += 1;
    starts.push({ name: file.name, line });
    // A file whose last line is a comment would otherwise swallow the next marker.
    const text = `${file.text}\n;\n`;
    parts.push(text);
    line += text.split("\n").length - 1;
  }
  return { text: parts.join(""), starts };
}

/** Which migration a psql error line falls in. */
export function migrationAtLine(script: RenderedScript, line: number): string | null {
  let found: string | null = null;
  for (const start of script.starts) {
    if (start.line <= line) {
      found = start.name;
    }
  }
  return found;
}

export class MigrationApplyError extends Error {
  readonly migration: string | null;

  constructor(migration: string | null, stderr: string) {
    const error =
      stderr.split("\n").find((l) => l.includes("ERROR")) ?? stderr.split("\n")[0] ?? "";
    super(`migration ${migration ?? "(unknown)"} failed: ${error.trim()}`);
    this.name = "MigrationApplyError";
    this.migration = migration;
  }
}

/** Reads a plan's SQL in order. The caller records each file as an input before applying it. */
export async function readMigrationTexts(
  plan: MigrationPlan,
): Promise<{ name: string; path: string; text: string }[]> {
  const texts: { name: string; path: string; text: string }[] = [];
  for (const m of plan.sql) {
    texts.push({ ...m, text: await readFile(m.path, "utf8") });
  }
  return texts;
}

export async function applyMigrations(
  files: readonly string[],
  service: string,
  texts: readonly { readonly name: string; readonly text: string }[],
): Promise<number> {
  const script = renderMigrationScript(texts);
  try {
    await psqlScript(files, service, script.text, 900_000);
  } catch (error) {
    if (error instanceof PsqlError) {
      const at = /psql:<stdin>:(\d+):/.exec(error.stderr);
      throw new MigrationApplyError(
        at?.[1] === undefined ? null : migrationAtLine(script, Number(at[1])),
        error.stderr,
      );
    }
    throw error;
  }
  return texts.length;
}
