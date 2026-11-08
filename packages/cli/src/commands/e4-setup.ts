import { join } from "node:path";
import type { InputRecorder } from "@qarth/core";
import type { ProbeTarget, SetupStep } from "@qarth/e4";
import {
  applyMigrations,
  boot,
  BootError,
  checkCounts,
  checkIdentity,
  type DeclaredColumn,
  containerIdFor,
  planMigrations,
  PsqlError,
  readCatalog,
  readCensusCounts,
  readDatabaseCredentials,
  readMigrationTexts,
  readServerVersion,
  redactPaths,
  runReplicaIdentity,
  stderrOf,
  type BootedSandbox,
  type CatalogTable,
  type MigrationPlan,
} from "@qarth/sandbox";
import { prepareProbe, probeRunner, type ProbeRunner } from "#src/commands/e4-probe.ts";

/**
 * E4 protocol §03, steps 1–4 and 7, plus the probe's own fixtures.
 *
 * Any step failing stops the run and is reported as that step — never as a
 * decoding result, and never with a zone.
 */

export class SetupFailure extends Error {
  readonly step: SetupStep;
  readonly detail: string;

  constructor(step: SetupStep, detail: string) {
    super(`${step}: ${detail}`);
    this.name = "SetupFailure";
    this.step = step;
    this.detail = detail;
  }
}

function describe(error: unknown): string {
  if (error instanceof BootError) {
    return `${error.outcome}: ${error.detail}`;
  }
  if (error instanceof PsqlError) {
    return error.message;
  }
  const stderr = stderrOf(error).trim();
  if (stderr !== "") {
    return stderr.split("\n").slice(-12).join("\n");
  }
  return error instanceof Error ? error.message : String(error);
}

export async function setupStep<T>(step: SetupStep, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof SetupFailure) {
      throw error;
    }
    throw new SetupFailure(step, redactPaths(describe(error)).slice(0, 800));
  }
}

export interface Census {
  readonly tables: number;
  readonly enums: number;
  readonly expectedTables: number;
  readonly expectedEnums: number;
}

export interface E4Environment {
  readonly sandbox: BootedSandbox;
  readonly files: readonly string[];
  readonly service: string;
  readonly plan: MigrationPlan;
  readonly census: Census;
  readonly serverVersion: string;
  readonly catalog: readonly CatalogTable[];
  readonly probe: ProbeRunner;
}

export interface SetupOptions {
  readonly repo: string;
  readonly target: ProbeTarget;
  readonly recorder: InputRecorder;
  /** Repo-relative, as `@qarth/schema` found it. */
  readonly schemaPath: string;
  readonly expected: { readonly tables: number; readonly enums: number };
  /** Physical columns the static schema names; compared by name to the migrated catalog. */
  readonly declaredColumns: readonly DeclaredColumn[];
  /** Set as soon as boot returns, so the caller can tear down whatever fails after it. */
  readonly held: { sandbox: BootedSandbox | null };
}

export async function runSetup(o: SetupOptions): Promise<E4Environment> {
  const { plan, texts } = await setupStep("plan", async () => {
    const found = await planMigrations(o.repo);
    const read = await readMigrationTexts(found);
    for (const file of read) {
      o.recorder.recordRead(file.path, file.text);
    }
    return { plan: found, texts: read };
  });

  const sandbox = await setupStep("boot", async () => {
    const booted = await boot({ repo: o.repo });
    o.held.sandbox = booted;
    if (
      booted.body.outcome !== "ready" ||
      booted.workspace === null ||
      booted.body.databaseService === null
    ) {
      const failed = booted.body.stages.find((s) => s.outcome !== "ready");
      const where = failed === undefined ? "" : ` at ${failed.stage}: ${failed.detail}`;
      throw new SetupFailure("boot", `${booted.body.outcome}${where}`);
    }
    return booted;
  });
  const files = sandbox.files;
  const service = sandbox.body.databaseService ?? "";
  const workspace = sandbox.workspace ?? "";

  await setupStep("migrate", () => applyMigrations(files, service, texts));

  const census = await setupStep("census", async (): Promise<Census> => {
    const actual = await readCensusCounts(files, service);
    const problems = checkCounts(
      { tableCount: actual.tables, enumCount: actual.enums, ledgerCount: null },
      { expectedTableCount: o.expected.tables, expectedEnumCount: o.expected.enums, ledger: null },
    );
    if (problems.length > 0) {
      throw new SetupFailure("census", problems.join("; "));
    }
    return { ...actual, expectedTables: o.expected.tables, expectedEnums: o.expected.enums };
  });

  await setupStep("replica-identity", () => runReplicaIdentity(files, service));

  const probe = await setupStep("probe-install", async () => {
    const container = await containerIdFor(files, service);
    const credentials = await readDatabaseCredentials(files, service);
    const dir = await prepareProbe(workspace, o.target, join(workspace, o.schemaPath));
    const runner = probeRunner(dir, o.target, container, credentials);
    await runner.install();
    return runner;
  });

  await setupStep("probe-setup", () => probe.phase(["setup"]));

  const serverVersion = await setupStep("baseline", () => readServerVersion(files, service));
  const catalog = await setupStep("baseline", () => readCatalog(files, service));
  // Counts agreed while eleven names were wrong (e5-round-03-plan pointer 04).
  await setupStep("census", async () => {
    const problems = checkIdentity(o.declaredColumns, catalog);
    if (problems.length > 0) {
      throw new SetupFailure("census", problems.join("; "));
    }
  });
  return { sandbox, files, service, plan, census, serverVersion, catalog, probe };
}
