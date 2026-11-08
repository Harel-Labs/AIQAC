import { gitSnapshot } from "@qarth/core";
import { resolveCompose, type ComposeResolution } from "#src/compose.ts";
import { classifyUpFailure, redactPaths, stderrOf } from "#src/diagnostics.ts";
import {
  assignedPort,
  compose,
  containerIdFor,
  daemonReachable,
  readWalLevel,
  waitForPostgres,
} from "#src/docker.ts";
import { synthesiseEnv } from "#src/env.ts";
import { checkCorpusGuard } from "#src/guard.ts";
import {
  DEFAULT_NODE_IMAGE,
  runInstall,
  runMigrate,
  runVerify,
  type VerifyInput,
} from "#src/migrate.ts";
import { onInterrupt } from "#src/interrupt.ts";
import { runReplicaIdentity } from "#src/replica.ts";
import { writeOverlay } from "#src/overlay.ts";
import { readFile } from "node:fs/promises";
import { BootError, type BootBody, type BootOutcome, type StageResult } from "#src/outcome.ts";
import { createWorkspace, type Workspace } from "#src/workspace.ts";

/**
 * Boot a target's database with logical decoding on.
 *
 * Teardown is guaranteed, including on SIGINT. A leaked replication slot pins
 * WAL and can wedge a host's disk, and `tmpfs` only bounds persistence across
 * runs rather than growth within one.
 */

export interface BootOptions {
  readonly repo: string;
  readonly timeoutMs?: number;
  readonly healthTimeoutMs?: number;
  /** Phase A. Absent or null skips the stage entirely — existing callers are unaffected. */
  readonly install?: string | null;
  readonly migrate?: string | null;
  /** The image install/migrate run in. Defaults to a plain node image if absent. */
  readonly nodeImage?: string | null;
  /** Absent or null skips verification. Only meaningful once `migrate` ran. */
  readonly verify?: VerifyInput | null;
  /** Whether the container runtime answers. Injectable so a lost daemon can be tested on a healthy host. */
  readonly daemonProbe?: () => Promise<boolean>;
}

/** Stages that call docker. A failure elsewhere cannot be the daemon's. */
const DOCKER_STAGES: ReadonlySet<StageResult["stage"]> = new Set([
  "up",
  "health",
  "install",
  "migrate",
  "verify",
  "replica-identity",
]);

export interface BootedSandbox {
  readonly body: BootBody;
  /** Transport-agnostic by design: callers never learn how it is served. */
  readonly connection: { host: string; port: number } | null;
  /** Absolute compose files, overlay included — what further `docker compose` calls need. Empty unless ready. */
  readonly files: readonly string[];
  /** The disposable copy. Null unless ready. */
  readonly workspace: string | null;
  down(): Promise<void>;
}

export async function boot(options: BootOptions): Promise<BootedSandbox> {
  const timeoutMs = options.timeoutMs ?? 600_000;
  const healthTimeoutMs = options.healthTimeoutMs ?? 180_000;
  const stages: StageResult[] = [];
  const probe = options.daemonProbe ?? daemonReachable;
  const startedAll = Date.now();

  const before = await gitSnapshot(options.repo);

  let workspace: Workspace | null = null;
  let files: readonly string[] = [];
  let service: string | null = null;
  let torn = false;

  const teardown = async (): Promise<void> => {
    if (torn) {
      return;
    }
    torn = true;
    release();
    if (files.length > 0) {
      // `-v` drops the volumes, which is what actually releases a slot's WAL.
      await compose(files, ["down", "-v", "--remove-orphans"], 120_000).catch(() => undefined);
    }
    await workspace?.dispose().catch(() => undefined);
  };

  // On the shared stack rather than its own handler: anything opened inside the
  // database afterwards — a replication slot — must close before `down -v`.
  const release = onInterrupt("compose down", teardown);

  const stage = async <T>(name: StageResult["stage"], fn: () => Promise<T>): Promise<T> => {
    const at = Date.now();
    try {
      const value = await fn();
      stages.push({ stage: name, outcome: "ready", durationMs: Date.now() - at, detail: "" });
      return value;
    } catch (error) {
      const own =
        error instanceof BootError
          ? error
          : new BootError(name, "timeout", error instanceof Error ? error.message : "unknown");
      // Ask the daemon rather than read the error: a corpus-side code is only
      // honest if the runtime was there to produce it.
      const lost = DOCKER_STAGES.has(name) && !(await probe());
      const failure = lost
        ? new BootError(
            name,
            "infrastructure-lost",
            `docker daemon unreachable (was: ${own.outcome})`,
          )
        : own;
      stages.push({
        stage: name,
        outcome: failure.outcome,
        durationMs: Date.now() - at,
        detail: failure.detail,
      });
      throw failure;
    }
  };

  interface ReadyPayload {
    readonly ws: Workspace;
    readonly resolution: ComposeResolution;
    readonly overlayPath: string;
    readonly health: { port: number; walLevel: string };
  }
  let outcome: BootOutcome;
  let ready: ReadyPayload | null = null;

  try {
    workspace = await stage("workspace", () => createWorkspace(options.repo));
    const ws = workspace;

    const resolution = await stage("resolve", () => resolveCompose(ws.path));
    service = resolution.service;

    const overlayPath = await stage("overlay", () => writeOverlay(ws.path, resolution));
    files = [...resolution.files, overlayPath];

    await stage("env", async () => {
      const texts = await Promise.all(resolution.files.map((f) => readFile(f, "utf8")));
      const result = await synthesiseEnv(ws.path, texts);
      if (result.unseeded.length > 0) {
        throw new BootError(
          "env",
          "env-missing",
          `no example to seed: ${result.unseeded.join(", ")}`,
        );
      }
    });

    await stage("up", async () => {
      try {
        await compose(files, ["up", "-d", resolution.service], timeoutMs);
      } catch (error) {
        const message = stderrOf(error);
        // Compose emits `level=warning` lines for unset interpolations before
        // the actual failure. Taking the first non-empty line reports the
        // warning and hides the error.
        const first =
          message
            .split("\n")
            .filter((l) => l.trim() !== "" && !l.includes("level=warning"))
            .pop() ?? message;
        throw new BootError("up", classifyUpFailure(message), redactPaths(first).slice(0, 300));
      }
    });

    const health = await stage("health", async () => {
      await waitForPostgres(files, resolution.service, healthTimeoutMs);
      const walLevel = await readWalLevel(files, resolution.service);
      if (walLevel !== "logical") {
        throw new BootError(
          "health",
          "wal-level-wrong",
          `overlay asked for logical, server reports "${walLevel === "" ? "unreadable" : walLevel}"`,
        );
      }
      return { port: await assignedPort(files, resolution.service), walLevel };
    });

    const installCommand = options.install ?? null;
    const migrateCommand = options.migrate ?? null;
    const verifyInput = options.verify ?? null;

    if (installCommand !== null) {
      const dbContainer = await containerIdFor(files, resolution.service);
      const image = options.nodeImage ?? DEFAULT_NODE_IMAGE;
      const runOptions = { workspace: ws.path, image, networkContainer: dbContainer, timeoutMs };

      await stage("install", () => runInstall({ ...runOptions, command: installCommand }));

      if (migrateCommand !== null) {
        await stage("migrate", () => runMigrate({ ...runOptions, command: migrateCommand }));

        if (verifyInput !== null) {
          await stage("verify", () => runVerify(files, resolution.service, verifyInput));
        }

        // Tables exist only once migrate has run. Measured, not asserted —
        // the same treatment as wal_level, and for the same reason.
        await stage("replica-identity", () => runReplicaIdentity(files, resolution.service));
      }
    }

    ready = { ws, resolution, overlayPath, health };
    outcome = "ready";
  } catch (error) {
    await teardown();
    const failure = error instanceof BootError ? error : null;
    outcome = failure?.outcome ?? "up-failed";
  }

  // Runs once, unconditionally — on the path that reached `health` and on
  // every path that threw before it. A bug that mutates the corpus and then
  // fails partway through is exactly the run this guard exists to catch, not
  // one it's allowed to skip because an earlier stage already failed.
  const guardResult = await checkCorpusGuard(options.repo, before);
  stages.push(guardResult);
  if (guardResult.outcome === "corpus-mutated") {
    outcome = "corpus-mutated";
    // A healthy database is not something to hand back when the input it was
    // measuring may no longer be trustworthy — tear down immediately instead
    // of deferring to the caller's eventual `down()`.
    await teardown();
    ready = null;
  }

  if (ready !== null) {
    const { ws, resolution, overlayPath, health } = ready;
    return {
      body: {
        outcome: "ready",
        rung: resolution.rung,
        composeFiles: [...resolution.files, overlayPath].map((f) => f.replace(ws.path, "")),
        databaseService: resolution.service,
        databaseImage: resolution.image,
        hostPort: health.port,
        // Measured, not asserted.
        logicalDecoding: health.walLevel === "logical",
        stages,
        totalMs: Date.now() - startedAll,
      },
      connection: { host: "127.0.0.1", port: health.port },
      files: [...resolution.files, overlayPath],
      workspace: ws.path,
      down: teardown,
    };
  }

  return {
    body: {
      outcome,
      rung: null,
      composeFiles: [],
      databaseService: service,
      databaseImage: null,
      hostPort: 0,
      logicalDecoding: false,
      stages,
      totalMs: Date.now() - startedAll,
    },
    connection: null,
    files: [],
    workspace: null,
    down: async (): Promise<void> => undefined,
  };
}
