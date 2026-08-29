import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { byteCompare } from "@qarth/core";
import { BootError, type Rung } from "#src/outcome.ts";

/**
 * The resolution ladder, and finding the database inside what it returns.
 *
 * Compose files are not reliably placed. documenso keeps three under
 * `docker/{development,testing,production}/`; formbricks keeps one at the
 * repository root and another under `docker/`. Assuming either layout is the
 * same overfitting that made the Prisma adapter blind to a second target.
 */

const COMPOSE_NAMES = /^(docker-)?compose([.-][\w.-]+)?\.ya?ml$/;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", "coverage"]);
const MAX_DEPTH = 3;

/** Our own generated compose must never be read back as a rung-1 input. */
export const GENERATED_MARKER = "x-qarth-generated";

/**
 * Images whose containers speak the Postgres protocol.
 *
 * Deliberately a prefix list rather than an exact match: the corpus already has
 * `postgres:15` and `pgvector/pgvector:pg18`, and an overlay that assumed a base
 * image would have worked on the first target and failed on the second.
 */
const POSTGRES_IMAGES = ["postgres", "pgvector/", "postgis/", "timescale/", "supabase/postgres"];

export interface ComposeResolution {
  readonly rung: Rung;
  /** Absolute paths, in the order they should be passed to `-f`. */
  readonly files: readonly string[];
  readonly service: string;
  readonly image: string;
}

async function findComposeFiles(root: string, depth = 0): Promise<string[]> {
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
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        found.push(...(await findComposeFiles(path, depth + 1)));
      }
      continue;
    }
    if (!COMPOSE_NAMES.test(entry.name)) {
      continue;
    }
    const text = await readFile(path, "utf8").catch(() => "");
    // Skip anything we produced ourselves. Without this, run two detects run
    // one's output and the boot-success rate climbs across reruns.
    if (text.includes(GENERATED_MARKER)) {
      continue;
    }
    found.push(path);
  }
  return found;
}

/**
 * Which service is the database, and what image does it run?
 *
 * A deliberately shallow scan rather than a YAML parse: it needs the service
 * name and the image line, and a full parser is a dependency bought before
 * there is a query to justify it. Anything it cannot read becomes
 * `no-database-service`, which is a recorded outcome rather than a guess.
 */
export function findDatabaseService(text: string): { service: string; image: string } | null {
  const lines = text.split("\n");
  let inServices = false;
  let current: string | null = null;
  let currentIndent = 0;

  for (const raw of lines) {
    const line = raw.replace(/#.*$/, "").trimEnd();
    if (line.trim().length === 0) {
      continue;
    }
    const indent = line.length - line.trimStart().length;

    if (/^services:\s*$/.test(line.trim())) {
      inServices = true;
      currentIndent = indent;
      continue;
    }
    if (!inServices) {
      continue;
    }
    if (indent <= currentIndent && !/^\s*services:/.test(line)) {
      const name = /^\s*([\w.-]+):\s*$/.exec(line);
      if (name === null && indent <= currentIndent) {
        inServices = false;
      }
    }

    const service = /^\s{2,}([\w.-]+):\s*$/.exec(line);
    if (service !== null && indent === currentIndent + 2) {
      current = service[1] ?? null;
      continue;
    }
    const image = /^\s+image:\s*["']?([^"'\s]+)/.exec(line);
    if (image !== null && current !== null) {
      const value = image[1] ?? "";
      if (POSTGRES_IMAGES.some((prefix) => value.startsWith(prefix))) {
        return { service: current, image: value };
      }
    }
  }
  return null;
}

export async function resolveCompose(workspace: string): Promise<ComposeResolution> {
  const files = (await findComposeFiles(workspace)).sort(byteCompare);
  if (files.length === 0) {
    throw new BootError(
      "resolve",
      "no-compose",
      "no compose file found; generation is not built (rung 3)",
    );
  }

  for (const file of files) {
    const text = await readFile(file, "utf8");
    const database = findDatabaseService(text);
    if (database !== null) {
      return {
        rung: "their-compose",
        files: [file],
        service: database.service,
        image: database.image,
      };
    }
  }

  throw new BootError(
    "resolve",
    "no-database-service",
    `${String(files.length)} compose file(s) found, none declaring a Postgres service: ` +
      files.map((f) => relative(workspace, f)).join(", "),
  );
}
