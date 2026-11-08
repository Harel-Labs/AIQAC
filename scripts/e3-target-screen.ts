#!/usr/bin/env bun
/**
 * Ticket E3-5 · issue #17 — the screen for a third E3 target, as pre-registered
 * in e3-third-target-criteria.html. C4 (not bimodal) and C2 (runner) are gates;
 * C1 (Postgres) and C3 (test count) are recorded and never reject.
 *
 *   bun run scripts/e3-target-screen.ts <repo-dir>...
 *   bun run scripts/e3-target-screen.ts --self-test
 *
 * The self-test is the registered check that must fail first: the C4 counter
 * has to reject documenso (bimodal) and accept cal.com, and reject a planted
 * suite in which no test touches a database.
 */
import { Glob } from "bun";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SKIP = /(^|\/)(node_modules|dist|build|\.git|\.next|\.turbo)\//;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)__tests__\/.+\.[cm]?[jt]sx?$/;
const CASE = /^\s*(it|test)(\.(only|skip|todo|concurrent|each))?\s*[(`]/gm;
// A database client is named by the module a test imports or mocks.
const SPECIFIER =
  /(?:from\s+|require\(\s*|(?:vi|jest)\.(?:mock|doMock)\(\s*|import\(\s*)["']([^"']+)["']/g;
const DB_MODULE =
  /prisma|typeorm|drizzle|mikro-orm|knex|sequelize|kysely|^pg$|^postgres$|(^|\/)(db|database|orm)(\/|$|\.)/i;

export const BOUNDS = { minShare: 0.1, maxShare: 0.9, minFiles: 20 } as const;

export interface Screen {
  readonly runner: readonly string[];
  readonly orm: readonly string[];
  readonly postgres: boolean;
  readonly testFiles: number;
  readonly dbFiles: number;
  readonly share: number;
  readonly cases: number;
  readonly c2: boolean;
  readonly c4: boolean;
}

function list(root: string, pattern: string): string[] {
  return [...new Glob(pattern).scanSync({ cwd: root, dot: false })].filter((p) => !SKIP.test(p));
}

function deps(root: string): Set<string> {
  const names = new Set<string>();
  for (const rel of list(root, "**/package.json")) {
    try {
      const pkg = JSON.parse(readFileSync(join(root, rel), "utf8")) as Record<string, unknown>;
      for (const key of ["dependencies", "devDependencies"]) {
        const block = pkg[key];
        if (typeof block === "object" && block !== null) {
          Object.keys(block).forEach((n) => names.add(n));
        }
      }
    } catch {
      // A package.json that does not parse contributes no dependencies.
    }
  }
  return names;
}

export function screen(root: string): Screen {
  const all = deps(root);
  const runner = ["vitest", "jest"].filter((r) => all.has(r));
  const orm = [
    "@prisma/client",
    "typeorm",
    "drizzle-orm",
    "@mikro-orm/core",
    "knex",
    "sequelize",
    "kysely",
  ].filter((o) => all.has(o));
  const postgres =
    ["pg", "postgres", "@neondatabase/serverless", "pg-promise"].some((d) => all.has(d)) ||
    list(root, "**/*.prisma").some((f) =>
      /provider\s*=\s*"postgresql"/.test(readFileSync(join(root, f), "utf8")),
    );
  const files = list(root, "**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}").filter((p) => TEST_FILE.test(p));
  let dbFiles = 0;
  let cases = 0;
  for (const rel of files) {
    const text = readFileSync(join(root, rel), "utf8");
    cases += (text.match(CASE) ?? []).length;
    if ([...text.matchAll(SPECIFIER)].some((m) => DB_MODULE.test(m[1] ?? ""))) {
      dbFiles += 1;
    }
  }
  const share = files.length === 0 ? 0 : dbFiles / files.length;
  return {
    runner,
    orm,
    postgres,
    testFiles: files.length,
    dbFiles,
    share,
    cases,
    c2: runner.length > 0,
    c4: share >= BOUNDS.minShare && share <= BOUNDS.maxShare && dbFiles >= BOUNDS.minFiles,
  };
}

function plant(dbFiles: number, otherFiles: number): string {
  const dir = mkdtempSync(join(tmpdir(), "screen-"));
  mkdirSync(join(dir, "t"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ devDependencies: { vitest: "1" } }));
  for (let i = 0; i < dbFiles; i += 1) {
    writeFileSync(
      join(dir, "t", `d${String(i)}.test.ts`),
      `import { prisma } from "@/prisma";\ntest("x", () => {});\n`,
    );
  }
  for (let i = 0; i < otherFiles; i += 1) {
    writeFileSync(
      join(dir, "t", `o${String(i)}.test.ts`),
      `import { x } from "./x";\ntest("x", () => {});\n`,
    );
  }
  return dir;
}

interface Check {
  readonly name: string;
  readonly got: boolean;
  readonly want: boolean;
}

/**
 * The planted suites always run. The documenso and cal.com checks need the
 * gitignored dataset clones, so they run only where those exist and are named
 * as skipped elsewhere — a check that silently does not run proves nothing.
 */
export function selfTestChecks(): { checks: Check[]; skipped: string[] } {
  const root = join(import.meta.dir, "..", "experimental", "dataset");
  const checks: Check[] = [
    {
      name: "a suite where no test touches a database is rejected",
      got: screen(plant(0, 40)).c4,
      want: false,
    },
    {
      name: "a suite where every test touches a database is rejected",
      got: screen(plant(40, 0)).c4,
      want: false,
    },
    { name: "a balanced suite is accepted", got: screen(plant(25, 25)).c4, want: true },
  ];
  const skipped: string[] = [];
  for (const [repo, label, want] of [
    ["documenso", "documenso is rejected (bimodal)", false],
    ["calcom", "cal.com is accepted", true],
  ] as const) {
    if (existsSync(join(root, repo))) {
      checks.push({ name: label, got: screen(join(root, repo)).c4, want });
    } else {
      skipped.push(label);
    }
  }
  return { checks, skipped };
}

export function checkE3TargetScreen(
  fail: (where: string, rule: string, message: string) => void,
): void {
  for (const c of selfTestChecks().checks) {
    if (c.got !== c.want) {
      fail("scripts/e3-target-screen.ts", "e3-target-screen", `self-test failed: ${c.name}`);
    }
  }
}

function selfTest(): never {
  const { checks, skipped } = selfTestChecks();
  let bad = 0;
  for (const c of checks) {
    const ok = c.got === c.want;
    bad += ok ? 0 : 1;
    console.log(`${ok ? "ok  " : "FAIL"} ${c.name}`);
  }
  for (const name of skipped) {
    console.log(`skip ${name} (no local clone)`);
  }
  console.log(bad === 0 ? "self-test ok" : `self-test FAILED — ${String(bad)}`);
  process.exit(bad === 0 ? 0 : 1);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "--self-test") {
    selfTest();
  }
  for (const dir of args) {
    console.log(JSON.stringify({ dir, ...screen(dir) }));
  }
}
