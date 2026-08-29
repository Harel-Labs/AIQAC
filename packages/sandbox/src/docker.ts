import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { stderrOf } from "#src/diagnostics.ts";
import { BootError } from "#src/outcome.ts";

const run = promisify(execFile);

export async function compose(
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

export async function waitForPostgres(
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
export async function readWalLevel(files: readonly string[], service: string): Promise<string> {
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
export async function assignedPort(files: readonly string[], service: string): Promise<number> {
  const out = await compose(files, ["port", service, "5432"], 30_000);
  const port = Number.parseInt(out.trim().split(":").pop() ?? "0", 10);
  return Number.isFinite(port) ? port : 0;
}
