/**
 * The targets E3's harness knows how to run, as data.
 *
 * A target is not just a directory: it is where its suite is invoked from,
 * which of its configs ours imports, and what its own runner needs in the
 * environment. Keeping that here rather than in flags is what let cal.com be
 * added without touching the pass logic.
 */
export interface PilotTarget {
  readonly repo: string;
  readonly cwd: string;
  readonly container: string;
  readonly database: string;
  readonly password: string;
  readonly slot: string;
  readonly suite: string;
  readonly baseConfig: string;
  readonly suiteEnv: Readonly<Record<string, string>>;
  /** Findings made outside any pass for this target, carried into its report and nowhere else. */
  readonly established: readonly string[];
}

export const TARGETS: Readonly<Record<string, PilotTarget>> = {
  formbricks: {
    repo: "experimental/dataset/formbricks",
    cwd: "experimental/dataset/formbricks/apps/web",
    container: "qarth-e3-pilot",
    database: "postgres",
    password: "postgres",
    slot: "qarth_e3",
    suite: "apps/web unit",
    baseConfig: "./vite.config.mts",
    suiteEnv: {},
    established: [
      "the suite was also run with the database stopped, unmodified and without the hook: all 8,013 tests still passed.",
    ],
  },
  calcom: {
    repo: "experimental/dataset/calcom",
    cwd: "experimental/dataset/calcom",
    container: "qarth-e3-calcom",
    database: "calcom",
    password: "calcom",
    slot: "qarth_e3",
    suite: "integration",
    baseConfig: "./vitest.config.mts",
    // Their own switch: the config reads it and selects the integration includes.
    suiteEnv: { VITEST_MODE: "integration" },
    established: [
      "3 of 15 integration files fail at collection because they expect a seeded database; they produce no tests and are not in the denominator.",
      "packages/prisma/enums.ts was added as a re-export of the client generator's enums: prisma-enum-generator cannot run against the installed @prisma/generator-helper.",
    ],
  },
};

export const TARGET_NAME = process.env["QARTH_TARGET"] ?? "formbricks";

function targetNamed(name: string): PilotTarget {
  const found = TARGETS[name];
  if (found === undefined) {
    throw new Error(`unknown target ${name} — known: ${Object.keys(TARGETS).join(", ")}`);
  }
  return found;
}

export const TARGET_CONFIG = targetNamed(TARGET_NAME);
