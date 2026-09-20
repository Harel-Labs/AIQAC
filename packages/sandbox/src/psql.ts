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
const PSQL =
  'U="${POSTGRES_USER:-postgres}"; exec psql -U "$U" -d "${POSTGRES_DB:-$U}" -X -q -At -v ON_ERROR_STOP=1';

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
): Promise<string> {
  const args = ["compose", ...files.flatMap((f) => ["-f", f]), "exec", "-T", service, "sh", "-c", PSQL];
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
): Promise<T> {
  const out = (await psqlScript(files, service, sql, timeoutMs)).trim();
  if (out === "") {
    throw new PsqlError(0, "expected a JSON value, got no output");
  }
  return schema.parse(JSON.parse(out));
}
