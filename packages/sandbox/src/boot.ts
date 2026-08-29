import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveCompose } from "#src/compose.ts";
import { synthesiseEnv } from "#src/env.ts";
import { writeOverlay } from "#src/overlay.ts";
import { readFile } from "node:fs/promises";
import { BootError, type BootBody, type BootOutcome, type StageResult } from "#src/outcome.ts";
import { createWorkspace, type Workspace } from "#src/workspace.ts";

const run = promisify(execFile);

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
}

export interface BootedSandbox {
  readonly body: BootBody;
  /** Transport-agnostic by design: callers never learn how it is served. */
  readonly connection: { host: string; port: number } | null;
  down(): Promise<void>;
}

/**
 * `execFile` rejects with a message that is only the command line — the useful
 * half is on `error.stderr`, and a classifier that never sees it cannot classify
 * anything. Surfacing it is what makes the taxonomy a measurement rather than a
 * guess.
 */
function stderrOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "stderr" in error) {
    const value = (error as { stderr?: unknown }).stderr;
    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    }
  }
  return error instanceof Error ? error.message : "unknown";
}

async function compose(
  files: readonly string[],
  args: readonly string[],
  timeoutMs: number,
): Promise<string> {
  const fileArgs = files.flatMap((f) => ["-f", f]);
  const { stdout } = await run("docker", ["compose", ...fileArgs, ...args], {
    timeout: timeoutMs,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
}

function classifyUpFailure(message: string): BootOutcome {
  const lower = message.toLowerCase();
  if (lower.includes("port is already allocated") || lower.includes("address already in use")) {
    return "port-conflict";
  }
  if (lower.includes("pull access denied") || lower.includes("manifest unknown")) {
    return "image-pull-failed";
  }
  return "up-failed";
}

/** What the container said before it stopped saying anything. */
async function serviceLogs(files: readonly string[], service: string): Promise<string> {
  const out = await compose(
    files,
    ["logs", "--tail", "12", "--no-log-prefix", service],
    30_000,
  ).catch(() => "");
  const lines = out
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  return lines.slice(-4).join(" | ");
}

async function waitForPostgres(
  files: readonly string[],
  service: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = "never ran";
  while (Date.now() < deadline) {
    try {
      await compose(files, ["exec", "-T", service, "pg_isready"], 15_000);
      return;
    } catch (error) {
      const detail = stderrOf(error);
      last = detail.split("\n")[0] ?? "unknown";
      // A missing file does not become present by waiting. Retrying a fatal
      // configuration error for three minutes reports a timeout and hides the
      // cause, which is the opposite of what the taxonomy is for.
      if (/no such file or directory|not found/i.test(detail)) {
        throw new BootError("health", "env-missing", detail.split("\n")[0] ?? detail);
      }
      // An exited container will not start accepting connections on its own.
      // Waiting out the timeout reports a duration and hides the reason.
      if (/is not running|no such (container|service)/i.test(detail)) {
        throw new BootError(
          "health",
          "service-unhealthy",
          `container exited — ${await serviceLogs(files, service)}`,
        );
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw new BootError(
    "health",
    "service-unhealthy",
    `pg_isready never succeeded (${last}) — ${await serviceLogs(files, service)}`,
  );
}

/**
 * Ask the server what it is actually running with.
 *
 * The overlay asks for `wal_level=logical`; whether it took effect is a
 * different statement. Reporting the request as the result is how an artifact
 * comes to assert something nobody checked — and capture's entire story rests
 * on this one setting.
 *
 * Uses the container's own POSTGRES_USER so it works without knowing the
 * target's credentials.
 */
async function readWalLevel(files: readonly string[], service: string): Promise<string> {
  const out = await compose(
    files,
    [
      "exec",
      "-T",
      service,
      "sh",
      "-c",
      'psql -U "$POSTGRES_USER" -tAc "SHOW wal_level" 2>/dev/null || psql -U postgres -tAc "SHOW wal_level"',
    ],
    30_000,
  ).catch(() => "");
  return out.trim();
}

/** `docker compose port` reports what the daemon actually assigned. */
async function assignedPort(files: readonly string[], service: string): Promise<number> {
  const out = await compose(files, ["port", service, "5432"], 30_000);
  const port = Number.parseInt(out.trim().split(":").pop() ?? "0", 10);
  return Number.isFinite(port) ? port : 0;
}

export async function boot(options: BootOptions): Promise<BootedSandbox> {
  const timeoutMs = options.timeoutMs ?? 600_000;
  const healthTimeoutMs = options.healthTimeoutMs ?? 180_000;
  const stages: StageResult[] = [];
  const startedAll = Date.now();

  let workspace: Workspace | null = null;
  let files: readonly string[] = [];
  let service: string | null = null;
  let torn = false;

  const teardown = async (): Promise<void> => {
    if (torn) {
      return;
    }
    torn = true;
    if (files.length > 0) {
      // `-v` drops the volumes, which is what actually releases a slot's WAL.
      await compose(files, ["down", "-v", "--remove-orphans"], 120_000).catch(() => undefined);
    }
    await workspace?.dispose().catch(() => undefined);
  };

  const onSignal = (): void => {
    void teardown().finally(() => process.exit(130));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  const stage = async <T>(name: StageResult["stage"], fn: () => Promise<T>): Promise<T> => {
    const at = Date.now();
    try {
      const value = await fn();
      stages.push({ stage: name, outcome: "ready", durationMs: Date.now() - at, detail: "" });
      return value;
    } catch (error) {
      const failure =
        error instanceof BootError
          ? error
          : new BootError(name, "timeout", error instanceof Error ? error.message : "unknown");
      stages.push({
        stage: name,
        outcome: failure.outcome,
        durationMs: Date.now() - at,
        detail: failure.detail,
      });
      throw failure;
    }
  };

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
        throw new BootError("up", classifyUpFailure(message), first.slice(0, 300));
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
      down: teardown,
    };
  } catch (error) {
    await teardown();
    const failure = error instanceof BootError ? error : null;
    return {
      body: {
        outcome: failure?.outcome ?? "up-failed",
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
      down: async (): Promise<void> => undefined,
    };
  }
}
