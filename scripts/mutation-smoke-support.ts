/**
 * Docker and assertion plumbing for `mutation-operator-smoke.ts`, split out to
 * keep that file to the operator checks themselves.
 */
import type { ColumnarElement } from "@qarth/alphabet";
import { spawn } from "node:child_process";
import type { Mutation } from "@qarth/mutation";

export const IMAGE = "postgres:15";
export const CONTAINER = "qarth-mutation-operator-smoke";

export function run(
  command: string,
  args: readonly string[],
  stdin?: string,
): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString("utf8")));
    child.on("close", (code) => resolve({ code: code ?? -1, out, err }));
    if (stdin !== undefined) {
      child.stdin.write(stdin);
    }
    child.stdin.end();
  });
}

export async function psql(sql: string): Promise<{ ok: boolean; out: string; err: string }> {
  const result = await run(
    "docker",
    [
      "exec",
      "-i",
      CONTAINER,
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-X",
      "-q",
      "-At",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    sql,
  );
  return { ok: result.code === 0, out: result.out.trim(), err: result.err.trim() };
}

export const failures: string[] = [];

export function check(what: string, actual: unknown, expected: unknown): void {
  const got = JSON.stringify(actual);
  const want = JSON.stringify(expected);
  if (got === want) {
    console.log(`  ok   ${what}`);
  } else {
    failures.push(what);
    console.log(`  FAIL ${what}: expected ${want}, got ${got}`);
  }
}

export async function apply(mutation: Mutation): Promise<void> {
  const applied = await psql(mutation.install);
  if (!applied.ok) {
    failures.push(`${mutation.id} did not apply`);
    console.log(`  FAIL ${mutation.id} did not apply: ${applied.err}`);
  }
}

export const columnar = (
  o: Partial<ColumnarElement> & Pick<ColumnarElement, "subkind" | "table" | "column" | "values">,
): ColumnarElement => ({
  id: `col:${o.table}.${o.column}`,
  source: "smoke",
  derivedFrom: null,
  kind: "columnar",
  thresholdProvenance: "none",
  thresholdRef: null,
  ...o,
});
