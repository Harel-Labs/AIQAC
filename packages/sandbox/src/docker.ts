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

/**
 * Whether the container runtime answers at all. This is the only source for
 * `infrastructure-lost`: the daemon is asked, and no error text is read. A
 * `docker info` that cannot reach the server exits non-zero.
 */
export async function daemonReachable(): Promise<boolean> {
  try {
    await run("docker", ["info", "--format", "{{.ServerVersion}}"], {
      timeout: 15_000,
      encoding: "utf8",
    });
    return true;
  } catch {
    return false;
  }
}

/** The running container id for a compose service — needed to share its network namespace. */
export async function containerIdFor(files: readonly string[], service: string): Promise<string> {
  const out = await compose(files, ["ps", "-q", service], 30_000);
  const id = out.trim().split("\n")[0];
  if (id === undefined || id === "") {
    throw new Error(`no running container for service ${service}`);
  }
  return id;
}

/**
 * A plain `node:X-bookworm` image ships `npm` only — `pnpm`/`yarn` are not
 * there, and formbricks' own `pnpm install --frozen-lockfile` fails with
 * `sh: pnpm: not found` before it ever touches the corpus, on the first real
 * run of this stage. `corepack enable` is the standard fix: it shims
 * `pnpm`/`yarn` to install and run whatever version the target's own
 * `packageManager` field names. `; true` so an image with no corepack at all
 * (pre-16.9, or a from-scratch image) degrades to "command not found" from
 * the real install line instead of dying silently on this one.
 */
function withCorepack(command: string): string {
  return `corepack enable >/dev/null 2>&1; ${command}`;
}

/**
 * Run a command against the workspace, containerised.
 *
 * Install and migrate execute arbitrary code from the target — postinstall
 * hooks, migration scripts — regardless of which arm proposed the top-level
 * command string, so `createWorkspace()`'s copy-on-write isolation is not
 * enough on its own; this is the rest of the machine's protection.
 *
 * `--network container:<id>` shares the database container's network
 * namespace rather than joining its compose network by name — compose's
 * network-naming is a guess (`<project>_default`, sanitised, sometimes
 * overridden); sharing the namespace means `localhost:5432` always reaches
 * the database, unconditionally, on every platform.
 */
export async function runInWorkspace(
  workspace: string,
  image: string,
  command: string,
  networkContainer: string,
  timeoutMs: number,
  env: Readonly<Record<string, string>> = {},
): Promise<string> {
  // `-e KEY=value` as an argument vector: a password never passes through a shell.
  const envArgs = Object.entries(env).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
  const { stdout } = await run(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      `container:${networkContainer}`,
      ...envArgs,
      "-v",
      `${workspace}:/workspace`,
      "-w",
      "/workspace",
      image,
      "sh",
      "-c",
      withCorepack(command),
    ],
    { timeout: timeoutMs, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return stdout;
}

export interface DatabaseCredentials {
  readonly user: string;
  readonly password: string;
  readonly database: string;
}

/**
 * The credentials the target's own compose gave its database container.
 *
 * A client on the shared network namespace connects over TCP, where the image's
 * `pg_hba.conf` asks for a password. These are the target's development values,
 * read from the container rather than re-derived from compose interpolation.
 */
export async function readDatabaseCredentials(
  files: readonly string[],
  service: string,
): Promise<DatabaseCredentials> {
  const out = await compose(
    files,
    [
      "exec",
      "-T",
      service,
      "sh",
      "-c",
      'U="${POSTGRES_USER:-postgres}"; printf "%s\\n%s\\n%s\\n" "$U" "$POSTGRES_PASSWORD" "${POSTGRES_DB:-$U}"',
    ],
    30_000,
  );
  const [user = "", password = "", database = ""] = out.split("\n");
  if (user === "" || database === "") {
    throw new Error(`database container ${service} does not declare POSTGRES_USER`);
  }
  return { user, password, database };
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

/**
 * SQL reaches psql through `sh -c "psql -tAc \"…\""`, so the shell reads it
 * first. `$` expands — `$$` is the shell's PID, which turns a dollar-quoted DO
 * block into a number — `"` ends the argument, a backtick runs a command, and
 * `\` escapes. None of that raises an error; the SQL simply arrives different.
 * Refusing the characters is cheaper than quoting them correctly forever.
 */
const SHELL_UNSAFE = /[$"`\\]/;

export function assertShellSafeSql(sql: string): void {
  const hit = SHELL_UNSAFE.exec(sql);
  if (hit !== null) {
    throw new Error(
      `refusing to pass SQL through sh -c: ${JSON.stringify(hit[0])} is read by the shell before psql sees it`,
    );
  }
}

/** One statement, as the container's own POSTGRES_USER. Trimmed stdout. */
export async function psqlText(
  files: readonly string[],
  service: string,
  sql: string,
): Promise<string> {
  assertShellSafeSql(sql);
  const out = await compose(
    files,
    ["exec", "-T", service, "sh", "-c", `psql -U "$POSTGRES_USER" -tAc "${sql}"`],
    30_000,
  );
  return out.trim();
}

/** `docker compose port` reports what the daemon actually assigned. */
export async function assignedPort(files: readonly string[], service: string): Promise<number> {
  const out = await compose(files, ["port", service, "5432"], 30_000);
  const port = Number.parseInt(out.trim().split(":").pop() ?? "0", 10);
  return Number.isFinite(port) ? port : 0;
}
