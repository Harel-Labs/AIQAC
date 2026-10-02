#!/usr/bin/env bun
/**
 * Every operator, applied to a real database, and checked for the thing it
 * claims: the write succeeds and the state is wrong.
 *
 * A mutation that raises is worthless — the design says so, and counts it
 * `invalid` rather than `killed`, because an error is the database refusing
 * rather than the suite noticing. So each check here is two-sided: the
 * statement must not raise, and the row afterwards must not be what the caller
 * asked for.
 *
 *   bun run scripts/mutation-operator-smoke.ts
 *
 * Needs docker. Leaves nothing behind.
 */
import { divertFor, operatorFor, type Mutation } from "@qarth/mutation";
import type { ColumnarElement, RelationalElement } from "@qarth/alphabet";
import { spawn } from "node:child_process";

const IMAGE = "postgres:15";
const CONTAINER = "qarth-mutation-operator-smoke";

function run(command: string, args: readonly string[], stdin?: string): Promise<{ code: number; out: string; err: string }> {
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

async function psql(sql: string): Promise<{ ok: boolean; out: string; err: string }> {
  const result = await run(
    "docker",
    ["exec", "-i", CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1"],
    sql,
  );
  return { ok: result.code === 0, out: result.out.trim(), err: result.err.trim() };
}

const failures: string[] = [];

function check(what: string, actual: unknown, expected: unknown): void {
  const got = JSON.stringify(actual);
  const want = JSON.stringify(expected);
  if (got === want) {
    console.log(`  ok   ${what}`);
  } else {
    failures.push(what);
    console.log(`  FAIL ${what}: expected ${want}, got ${got}`);
  }
}

async function apply(mutation: Mutation): Promise<void> {
  const applied = await psql(mutation.install);
  if (!applied.ok) {
    failures.push(`${mutation.id} did not apply`);
    console.log(`  FAIL ${mutation.id} did not apply: ${applied.err}`);
  }
}

const columnar = (o: Partial<ColumnarElement> & Pick<ColumnarElement, "subkind" | "table" | "column" | "values">): ColumnarElement => ({
  id: `col:${o.table}.${o.column}`,
  source: "smoke",
  derivedFrom: null,
  kind: "columnar",
  thresholdProvenance: "none",
  thresholdRef: null,
  ...o,
});

async function main(): Promise<void> {
  await run("docker", ["rm", "-f", CONTAINER]);
  console.log(`starting ${IMAGE}…`);
  // Logical decoding on: round 03 checks that a trigger reports firing through
  // the WAL, and only when it altered a row.
  const started = await run("docker", [
    "run", "-d", "--name", CONTAINER, "-e", "POSTGRES_PASSWORD=smoke", IMAGE,
    "-c", "wal_level=logical", "-c", "max_replication_slots=2", "-c", "max_wal_senders=2",
  ]);
  if (started.code !== 0) {
    throw new Error(`docker run failed: ${started.err.trim()}`);
  }
  for (let attempt = 0; ; attempt += 1) {
    if ((await run("docker", ["exec", CONTAINER, "pg_isready", "-U", "postgres"])).code === 0) {
      break;
    }
    if (attempt > 60) {
      throw new Error("postgres never became ready");
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  // A schema shaped like the element kinds the alphabet actually produces.
  const setup = await psql(`
    CREATE TYPE "Status" AS ENUM ('draft', 'inProgress', 'paused');
    CREATE TABLE "Survey" (id int PRIMARY KEY, status "Status" NOT NULL, "isDraft" boolean NOT NULL DEFAULT true);
    CREATE TABLE "Response" (id int PRIMARY KEY, "surveyId" int REFERENCES "Survey"(id));
    CREATE TABLE "Chart" (id int PRIMARY KEY, "createdBy" int NULL);
    INSERT INTO "Survey" VALUES (1, 'draft', true);
    SELECT pg_create_logical_replication_slot('qarth_smoke', 'test_decoding');
  `);
  if (!setup.ok) {
    throw new Error(`schema setup failed: ${setup.err}`);
  }

  /** How many times `mutation` reported firing while `sql` ran — read back out of the WAL. */
  const firesDuring = async (mutation: Mutation, sql: string): Promise<number> => {
    await psql(`SELECT count(*) FROM pg_logical_slot_get_changes('qarth_smoke', NULL, NULL)`);
    const ran = await psql(sql);
    if (!ran.ok) {
      failures.push(`${sql} raised: ${ran.err}`);
    }
    // Flush before reading. A fire is non-transactional, and before Postgres 17
    // such a message is not flushed when its transaction wrote nothing — which
    // is exactly `drop`'s case, since it suppresses the row. It then surfaces
    // one read late, at its original WAL position. In the real harness the
    // hook's committed end-of-body marker flushes it, and position is what
    // attribution reads; here the read comes immediately, so commit something.
    await psql(`SELECT pg_logical_emit_message(true, 'qarth.smoke', 'flush')`);
    const decoded = await psql(`SELECT data FROM pg_logical_slot_get_changes('qarth_smoke', NULL, NULL)`);
    return decoded.out.split("\n").filter((line) => line.includes("prefix: qarth.fired,") && line.endsWith(`content:${mutation.id}`)).length;
  };

  const status = columnar({ subkind: "enum", table: "Survey", column: "status", values: ["draft", "inProgress", "paused"] });
  const isDraft = columnar({ subkind: "boolean", table: "Survey", column: "isDraft", values: ["false", "true"] });
  const createdBy = columnar({ subkind: "nullable_fk", table: "Chart", column: "createdBy", values: ["absent", "present"] });
  const edge: RelationalElement = {
    id: "rel:Survey.id<-Response.surveyId:cardinality",
    source: "smoke",
    derivedFrom: null,
    kind: "relational",
    subkind: "fk_cardinality",
    childTable: "Response",
    childColumn: "surveyId",
    parentTable: "Survey",
    parentColumn: "id",
    values: ["zero", "one", "many"],
  };

  console.log("\nfreeze — an enum that stops moving");
  const freeze = operatorFor(status).mutation;
  if (freeze !== null) {
    await apply(freeze);
    check("an update moving the value fires once", await firesDuring(freeze, `UPDATE "Survey" SET status = 'inProgress' WHERE id = 1`), 1);
    check("and the value did not move", (await psql(`SELECT status FROM "Survey" WHERE id = 1`)).out, "draft");
    check("an update that leaves the column alone does not fire", await firesDuring(freeze, `UPDATE "Survey" SET "isDraft" = true WHERE id = 1`), 0);
    check("nor does writing the value it already has", await firesDuring(freeze, `UPDATE "Survey" SET status = 'draft' WHERE id = 1`), 0);
    await psql(freeze.remove);
  }

  console.log("\nboolean freeze — a flag that stops flipping");
  const flag = operatorFor(isDraft).mutation;
  if (flag !== null) {
    await apply(flag);
    check("flipping the flag fires once", await firesDuring(flag, `UPDATE "Survey" SET "isDraft" = false WHERE id = 1`), 1);
    check("and the flag is still true", (await psql(`SELECT "isDraft" FROM "Survey" WHERE id = 1`)).out, "t");
    check("an update elsewhere on the row does not fire", await firesDuring(flag, `UPDATE "Survey" SET status = 'draft' WHERE id = 1`), 0);
    await psql(flag.remove);
  }

  console.log("\ndivert — a legal value, and the wrong one");
  const divert = divertFor(status);
  if (divert !== null) {
    await apply(divert);
    check("an update that never touches the column does not fire", await firesDuring(divert, `UPDATE "Survey" SET "isDraft" = false WHERE id = 1`), 0);
    check("and does not rotate it either — round 02 did", (await psql(`SELECT status FROM "Survey" WHERE id = 1`)).out, "draft");
    check("an update moving the value fires once", await firesDuring(divert, `UPDATE "Survey" SET status = 'inProgress' WHERE id = 1`), 1);
    check("and it landed on the next declared value instead", (await psql(`SELECT status FROM "Survey" WHERE id = 1`)).out, "paused");
    check("an insert of a declared value fires once", await firesDuring(divert, `INSERT INTO "Survey" VALUES (2, 'draft', true)`), 1);
    check("and it was stored rotated", (await psql(`SELECT status FROM "Survey" WHERE id = 2`)).out, "inProgress");
    await psql(divert.remove);
  }

  console.log("\norphan — a foreign key the schema says may be null");
  const orphan = operatorFor(createdBy).mutation;
  if (orphan !== null) {
    await apply(orphan);
    check("an insert carrying the key fires once", await firesDuring(orphan, `INSERT INTO "Chart" VALUES (1, 7)`), 1);
    check("and the parent link is gone", (await psql(`SELECT coalesce("createdBy"::text, 'NULL') FROM "Chart" WHERE id = 1`)).out, "NULL");
    check("an insert with the key already null does not fire", await firesDuring(orphan, `INSERT INTO "Chart" VALUES (2, NULL)`), 0);
    await psql(orphan.remove);
  }

  console.log("\ndrop — the child insert that carries the edge, and only that one");
  const drop = operatorFor(edge).mutation;
  if (drop !== null) {
    await apply(drop);
    check("an insert carrying the edge fires once", await firesDuring(drop, `INSERT INTO "Response" VALUES (1, 1)`), 1);
    check("and the row is not there", (await psql(`SELECT count(*) FROM "Response"`)).out, "0");
    check("an insert without the edge does not fire", await firesDuring(drop, `INSERT INTO "Response" VALUES (2, NULL)`), 0);
    check("and still lands — the blast radius is the edge", (await psql(`SELECT count(*) FROM "Response"`)).out, "1");
    await psql(drop.remove);
  }

  console.log("\nafterwards");
  check("every trigger removed itself", (await psql(`SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'qarth_mut_%'`)).out, "0");
}

try {
  await main();
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
  console.error(error);
} finally {
  await run("docker", ["rm", "-f", CONTAINER]);
}

if (failures.length > 0) {
  console.error(`\nmutation operator smoke FAILED — ${String(failures.length)} check(s)`);
  process.exit(1);
}
console.log("\nmutation operator smoke ok — every operator broke its element without raising, and reported firing exactly when it did");
