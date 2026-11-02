/**
 * The docker and psql plumbing a pass stands on, split from `e3-pilot-pass.ts`
 * so the file that runs a pass reads as the pass and not as its plumbing.
 */
import type { DecodingCatalog } from "@qarth/capture";
import { spawn } from "node:child_process";
import { TARGET_CONFIG } from "./e3-targets.ts";

const target = TARGET_CONFIG;
const CONTAINER = target.container;

export function sh(
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: Record<string, string>; stdin?: string } = {},
): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], {
      stdio: ["pipe", "pipe", "pipe"],
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env: { ...process.env, ...(options.env ?? {}) },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (c: Buffer) => (out += c.toString("utf8")));
    child.stderr.on("data", (c: Buffer) => (err += c.toString("utf8")));
    child.on("close", (code) => resolve({ code: code ?? -1, out, err }));
    if (options.stdin !== undefined) {
      child.stdin.write(options.stdin);
    }
    child.stdin.end();
  });
}

export async function psql(sql: string): Promise<string> {
  const result = await sh(
    "docker",
    [
      "exec",
      "-i",
      CONTAINER,
      "psql",
      "-U",
      "postgres",
      "-d",
      target.database,
      "-X",
      "-q",
      "-At",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    { stdin: sql },
  );
  if (result.code !== 0) {
    throw new Error(`psql failed: ${result.err.trim().slice(0, 400)}`);
  }
  return result.out.trim();
}

export async function port(): Promise<string> {
  const published = await sh("docker", ["port", CONTAINER, "5432/tcp"]);
  const found = published.out.trim().split("\n")[0]?.split(":").at(-1);
  if (found === undefined) {
    throw new Error(`${CONTAINER} publishes no port — is it running?`);
  }
  return found;
}

export async function catalog(): Promise<DecodingCatalog> {
  const raw = await psql(`
    SELECT coalesce(json_agg(json_build_object('table', t, 'columns', cols, 'replicaFull', full_identity)), '[]') FROM (
      SELECT c.relname AS t,
             array_agg(a.attname ORDER BY a.attnum) AS cols,
             bool_or(c.relreplident = 'f') AS full_identity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      GROUP BY c.relname
    ) s
  `);
  const rows: { table: string; columns: string[]; replicaFull: boolean }[] = JSON.parse(raw);
  return new Map(rows.map((r) => [r.table, { columns: r.columns, replicaFull: r.replicaFull }]));
}
