import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { InputRecorder } from "@qarth/core";

/**
 * The deterministic arm: what install/migrate command would a rule-based
 * reader propose, with no model in the loop.
 *
 * This is the floor the model arm (a separate, later piece of work — see the
 * package README) gets measured against. It is deliberately conservative:
 * `null` means "found nothing to propose", coded by the caller as
 * `migrate-command-not-found`, never a guess dressed up as a finding.
 */

export interface DetectionResult {
  readonly install: string | null;
  readonly migrate: string | null;
  /** From `engines.node` or `.nvmrc`. Null if neither is declared. */
  readonly nodeVersion: string | null;
  /** What was actually read, in the order it fired — the doctor's spec. */
  readonly signals: readonly string[];
}

interface PackageJson {
  readonly packageManager?: string;
  readonly engines?: { readonly node?: string };
  readonly scripts?: Readonly<Record<string, string>>;
}

type PackageManager = "pnpm" | "yarn" | "npm" | "bun";

/** A file whose mere presence flips a decision is an input even unread. */
async function existsRecorded(path: string, recorder: InputRecorder): Promise<boolean> {
  try {
    await stat(path);
    recorder.recordStat(path);
    return true;
  } catch {
    recorder.recordStat(path);
    return false;
  }
}

async function readJson(path: string, recorder: InputRecorder): Promise<PackageJson | null> {
  try {
    const text = await readFile(path, "utf8");
    recorder.recordRead(path, text);
    return JSON.parse(text) as PackageJson;
  } catch {
    recorder.recordStat(path);
    return null;
  }
}

const INSTALL_COMMAND: Readonly<Record<PackageManager, string>> = {
  pnpm: "pnpm install --frozen-lockfile",
  yarn: "yarn install --frozen-lockfile",
  npm: "npm ci",
  bun: "bun install --frozen-lockfile",
};

const LOCKFILE_MANAGER: readonly { file: string; manager: PackageManager }[] = [
  { file: "pnpm-lock.yaml", manager: "pnpm" },
  { file: "yarn.lock", manager: "yarn" },
  { file: "bun.lock", manager: "bun" },
  { file: "package-lock.json", manager: "npm" },
];

/**
 * One manager for both install and migrate, so a pnpm repo never gets an
 * `npm run` proposal — `npm run` happens to work against most `node_modules`
 * layouts regardless of installer, but there's no reason to rely on that when
 * the repo already says which tool it wants.
 */
async function detectPackageManager(
  repo: string,
  pkg: PackageJson | null,
  recorder: InputRecorder,
  signals: string[],
): Promise<PackageManager | null> {
  const declared = pkg?.packageManager;
  if (declared !== undefined) {
    const name = declared.split("@")[0];
    if (name === "pnpm" || name === "yarn" || name === "npm" || name === "bun") {
      signals.push(`package.json packageManager: ${declared}`);
      return name;
    }
  }
  for (const { file, manager } of LOCKFILE_MANAGER) {
    if (await existsRecorded(join(repo, file), recorder)) {
      signals.push(`lockfile: ${file}`);
      return manager;
    }
  }
  return null;
}

async function detectNodeVersion(
  repo: string,
  pkg: PackageJson | null,
  recorder: InputRecorder,
  signals: string[],
): Promise<string | null> {
  const declared = pkg?.engines?.node;
  if (declared !== undefined) {
    signals.push(`package.json engines.node: ${declared}`);
    return declared;
  }
  const nvmrc = join(repo, ".nvmrc");
  if (await existsRecorded(nvmrc, recorder)) {
    const text = await readFile(nvmrc, "utf8");
    recorder.recordRead(nvmrc, text);
    const version = text.trim();
    if (version !== "") {
      signals.push(`.nvmrc: ${version}`);
      return version;
    }
  }
  return null;
}

/** A script whose key names both "migrate" and an execution verb. */
function migrateScriptKey(scripts: Readonly<Record<string, string>>): string | null {
  for (const key of Object.keys(scripts)) {
    if (/migrat/i.test(key) && /deploy|run|up|apply/i.test(key)) {
      return key;
    }
  }
  return null;
}

const PRISMA_SCHEMA_CANDIDATES = [
  "prisma/schema.prisma",
  "packages/prisma/schema.prisma",
  "apps/api/prisma/schema.prisma",
];

async function findPrismaSchema(repo: string, recorder: InputRecorder): Promise<string | null> {
  for (const candidate of PRISMA_SCHEMA_CANDIDATES) {
    if (await existsRecorded(join(repo, candidate), recorder)) {
      return candidate;
    }
  }
  return null;
}

async function detectMigrate(
  repo: string,
  pkg: PackageJson | null,
  manager: PackageManager | null,
  recorder: InputRecorder,
  signals: string[],
): Promise<string | null> {
  const scripts = pkg?.scripts;
  if (scripts !== undefined) {
    const key = migrateScriptKey(scripts);
    if (key !== null) {
      signals.push(`package.json scripts.${key}`);
      return `${manager ?? "npm"} run ${key}`;
    }
  }

  const prismaSchema = await findPrismaSchema(repo, recorder);
  if (prismaSchema !== null) {
    signals.push(`prisma schema found: ${prismaSchema}`);
    return "npx prisma migrate deploy";
  }

  return null;
}

export async function detectDeterministic(
  repo: string,
  recorder: InputRecorder,
): Promise<DetectionResult> {
  const signals: string[] = [];
  const pkg = await readJson(join(repo, "package.json"), recorder);
  if (pkg === null) {
    signals.push("no readable package.json at repo root");
  }

  const manager = await detectPackageManager(repo, pkg, recorder, signals);
  const nodeVersion = await detectNodeVersion(repo, pkg, recorder, signals);
  const migrate = await detectMigrate(repo, pkg, manager, recorder, signals);

  return {
    install: manager === null ? null : INSTALL_COMMAND[manager],
    migrate,
    nodeVersion,
    signals,
  };
}
