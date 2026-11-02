import { spawn } from "node:child_process";
import type { z } from "zod";

/**
 * SQL on stdin, never in an argument.
 *
 * `psqlText` passes one statement through `sh -c`, and `assertShellSafeSql`
 * refuses anything the shell would rewrite. Migration SQL, slot output and
 * baseline queries are full of quotes and dollar signs, so they travel here
 * instead: the shell line below is a constant, and the SQL reaches psql byte for
 * byte through the pipe.
 *
 * `-d` names the database the entrypoint created. Connecting as `-U user` alone
 * picks a database named after the user, which both current targets happen to
 * have — a coincidence of their compose files, not a rule to rely on.
 */

// The official image defaults an unset POSTGRES_USER to `postgres`; so does this.
// One line, one set of flags: the database is the only thing that varies, so it
// is the only thing spliced.
const psqlLine = (database: string): string =>
  `U="\${POSTGRES_USER:-postgres}"; exec psql -U "$U" -d ${database} -X -q -At -v ON_ERROR_STOP=1`;

/**
 * A replication slot belongs to one database, and so does everything read
 * through it. A suite that provisions its own test database — formbricks clones
 * one per run — is therefore a different target from the compose default, and
 * asking the wrong one returns an empty catalog rather than an error.
 *
 * Only a plain identifier is accepted: the name reaches psql through the same
 * constant shell line, and a database called `"; DROP …` is not a database.
 */
const DATABASE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_$-]{0,62}$/;

export function psqlCommand(database: string | null): string {
  if (database === null) {
    return psqlLine('"${POSTGRES_DB:-$U}"');
  }
  if (!DATABASE_NAME.test(database)) {
    throw new Error(
      `refusing database name ${JSON.stringify(database)}: identifier characters only`,
    );
  }
  return psqlLine(`"${database}"`);
}

const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;

export class PsqlError extends Error {
  readonly exitCode: number | null;
  readonly stderr: string;

  constructor(exitCode: number | null, stderr: string) {
    const first = stderr.split("\n").find((line) => line.trim() !== "") ?? "no stderr";
    super(`psql exited ${String(exitCode)}: ${first}`);
    this.name = "PsqlError";
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

export async function psqlScript(
  files: readonly string[],
  service: string,
  sql: string,
  timeoutMs = 120_000,
  database: string | null = null,
): Promise<string> {
  const args = [
    "compose",
    ...files.flatMap((f) => ["-f", f]),
    "exec",
    "-T",
    service,
    "sh",
    "-c",
    psqlCommand(database),
  ];
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let settled = false;

    const finish = (error: Error | null, value = ""): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (error === null) {
        resolve(value);
      } else {
        reject(error);
      }
    };

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new PsqlError(null, `timed out after ${String(timeoutMs)}ms`));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) {
        child.kill("SIGKILL");
        finish(new PsqlError(null, `output exceeded ${String(MAX_OUTPUT_BYTES)} bytes`));
        return;
      }
      out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", (error) => finish(error));
    child.on("close", (code) => {
      const stderr = Buffer.concat(err).toString("utf8");
      if (code === 0) {
        finish(null, Buffer.concat(out).toString("utf8"));
      } else {
        finish(new PsqlError(code, stderr));
      }
    });

    child.stdin.on("error", () => undefined);
    child.stdin.end(sql);
  });
}

/**
 * One statement whose whole output is one JSON value, parsed against `schema`.
 *
 * The whole output, not a line of it: `json_agg` breaks between elements, so a
 * last-line reader parses the final row of an aggregate and silently drops the
 * rest. Newlines inside values are escaped by the JSON encoding.
 */
export async function psqlJson<T>(
  files: readonly string[],
  service: string,
  sql: string,
  schema: z.ZodType<T>,
  timeoutMs = 120_000,
  database: string | null = null,
): Promise<T> {
  const out = (await psqlScript(files, service, sql, timeoutMs, database)).trim();
  if (out === "") {
    throw new PsqlError(0, "expected a JSON value, got no output");
  }
  return schema.parse(JSON.parse(out));
}
