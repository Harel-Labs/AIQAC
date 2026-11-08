#!/usr/bin/env bun
/**
 * Repository conventions, compiled.
 *
 * A rule that lives only in CLAUDE.md degrades with context length and gets
 * silently ignored — which is the exact failure mode the product exists to
 * attack, applied one layer up. Every rule in CLAUDE.md that can be checked
 * mechanically is checked here; the ones that cannot are marked in that file as
 * resting on attention.
 *
 * Companion checks: verify-layers.ts (the package graph) and
 * verify-determinism.ts (byte-identity).
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { notYetBuiltProblems } from "./conventions-not-yet-built.ts";
import { checkE3StatesLine } from "./e3-states-line.ts";
import { checkE3TargetScreen } from "./e3-target-screen.ts";
import { checkE3QuoteRule } from "./e3-quote-rule.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES_DIR = join(ROOT, "packages");

/** Long files hide their own seams. Split before arguing about the number. */
const MAX_LINES = 300;

interface Violation {
  readonly where: string;
  readonly rule: string;
  readonly message: string;
}

const violations: Violation[] = [];

function fail(where: string, rule: string, message: string): void {
  violations.push({ where, rule, message });
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function walkTs(dir: string, found: string[] = []): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") {
        continue;
      }
      await walkTs(path, found);
    } else if (entry.name.endsWith(".ts")) {
      found.push(path);
    }
  }
  return found;
}

function rel(path: string): string {
  return path.slice(ROOT.length + 1);
}

// ---------------------------------------------------------------- file length

async function checkFileLengths(): Promise<void> {
  const roots = [PACKAGES_DIR, join(ROOT, "scripts")];
  for (const root of roots) {
    if (!(await exists(root))) {
      continue;
    }
    for (const file of await walkTs(root)) {
      const lines = (await readFile(file, "utf8")).split("\n").length;
      if (lines > MAX_LINES) {
        fail(
          rel(file),
          "max-lines",
          `${String(lines)} lines exceeds the ${String(MAX_LINES)}-line cap`,
        );
      }
    }
  }
}

// -------------------------------------------------------------- package shape

interface PackageManifest {
  readonly name?: unknown;
  readonly private?: unknown;
  readonly type?: unknown;
  readonly exports?: unknown;
  readonly imports?: unknown;
}

async function checkPackages(): Promise<string[]> {
  const names: string[] = [];
  const entries = await readdir(PACKAGES_DIR, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const dir = join(PACKAGES_DIR, entry.name);
    const where = `packages/${entry.name}`;

    if (!/^[a-z][a-z0-9-]*$/.test(entry.name)) {
      fail(where, "naming", "package directories are kebab-case");
    }

    const manifest: PackageManifest = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));

    if (typeof manifest.name !== "string") {
      fail(where, "package-shape", "package.json has no name");
      continue;
    }
    names.push(manifest.name);

    if (manifest.name !== `@qarth/${entry.name}`) {
      fail(where, "naming", `name is ${manifest.name}, expected @qarth/${entry.name}`);
    }
    if (manifest.private !== true) {
      fail(where, "package-shape", 'missing "private": true');
    }
    if (manifest.type !== "module") {
      fail(where, "package-shape", 'missing "type": "module"');
    }

    // No build step: exports resolve straight to source.
    const exportsField = manifest.exports;
    const entryPoint =
      typeof exportsField === "object" && exportsField !== null
        ? (exportsField as Record<string, unknown>)["."]
        : undefined;
    if (entryPoint !== "./src/index.ts") {
      fail(
        where,
        "package-shape",
        'exports["."] must be "./src/index.ts" — there is no build step',
      );
    }

    const importsField = manifest.imports;
    const subpath =
      typeof importsField === "object" && importsField !== null
        ? (importsField as Record<string, unknown>)["#src/*"]
        : undefined;
    if (subpath !== "./src/*") {
      fail(where, "package-shape", 'imports must declare "#src/*": "./src/*"');
    }

    if (!(await exists(join(dir, "src", "index.ts")))) {
      fail(where, "package-shape", "missing src/index.ts");
    }
    if (!(await exists(join(dir, "tsconfig.json")))) {
      fail(where, "package-shape", "missing tsconfig.json");
    }

    // Context files. An agent or a new engineer reads this before the source.
    if (!(await exists(join(dir, "README.md")))) {
      fail(
        where,
        "context",
        "every package needs a README.md — what it owns, and what it must not do",
      );
    }
  }

  return names;
}

// ------------------------------------------------------- root tsconfig paths

async function checkTsconfigPaths(packageNames: readonly string[]): Promise<void> {
  const raw: unknown = JSON.parse(await readFile(join(ROOT, "tsconfig.json"), "utf8"));
  const parsed = raw as { compilerOptions?: { paths?: Record<string, unknown> } };
  const paths = parsed.compilerOptions?.paths ?? {};

  for (const name of packageNames) {
    if (!(name in paths)) {
      fail(
        "tsconfig.json",
        "context",
        `${name} is missing from compilerOptions.paths — add it when you add a package`,
      );
    }
  }
}

// ------------------------------------------------------------------- imports

async function checkImportStructure(): Promise<void> {
  for (const file of await walkTs(PACKAGES_DIR)) {
    const source = await readFile(file, "utf8");
    const pkg = rel(file).split("/")[1] ?? "";

    for (const match of source.matchAll(/from\s+"(#src\/[^"]+)"/g)) {
      const specifier = match[1] ?? "";
      if (!specifier.endsWith(".ts")) {
        fail(rel(file), "imports", `${specifier} must carry its .ts extension`);
      }
    }
    for (const match of source.matchAll(/from\s+"@qarth\/([a-z0-9-]+)"/g)) {
      if (match[1] === pkg) {
        fail(rel(file), "imports", `imports its own package by name — use #src/* inside a package`);
      }
    }
  }
}

// --------------------------------------------------------------- hook files

/**
 * A `src/hook/` directory is code that leaves.
 *
 * Its files are copied into a target's workspace and loaded by the target's own
 * test runner, where neither `@qarth/*` (a workspace name) nor `#src/*` (this
 * package's imports field) resolves to anything. An import that works here
 * would therefore fail in the only place the file actually runs — and it would
 * fail during someone else's test suite, which is the worst place to learn it.
 */
async function checkHookIsolation(): Promise<void> {
  const entries = await readdir(PACKAGES_DIR, { withFileTypes: true });
  for (const entry of entries) {
    const dir = join(PACKAGES_DIR, entry.name, "src", "hook");
    if (!entry.isDirectory() || !(await exists(dir))) {
      continue;
    }
    for (const file of await readdir(dir, { recursive: true })) {
      if (!file.endsWith(".ts") && !file.endsWith(".mjs")) {
        continue;
      }
      const source = await readFile(join(dir, file), "utf8");
      for (const match of source.matchAll(/from\s+"(@qarth\/[^"]+|#src\/[^"]+)"/g)) {
        fail(
          `${rel(dir)}/${file}`,
          "hook-isolation",
          `${match[1] ?? ""} does not resolve once this file is copied into a target — use a relative import`,
        );
      }
    }
  }
}

// ---------------------------------------------------------------------- main

const packageNames = await checkPackages();
await checkFileLengths();
await checkTsconfigPaths(packageNames);
await checkImportStructure();
await checkHookIsolation();
await checkE3QuoteRule(fail, rel);
const built = new Set(
  (await readdir(PACKAGES_DIR, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name),
);
for (const message of await notYetBuiltProblems(ROOT, built)) {
  fail("CLAUDE.md", "not-yet-built", message);
}
checkE3StatesLine(fail);
checkE3TargetScreen(fail);

if (violations.length > 0) {
  console.error("verify:conventions FAILED");
  for (const violation of violations) {
    console.error(`  ✕ [${violation.rule}] ${violation.where}: ${violation.message}`);
  }
  process.exit(1);
}

console.log(
  `verify:conventions ok — ${String(packageNames.length)} packages, 0 violations (cap ${String(MAX_LINES)} lines)`,
);
