import { join, relative, resolve } from "node:path";
import {
  corpusViolation,
  gitStamp,
  InputRecorder,
  openRun,
  QARTH_VERSION,
  writeArtifact,
  writeResult,
  type Artifact,
} from "@qarth/core";
import {
  DETECTION_ARTIFACT,
  detectDeterministic,
  groundCommand,
  type DetectionBody,
} from "@qarth/detect";
import {
  boot,
  MIGRATE_ARTIFACT,
  nodeImageFor,
  type MigrateBody,
  type VerifyInput,
} from "@qarth/sandbox";
import { loadFromRepo, RepoNotFoundError } from "@qarth/schema";

/**
 * `qarth migrate <repo> [--out <dir>]`
 *
 * Phase A from the E5 protocol: find the target's own install/migrate
 * commands (deterministic arm only — see @qarth/detect's README for why the
 * model arm isn't here), run them inside the sandbox, verify by query.
 */

interface Options {
  readonly repo: string;
  readonly out: string;
}

function parse(argv: readonly string[]): Options | null {
  const positional: string[] = [];
  let out: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out") {
      out = argv[i + 1] ?? null;
      i += 1;
    } else if (arg !== undefined && !arg.startsWith("-")) {
      positional.push(arg);
    }
  }
  const repo = positional[0];
  if (repo === undefined) {
    return null;
  }
  return { repo: resolve(repo), out: resolve(out ?? join(repo, ".qarth")) };
}

/**
 * Prisma's ledger table is fixed by the tool; TypeORM's is configurable, so
 * this round only resolves the check for Prisma targets — a known gap, named
 * rather than silently skipped forever.
 */
function ledgerFor(origin: string, migrationCount: number): VerifyInput["ledger"] {
  return origin === "prisma"
    ? { table: "_prisma_migrations", expectedCount: migrationCount }
    : null;
}

export async function migrateCommand(argv: readonly string[]): Promise<number> {
  const options = parse(argv);
  if (options === null) {
    console.error("usage: qarth migrate <repo> [--out <dir>]");
    return 64;
  }

  const violation = corpusViolation(options.out);
  if (violation !== null) {
    console.error(violation);
    return 73;
  }

  const startedAt = Date.now();
  const recorder = new InputRecorder(options.repo);

  let loaded;
  try {
    loaded = await loadFromRepo(options.repo, recorder);
  } catch (error) {
    if (error instanceof RepoNotFoundError) {
      console.error(`no such directory: ${error.path}`);
      return 66;
    }
    throw error;
  }

  const detection = await detectDeterministic(options.repo, recorder);
  const installGrounding =
    detection.install === null
      ? null
      : await groundCommand(options.repo, detection.install, recorder);
  const migrateGrounding =
    detection.migrate === null
      ? null
      : await groundCommand(options.repo, detection.migrate, recorder);

  // A free correctness check on our own output: the deterministic arm only
  // ever proposes commands it read directly out of the repo, so an
  // ungrounded proposal here is a bug in the arm, not a corpus finding.
  if (installGrounding?.grounded === false) {
    console.error(
      `internal: deterministic arm proposed an ungrounded install command: ${installGrounding.reason}`,
    );
  }
  if (migrateGrounding?.grounded === false) {
    console.error(
      `internal: deterministic arm proposed an ungrounded migrate command: ${migrateGrounding.reason}`,
    );
  }

  const verify: VerifyInput | null =
    loaded === null
      ? null
      : {
          expectedTableCount: loaded.facts.tables.length,
          expectedEnumCount: loaded.facts.enums.length,
          ledger: ledgerFor(loaded.facts.origin, loaded.migrationCount),
        };

  const sandbox = await boot({
    repo: options.repo,
    install: detection.install,
    migrate: detection.migrate,
    nodeImage: nodeImageFor(detection.nodeVersion),
    verify,
  });
  await sandbox.down();

  const run = await openRun(options.out, QARTH_VERSION);
  const stamp = await gitStamp(options.repo);

  const detectionBody: DetectionBody = {
    arm: "deterministic",
    nodeVersion: detection.nodeVersion,
    signals: [...detection.signals],
    install: {
      command: detection.install,
      grounded: installGrounding?.grounded ?? null,
      groundingReason: installGrounding?.reason ?? null,
    },
    migrate: {
      command: detection.migrate,
      grounded: migrateGrounding?.grounded ?? null,
      groundingReason: migrateGrounding?.reason ?? null,
    },
  };
  const detectionArtifact: Artifact<DetectionBody> = {
    schema: DETECTION_ARTIFACT,
    producer: `@qarth/detect@${QARTH_VERSION}`,
    inputs: recorder.seal(stamp),
    provenance: { kind: "direct" },
    body: detectionBody,
  };
  await writeArtifact(join(options.out, "detection.json"), detectionArtifact, {
    repoRoot: options.repo,
  });

  const migrateBody: MigrateBody = {
    install: detection.install,
    migrate: detection.migrate,
    nodeImage: nodeImageFor(detection.nodeVersion),
    boot: sandbox.body,
  };
  const migrateArtifact: Artifact<MigrateBody> = {
    schema: MIGRATE_ARTIFACT,
    producer: `@qarth/sandbox@${QARTH_VERSION}`,
    inputs: recorder.seal(stamp),
    provenance: { kind: "direct" },
    body: migrateBody,
  };
  const dest = await writeResult(
    options.out,
    run,
    "migrate.json",
    migrateArtifact,
    sandbox.body.outcome === "ready",
    { repoRoot: options.repo },
  );

  run.record({
    stage: "migrate",
    schema: MIGRATE_ARTIFACT,
    path: relative(options.out, dest),
    durationMs: Date.now() - startedAt,
    outcome: sandbox.body.outcome === "ready" ? "ok" : "failed",
  });
  await run.close();

  console.log(`install  ${detection.install ?? "(not found)"}`);
  console.log(`migrate  ${detection.migrate ?? "(not found)"}`);
  console.log("");
  for (const stage of sandbox.body.stages) {
    const mark = stage.outcome === "ready" ? " " : "✕";
    const ms = `${String(stage.durationMs)}ms`.padStart(8);
    console.log(`  ${mark} ${stage.stage.padEnd(10)} ${ms}  ${stage.detail}`.trimEnd());
  }
  console.log(`\noutcome  ${sandbox.body.outcome}`);
  console.log(`wrote ${dest}`);

  return sandbox.body.outcome === "ready" ? 0 : 1;
}
