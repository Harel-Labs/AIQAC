#!/usr/bin/env bun
/**
 * The marker loop, end to end, against a real Postgres.
 *
 * Everything else about the hook is checked against something written from the
 * same understanding as the code: a fake server that answers the way this
 * repository believes servers answer, and an RFC vector for the auth
 * arithmetic. Neither of those can catch a wrong belief about Postgres itself.
 *
 * So this runs one: the emitter marks spans over a TCP connection it opened,
 * a *different* session does the writing, and the two are read back out of one
 * replication slot and handed to `@qarth/capture` — the reader that has never
 * met the writer. What it proves is the only thing E3's attribution rests on:
 * that a marker's commit lands between the writes it is supposed to bound.
 *
 *   bun run scripts/e3-marker-smoke.ts
 *
 * Needs docker. Leaves nothing behind.
 */
import { spawn } from "node:child_process";
import {
  attributeSpans,
  decodeTransaction,
  frameTransactions,
  testWrites,
  type DecodingCatalog,
} from "@qarth/capture";
import { openEmitter } from "@qarth/e3";

const IMAGE = "postgres:15";
const CONTAINER = "qarth-e3-marker-smoke";
const SLOT = "qarth_e3_smoke";
const PASSWORD = "smoke-secret";

function run(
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
    child.on("close", (code) => {
      resolve({ code: code ?? -1, out, err });
    });
    if (stdin !== undefined) {
      child.stdin.write(stdin);
    }
    child.stdin.end();
  });
}

async function psql(sql: string): Promise<string> {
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
  if (result.code !== 0) {
    throw new Error(`psql failed: ${result.err.trim()}`);
  }
  return result.out.trim();
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

const failures: string[] = [];

function check(what: string, actual: unknown, expected: unknown): void {
  const got = JSON.stringify(actual);
  const want = JSON.stringify(expected);
  if (got === want) {
    console.log(`  ok   ${what}`);
  } else {
    failures.push(`${what}: expected ${want}, got ${got}`);
    console.log(`  FAIL ${what}: expected ${want}, got ${got}`);
  }
}

async function teardown(): Promise<void> {
  await run("docker", ["rm", "-f", CONTAINER]);
}

async function main(): Promise<void> {
  await teardown();
  console.log(`starting ${IMAGE}…`);
  const started = await run("docker", [
    "run",
    "-d",
    "--name",
    CONTAINER,
    "-p",
    "0:5432",
    "-e",
    `POSTGRES_PASSWORD=${PASSWORD}`,
    IMAGE,
    "-c",
    "wal_level=logical",
    "-c",
    "max_replication_slots=4",
    "-c",
    "max_wal_senders=4",
  ]);
  if (started.code !== 0) {
    throw new Error(`docker run failed: ${started.err.trim()}`);
  }

  for (let attempt = 0; ; attempt += 1) {
    const ready = await run("docker", ["exec", CONTAINER, "pg_isready", "-U", "postgres"]);
    if (ready.code === 0) {
      break;
    }
    if (attempt > 60) {
      throw new Error("postgres never became ready");
    }
    await sleep(1000);
  }

  const published = await run("docker", ["port", CONTAINER, "5432/tcp"]);
  const port = Number(published.out.trim().split("\n")[0]?.split(":").at(-1));
  console.log(`postgres on 127.0.0.1:${String(port)}`);

  await psql(`
    CREATE TABLE t (id int PRIMARY KEY, v text);
    ALTER TABLE t REPLICA IDENTITY FULL;
    SELECT pg_create_logical_replication_slot('${SLOT}', 'test_decoding');
  `);

  // The hook's own connection — SCRAM-SHA-256 against a real server, which is
  // what postgres:15 asks for when POSTGRES_PASSWORD is set.
  const emitter = openEmitter({
    url: `postgres://postgres:${PASSWORD}@127.0.0.1:${String(port)}/postgres`,
  });
  const emitted: string[] = [];
  const mark = async (
    kind: "begin" | "end",
    span: "setup" | "body" | "teardown",
  ): Promise<void> => {
    const marker = await emitter.emit(kind, span, "t1");
    emitted.push(marker.lsn);
  };

  await mark("begin", "setup");
  await psql("INSERT INTO t VALUES (1, 'fixture')");
  await mark("end", "setup");

  await mark("begin", "body");
  await psql("INSERT INTO t VALUES (2, 'body')");
  await psql("UPDATE t SET v = 'changed' WHERE id = 2");
  await mark("end", "body");

  await mark("begin", "teardown");
  await psql("DELETE FROM t WHERE id = 1");
  await mark("end", "teardown");

  // Nobody's work: a background write after the last span closed.
  await psql("INSERT INTO t VALUES (3, 'background job')");
  await emitter.close();

  const raw = await psql(`
    SELECT coalesce(json_agg(json_build_object('xid', xid::text, 'data', data)), '[]')
    FROM pg_logical_slot_get_changes('${SLOT}', NULL, NULL, 'include-xids', '1', 'skip-empty-xacts', '1')
  `);
  const rows: { xid: string; data: string }[] = JSON.parse(raw);
  const catalog: DecodingCatalog = new Map([["t", { columns: ["id", "v"], replicaFull: true }]]);
  const transactions = frameTransactions(rows).map((framed) => decodeTransaction(framed, catalog));

  console.log(
    `\n${String(rows.length)} slot rows, ${String(transactions.length)} transactions, ${String(emitted.length)} markers emitted\n`,
  );

  const stream = attributeSpans(transactions);
  const [writes] = testWrites(stream);

  check(
    "every emitted marker was decoded",
    transactions.flatMap((t) => t.messages).length,
    emitted.length,
  );
  check("the run is interpretable", stream.brokenMarkers, []);
  check("one test was seen", stream.tests, ["t1"]);
  check("body rows are the two the body wrote", writes?.bodyRows, 2);
  check("body transactions are counted apart from their rows", writes?.bodyTransactions, 2);
  check("fixture rows are kept out of the body", writes?.fixtureRows, 2);
  check("only the body's table is reported", writes?.tables, ["t"]);
  check("the background write has no owner", stream.unattributable.length, 1);
  check(
    "and it is the one nobody claimed",
    stream.unattributable.flatMap((t) => t.changes.map((c) => c.after?.["v"])),
    ["background job"],
  );
}

try {
  await main();
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
  console.error(error);
} finally {
  await teardown();
}

if (failures.length > 0) {
  console.error(`\ne3 marker smoke FAILED — ${String(failures.length)} check(s)`);
  process.exit(1);
}
console.log("\ne3 marker smoke ok — markers bound the writes they were emitted around");
