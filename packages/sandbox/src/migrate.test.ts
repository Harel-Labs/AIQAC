import { describe, expect, test } from "bun:test";
import {
  checkCounts,
  classifyInstallFailure,
  classifyMigrateFailure,
  DEFAULT_NODE_IMAGE,
  LEDGER_TABLE_IDENTIFIER,
  nodeImageFor,
  runVerify,
  type VerifyInput,
} from "#src/migrate.ts";

describe("nodeImageFor", () => {
  test("a semver range extracts just the major version", () => {
    // engines.node is conventionally a range, not a tag — `node:>=22.0.0` is
    // not an image docker can ever resolve, and this is the bug that would
    // have shipped without this test.
    expect(nodeImageFor(">=22.0.0")).toBe("node:22-bookworm");
  });

  test("an exact .nvmrc-style version also degrades to the major", () => {
    expect(nodeImageFor("20.11.0")).toBe("node:20-bookworm");
  });

  test("null falls back to the default image", () => {
    expect(nodeImageFor(null)).toBe(DEFAULT_NODE_IMAGE);
  });

  test("a string with no extractable digits falls back rather than guessing", () => {
    expect(nodeImageFor("lts")).toBe(DEFAULT_NODE_IMAGE);
  });

  test("a real multi-clause range picks the highest declared floor, not the first", () => {
    // formbricks' actual engines.node — the first real target with more than
    // one OR'd clause. Its own packageManager pins a pnpm version that
    // refuses to run below Node 22.13; taking the first number (20) is
    // inside the range and still the wrong choice in practice.
    expect(nodeImageFor(">=20.19.0 <21 || >=22.12.0 <23 || >=24.0.0 <25")).toBe("node:24-bookworm");
  });
});

describe("classifyInstallFailure", () => {
  test("lockfile drift", () => {
    expect(classifyInstallFailure("npm ERR! ERESOLVE unable to resolve dependency tree")).toBe(
      "install-lockfile-drift",
    );
  });
  test("native module build failure", () => {
    expect(classifyInstallFailure("node-gyp rebuild failed")).toBe("install-native-module");
  });
  test("private registry auth", () => {
    expect(classifyInstallFailure("npm ERR! 403 Forbidden - GET https://registry")).toBe(
      "install-private-registry",
    );
  });
  test("node version mismatch", () => {
    expect(classifyInstallFailure('Unsupported engine "node"')).toBe("install-node-version");
  });
  test("registry hiccup", () => {
    expect(classifyInstallFailure("npm ERR! network 429 Too Many Requests")).toBe(
      "registry-transient",
    );
  });
  test("anything unrecognised falls back to lockfile drift rather than inventing a category", () => {
    expect(classifyInstallFailure("something entirely unexpected")).toBe("install-lockfile-drift");
  });

  test("a real EBADENGINE warning does not shadow the actual fatal error below it", () => {
    // Captured verbatim from `npm ci` against documenso's real package-lock.json
    // inside the actual container image this stage uses — the first real run
    // of this stage misclassified this exact output as install-node-version.
    const real = [
      "npm warn EBADENGINE Unsupported engine {",
      "npm warn EBADENGINE   package: '@documenso/root@2.16.0',",
      "npm warn EBADENGINE   required: { npm: '>=11.11.0', node: '>=22.0.0' },",
      "npm warn EBADENGINE   current: { node: 'v22.23.2', npm: '10.9.8' }",
      "npm warn EBADENGINE }",
      "npm error code EUSAGE",
      "npm error",
      "npm error `npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync. Please update your lock file with `npm install` before continuing.",
      "npm error",
      "npm error Missing: typescript@5.9.3 from lock file",
    ].join("\n");
    expect(classifyInstallFailure(real)).toBe("install-lockfile-drift");
  });
});

describe("classifyMigrateFailure", () => {
  test("command not found", () => {
    expect(classifyMigrateFailure("sh: prisma: command not found")).toBe(
      "migrate-command-not-found",
    );
  });
  test("anything else is a plain migrate failure", () => {
    expect(classifyMigrateFailure("Error: P3009 migrate found failed migrations")).toBe(
      "migrate-failed",
    );
  });
});

describe("checkCounts — the positive control for migrate-partial", () => {
  const input: VerifyInput = {
    expectedTableCount: 10,
    expectedEnumCount: 2,
    ledger: { table: "_prisma_migrations", expectedCount: 5 },
  };

  test("everything matching produces no problems", () => {
    expect(checkCounts({ tableCount: 10, enumCount: 2, ledgerCount: 5 }, input)).toEqual([]);
  });

  test("a short table count is caught", () => {
    const problems = checkCounts({ tableCount: 4, enumCount: 2, ledgerCount: 5 }, input);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("table count 4");
  });

  test("a short enum count is caught", () => {
    const problems = checkCounts({ tableCount: 10, enumCount: 0, ledgerCount: 5 }, input);
    expect(problems[0]).toContain("enum count 0");
  });

  test("the partial-migration control — ledger short of files on disk is caught", () => {
    // §08 of the Phase A protocol: fail at migration 5 of 10, four stay
    // applied in their own transactions. Exit code is clean; this is what
    // catches it instead.
    const problems = checkCounts({ tableCount: 10, enumCount: 2, ledgerCount: 4 }, input);
    expect(problems[0]).toContain("migration ledger 4 rows, expected 5");
  });

  test("ledger check is skipped when input.ledger is null, even if a count came back", () => {
    const noLedger: VerifyInput = { ...input, ledger: null };
    expect(checkCounts({ tableCount: 10, enumCount: 2, ledgerCount: null }, noLedger)).toEqual([]);
  });

  test("multiple problems are all reported, not just the first", () => {
    const problems = checkCounts({ tableCount: 1, enumCount: 0, ledgerCount: 1 }, input);
    expect(problems).toHaveLength(3);
  });
});

describe("LEDGER_TABLE_IDENTIFIER", () => {
  test("accepts a plain identifier", () => {
    expect(LEDGER_TABLE_IDENTIFIER.test("_prisma_migrations")).toBe(true);
  });
  test("rejects anything that isn't", () => {
    expect(LEDGER_TABLE_IDENTIFIER.test("migrations; drop table users;--")).toBe(false);
  });
});

describe("runVerify — rejects an unsafe ledger table name before touching the database", () => {
  test("throws synchronously, no docker call attempted", async () => {
    const input: VerifyInput = {
      expectedTableCount: 0,
      expectedEnumCount: 0,
      ledger: { table: "not an identifier; --", expectedCount: 0 },
    };
    await expect(runVerify([], "db", input)).rejects.toThrow(/plain identifier/);
  });
});
