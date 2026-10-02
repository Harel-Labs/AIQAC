import { fileURLToPath } from "node:url";

/**
 * How each target's probe is installed and run, as data.
 *
 * The probe is JavaScript that runs in a node container against the target's
 * generated client, so it lives beside this package rather than in its sources.
 * Versions are the lockfile pins from E4 protocol §02, fixed in
 * `probe/<target>.package.json`. Only the `client` generator runs: the targets'
 * other generators (Kysely types, zod, JSON types) are build tooling, not
 * connection handling.
 */

export const PROBE_DIR = fileURLToPath(new URL("../probe/", import.meta.url));

export interface ProbeTarget {
  readonly name: string;
  /** Copied into the probe directory as `package.json`. */
  readonly packageJson: string;
  /** Probe sources copied alongside it. */
  readonly sources: readonly string[];
  /** A single schema file is copied as `schema/schema.prisma`; a split schema keeps its file names. */
  readonly schema: "file" | "directory";
  readonly install: string;
  /** The command line a phase is appended to. */
  readonly run: string;
  /** Every variable the generated client may read the connection string from. */
  readonly urlVariables: readonly string[];
}

const NPM_INSTALL = "npm install --no-audit --no-fund --loglevel=error";

export const PROBE_TARGETS: ReadonlyMap<string, ProbeTarget> = new Map([
  [
    "documenso",
    {
      name: "documenso",
      packageJson: "documenso.package.json",
      sources: ["main.mjs", "harness.mjs", "documenso.mjs"],
      schema: "file",
      install: `${NPM_INSTALL} && npx prisma generate --schema schema/schema.prisma --generator client`,
      run: "node main.mjs",
      urlVariables: [
        "NEXT_PRIVATE_DATABASE_URL",
        "NEXT_PRIVATE_DIRECT_DATABASE_URL",
        "DATABASE_URL",
      ],
    },
  ],
  [
    "formbricks",
    {
      name: "formbricks",
      packageJson: "formbricks.package.json",
      sources: ["main.mjs", "harness.mjs", "formbricks.mjs"],
      schema: "directory",
      install: `${NPM_INSTALL} && npx prisma generate --schema schema --generator client`,
      // The prisma-client generator emits TypeScript; tsx at formbricks' own pin loads it.
      run: "node --import tsx main.mjs",
      urlVariables: ["DATABASE_URL"],
    },
  ],
]);
